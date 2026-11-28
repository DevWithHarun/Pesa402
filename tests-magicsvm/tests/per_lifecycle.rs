use std::path::PathBuf;

use borsh::BorshSerialize;
use dlp_api::consts::DELEGATION_PROGRAM_ID;
use ephemeral_rollups_sdk::{
    access_control::structs::PERMISSION_SEED,
    consts::{
        ASSOCIATED_TOKEN_PROGRAM_ID, EPHEMERAL_VAULT_ID, ESPL_TOKEN_PROGRAM_ID, MAGIC_CONTEXT_ID,
        MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID, TOKEN_PROGRAM_ID,
    },
    pda::{DELEGATE_BUFFER_TAG, DELEGATION_METADATA_TAG, DELEGATION_RECORD_TAG},
    spl::{
        builders::{
            DelegateEphemeralAtaBuilder, InitializeEphemeralAtaBuilder,
            InitializeGlobalVaultBuilder,
        },
        find_vault_ata, EphemeralAta, GlobalVault,
    },
};
use magicsvm::{MagicSVM, TransactionTarget};
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_address::{address, Address};
use solana_clock::Clock;
use solana_instruction::{account_meta::AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_native_token::LAMPORTS_PER_SOL;
use solana_rent::Rent;
use solana_signer::Signer;
use solana_system_interface::program::ID as SYSTEM_PROGRAM_ID;
use solana_transaction::Transaction;

const PESA402_PROGRAM_ID: Address = address!("44ZBxX51WD2hqdXnWBHna7QGJLQYEpUyvrb9mVdrAo1a");

const DISC_ADMIN_INIT_GLOBAL: [u8; 8] = [86, 169, 159, 123, 128, 102, 40, 237];
const DISC_USER_INIT_RULE: [u8; 8] = [49, 95, 158, 18, 28, 158, 69, 8];
const DISC_USER_CONFIGURE_PRIVATE_RULE: [u8; 8] = [218, 220, 170, 104, 254, 172, 115, 91];
const DISC_CREATOR_ENSURE_INVOICE: [u8; 8] = [6, 167, 200, 170, 214, 153, 144, 111];
const DISC_PAYER_PAY_INVOICE: [u8; 8] = [148, 74, 162, 91, 254, 218, 112, 85];
const DISC_PUBLIC_DISTRIBUTE_L1: [u8; 8] = [111, 94, 237, 21, 228, 43, 105, 178];
const DISC_PER_DISTRIBUTE_SHIELDED: [u8; 8] = [195, 8, 110, 208, 94, 142, 168, 210];
const DISC_OPERATOR_SETTLE_OFFRAMP: [u8; 8] = [189, 218, 61, 239, 245, 145, 51, 198];
const DISC_CLOSE_SHIELD_TICKET: [u8; 8] = [255, 13, 170, 225, 144, 105, 235, 20];
const DISC_CLOSE_INVOICE: [u8; 8] = [217, 64, 46, 247, 231, 36, 118, 252];

const SPL_MINT_LEN: usize = 82;
const SPL_TOKEN_ACCOUNT_LEN: usize = 165;

#[derive(BorshSerialize)]
struct InitGlobalArgs {
    invoice_creator: [u8; 32],
    crank_authority: [u8; 32],
    offramp_operator: [u8; 32],
    rent_sponsor: [u8; 32],
    protocol_treasury_ata: [u8; 32],
    tee_validator: [u8; 32],
    platform_fee_bps: u16,
    offramp_sla_seconds: i64,
}

#[derive(BorshSerialize)]
struct InitRuleArgs {
    version: u32,
    offramp_bps: u16,
    shielded_bps: u16,
    offramp_is_residual: bool,
    expected_commitment: [u8; 32],
}

#[derive(BorshSerialize, Clone, Copy)]
struct PrivateShareArg {
    wallet: [u8; 32],
    bps: u16,
    is_shielded_residual: bool,
}

#[derive(BorshSerialize)]
struct EnsureInvoiceArgs {
    invoice_uuid: [u8; 16],
    amount_base: u64,
    expires_at: i64,
    memo_hash: [u8; 32],
}

fn program_path() -> PathBuf {
    let mut p = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    p.push("../target/deploy/pesa402.so");
    p
}

fn system_id() -> Address {
    Address::new_from_array(SYSTEM_PROGRAM_ID.to_bytes())
}

fn derive_ata(owner: &Address, mint: &Address) -> Address {
    Address::find_program_address(
        &[owner.as_ref(), TOKEN_PROGRAM_ID.as_ref(), mint.as_ref()],
        &ASSOCIATED_TOKEN_PROGRAM_ID,
    )
    .0
}

fn event_authority_pda() -> Address {
    Address::find_program_address(&[b"__event_authority"], &PESA402_PROGRAM_ID).0
}

fn global_config_pda() -> Address {
    Address::find_program_address(&[b"global_config"], &PESA402_PROGRAM_ID).0
}

fn rule_header_pda(authority: &Address, version: u32) -> Address {
    Address::find_program_address(
        &[b"rule:", authority.as_ref(), &version.to_le_bytes()],
        &PESA402_PROGRAM_ID,
    )
    .0
}

fn private_rule_pda(rule_header: &Address) -> Address {
    Address::find_program_address(&[b"private_rule:", rule_header.as_ref()], &PESA402_PROGRAM_ID).0
}

fn invoice_pda(rule_header: &Address, invoice_uuid: &[u8; 16]) -> Address {
    Address::find_program_address(
        &[b"invoice:", rule_header.as_ref(), invoice_uuid],
        &PESA402_PROGRAM_ID,
    )
    .0
}

fn offramp_claim_pda(invoice: &Address) -> Address {
    Address::find_program_address(&[b"offramp_claim:", invoice.as_ref()], &PESA402_PROGRAM_ID).0
}

fn shield_ticket_pda(invoice: &Address) -> Address {
    Address::find_program_address(&[b"shield_ticket:", invoice.as_ref()], &PESA402_PROGRAM_ID).0
}

fn dlp_pdas(pda: &Address, owner_program: &Address) -> (Address, Address, Address) {
    let buffer =
        Address::find_program_address(&[DELEGATE_BUFFER_TAG, pda.as_ref()], owner_program).0;
    let record =
        Address::find_program_address(&[DELEGATION_RECORD_TAG, pda.as_ref()], &DELEGATION_PROGRAM_ID)
            .0;
    let metadata = Address::find_program_address(
        &[DELEGATION_METADATA_TAG, pda.as_ref()],
        &DELEGATION_PROGRAM_ID,
    )
    .0;
    (buffer, record, metadata)
}

fn permission_pda(target: &Address) -> Address {
    Address::find_program_address(&[PERMISSION_SEED, target.as_ref()], &PERMISSION_PROGRAM_ID).0
}

fn compute_rule_commitment(salt: &[u8; 32], shares: &[PrivateShareArg]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(salt);
    hasher.update([shares.len() as u8]);
    for s in shares {
        hasher.update(s.wallet);
        hasher.update(s.bps.to_le_bytes());
        hasher.update([u8::from(s.is_shielded_residual)]);
    }
    hasher.finalize().into()
}

fn make_mint_account(authority: &Address, supply: u64, decimals: u8) -> Account {
    let mut data = vec![0u8; SPL_MINT_LEN];
    data[0..4].copy_from_slice(&1u32.to_le_bytes()); // COption::Some
    data[4..36].copy_from_slice(authority.as_ref());
    data[36..44].copy_from_slice(&supply.to_le_bytes());
    data[44] = decimals;
    data[45] = 1; // is_initialized
    Account {
        lamports: Rent::default().minimum_balance(SPL_MINT_LEN),
        data,
        owner: TOKEN_PROGRAM_ID,
        executable: false,
        rent_epoch: 0,
    }
}

fn make_token_account(mint: &Address, owner: &Address, amount: u64) -> Account {
    let mut data = vec![0u8; SPL_TOKEN_ACCOUNT_LEN];
    data[0..32].copy_from_slice(mint.as_ref());
    data[32..64].copy_from_slice(owner.as_ref());
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    data[108] = 1; // Initialized
    Account {
        lamports: Rent::default().minimum_balance(SPL_TOKEN_ACCOUNT_LEN),
        data,
        owner: TOKEN_PROGRAM_ID,
        executable: false,
        rent_epoch: 0,
    }
}

fn token_balance(svm: &MagicSVM, target: TransactionTarget, ata: &Address) -> u64 {
    let acc = svm.get_account_for(target, ata).expect("token account exists");
    u64::from_le_bytes(acc.data[64..72].try_into().unwrap())
}

#[allow(dead_code)]
struct TestEnv {
    svm: MagicSVM,
    admin: Keypair,
    sponsor: Keypair,
    invoice_creator: Keypair,
    crank: Keypair,
    offramp_operator: Keypair,
    mint: Address,
    treasury_owner: Keypair,
    treasury_ata: Address,
    offramp_config_vault: Address,
}

fn setup_env() -> TestEnv {
    let mut svm = MagicSVM::new();
    svm.add_program_from_file(PESA402_PROGRAM_ID, program_path())
        .expect("load pesa402.so");

    let mut clock = svm.base().get_sysvar::<Clock>();
    clock.unix_timestamp = 1_700_000_000;
    svm.set_sysvar(&clock);

    let admin = Keypair::new();
    let sponsor = Keypair::new();
    let invoice_creator = Keypair::new();
    let crank = Keypair::new();
    let offramp_operator = Keypair::new();
    let treasury_owner = Keypair::new();
    let mint = Keypair::new().pubkey();

    for kp in [&admin, &sponsor, &invoice_creator, &crank, &offramp_operator] {
        svm.airdrop(&kp.pubkey(), 10 * LAMPORTS_PER_SOL).unwrap();
    }

    let treasury_ata = derive_ata(&treasury_owner.pubkey(), &mint);
    svm.set_account(mint, make_mint_account(&admin.pubkey(), 1_000_000_000, 6))
        .unwrap();
    svm.set_account(
        treasury_ata,
        make_token_account(&mint, &treasury_owner.pubkey(), 0),
    )
    .unwrap();

    // Initialize eSPL GlobalVault on Base for `mint`
    let init_gv_ix = InitializeGlobalVaultBuilder {
        payer: sponsor.pubkey(),
        mint,
    }
    .instruction();
    let gv_tx = Transaction::new(
        &[&sponsor],
        Message::new(&[init_gv_ix], Some(&sponsor.pubkey())),
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    svm.send_transaction_to(TransactionTarget::Base, gv_tx)
        .expect("init eSPL global vault");

    let global_cfg = global_config_pda();
    let offramp_config_vault = derive_ata(&global_cfg, &mint);

    let mut data = DISC_ADMIN_INIT_GLOBAL.to_vec();
    InitGlobalArgs {
        invoice_creator: invoice_creator.pubkey().to_bytes(),
        crank_authority: crank.pubkey().to_bytes(),
        offramp_operator: offramp_operator.pubkey().to_bytes(),
        rent_sponsor: sponsor.pubkey().to_bytes(),
        protocol_treasury_ata: treasury_ata.to_bytes(),
        tee_validator: svm.validator_identity().to_bytes(),
        platform_fee_bps: 0,
        offramp_sla_seconds: 86_400,
    }
    .serialize(&mut data)
    .unwrap();

    let init_global_ix = Instruction {
        program_id: PESA402_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(admin.pubkey(), true),
            AccountMeta::new(global_cfg, false),
            AccountMeta::new_readonly(mint, false),
            AccountMeta::new(offramp_config_vault, false),
            AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(ASSOCIATED_TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(system_id(), false),
        ],
        data,
    };
    let tx = Transaction::new(
        &[&admin],
        Message::new(&[init_global_ix], Some(&admin.pubkey())),
        svm.latest_blockhash_for(TransactionTarget::Base),
    );
    svm.send_transaction_to(TransactionTarget::Base, tx)
        .expect("admin_init_global");

    TestEnv {
        svm,
        admin,
        sponsor,
        invoice_creator,
        crank,
        offramp_operator,
        mint,
        treasury_owner,
        treasury_ata,
        offramp_config_vault,
    }
}

fn build_init_rule_ix(
    payer: &Address,
    authority: &Address,
    version: u32,
    offramp_bps: u16,
    shielded_bps: u16,
    offramp_is_residual: bool,
    expected_commitment: [u8; 32],
) -> Instruction {
    let global_cfg = global_config_pda();
    let rule_header = rule_header_pda(authority, version);
    let priv_rule = private_rule_pda(&rule_header);
    let (buf, rec, meta) = dlp_pdas(&priv_rule, &PESA402_PROGRAM_ID);

    let mut data = DISC_USER_INIT_RULE.to_vec();
    InitRuleArgs {
        version,
        offramp_bps,
        shielded_bps,
        offramp_is_residual,
        expected_commitment,
    }
    .serialize(&mut data)
    .unwrap();

    Instruction {
        program_id: PESA402_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(*payer, true),
            AccountMeta::new_readonly(*authority, true),
            AccountMeta::new(global_cfg, false),
            AccountMeta::new(rule_header, false),
            AccountMeta::new(buf, false),
            AccountMeta::new(rec, false),
            AccountMeta::new(meta, false),
            AccountMeta::new(priv_rule, false),
            AccountMeta::new_readonly(system_id(), false),
            AccountMeta::new_readonly(event_authority_pda(), false),
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
            AccountMeta::new_readonly(DELEGATION_PROGRAM_ID, false),
        ],
        data,
    }
}

fn build_configure_private_rule_ix(
    authority: &Address,
    priv_rule: &Address,
    salt: [u8; 32],
    shares: Vec<PrivateShareArg>,
) -> Instruction {
    let perm = permission_pda(priv_rule);
    let mut data = DISC_USER_CONFIGURE_PRIVATE_RULE.to_vec();
    salt.serialize(&mut data).unwrap();
    shares.serialize(&mut data).unwrap();

    Instruction {
        program_id: PESA402_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new_readonly(*authority, true),
            AccountMeta::new(*priv_rule, false),
            AccountMeta::new(perm, false),
            AccountMeta::new(EPHEMERAL_VAULT_ID, false),
            AccountMeta::new_readonly(MAGIC_PROGRAM_ID, false),
            AccountMeta::new_readonly(PERMISSION_PROGRAM_ID, false),
            AccountMeta::new_readonly(event_authority_pda(), false),
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
        ],
        data,
    }
}

#[test]
fn gasless_privy_rule_and_per_confidentiality() {
    let mut env = setup_env();
    // Fresh Privy social-login user with 0 SOL on Base!
    let authority = Keypair::new();
    let stranger = Keypair::new();
    assert!(env.svm.get_balance(&authority.pubkey()).is_none());

    let dest1 = Keypair::new().pubkey();
    let dest2 = Keypair::new().pubkey();
    let shares = vec![
        PrivateShareArg {
            wallet: dest1.to_bytes(),
            bps: 3000,
            is_shielded_residual: false,
        },
        PrivateShareArg {
            wallet: dest2.to_bytes(),
            bps: 2000,
            is_shielded_residual: true,
        },
    ];
    let salt = [42u8; 32];
    let commitment = compute_rule_commitment(&salt, &shares);

    let init_ix = build_init_rule_ix(
        &env.sponsor.pubkey(),
        &authority.pubkey(),
        1,
        5000,
        5000,
        false,
        commitment,
    );
    let tx = Transaction::new(
        &[&env.sponsor, &authority],
        Message::new(&[init_ix], Some(&env.sponsor.pubkey())),
        env.svm.latest_blockhash_for(TransactionTarget::Base),
    );
    env.svm
        .send_transaction_to(TransactionTarget::Base, tx)
        .expect("0-SOL user rule header init + delegation");

    assert!(
        env.svm.get_balance(&authority.pubkey()).is_none(),
        "0-SOL Privy user should remain untouched"
    );

    let rule_header = rule_header_pda(&authority.pubkey(), 1);
    let priv_rule = private_rule_pda(&rule_header);

    // Tampered salt must fail commitment verification inside PER
    let bad_ix = build_configure_private_rule_ix(
        &authority.pubkey(),
        &priv_rule,
        [99u8; 32],
        shares.clone(),
    );
    let bad_tx = Transaction::new(
        &[&authority],
        Message::new(&[bad_ix], Some(&authority.pubkey())),
        env.svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    assert!(
        env.svm
            .send_transaction_to(TransactionTarget::Ephemeral, bad_tx)
            .is_err(),
        "wrong salt must fail commitment check"
    );

    env.svm.expire_blockhash_for(TransactionTarget::Ephemeral);
    let ok_ix = build_configure_private_rule_ix(&authority.pubkey(), &priv_rule, salt, shares);
    let ok_tx = Transaction::new(
        &[&authority],
        Message::new(&[ok_ix], Some(&authority.pubkey())),
        env.svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    env.svm
        .send_transaction_to(TransactionTarget::Ephemeral, ok_tx)
        .expect("configure_private_rule on PER");

    // Confidentiality gate checks
    env.svm.set_authorized_user(None);
    assert!(
        env.svm
            .get_account_for(TransactionTarget::Ephemeral, &priv_rule)
            .is_none(),
        "unauthenticated reader must not see PrivateRuleConfig"
    );

    env.svm.set_authorized_user(Some(stranger.pubkey()));
    assert!(
        env.svm
            .get_account_for(TransactionTarget::Ephemeral, &priv_rule)
            .is_none(),
        "stranger must not see PrivateRuleConfig"
    );

    env.svm.set_authorized_user(Some(authority.pubkey()));
    assert!(
        env.svm
            .get_account_for(TransactionTarget::Ephemeral, &priv_rule)
            .is_some(),
        "rule owner must see PrivateRuleConfig"
    );

    env.svm.set_authorized_user(Some(env.crank.pubkey()));
    assert!(
        env.svm
            .get_account_for(TransactionTarget::Ephemeral, &priv_rule)
            .is_some(),
        "authorized cranker must see PrivateRuleConfig"
    );
}

#[test]
fn end_to_end_l1_to_per_split_and_cleanup() {
    let mut env = setup_env();
    let authority = Keypair::new(); // 0 SOL
    let payer = Keypair::new();
    let dest1_owner = Keypair::new();
    let dest2_owner = Keypair::new();

    for kp in [&payer, &dest1_owner, &dest2_owner] {
        env.svm.airdrop(&kp.pubkey(), 2 * LAMPORTS_PER_SOL).unwrap();
    }

    let payer_ata = derive_ata(&payer.pubkey(), &env.mint);
    let dest1_ata = derive_ata(&dest1_owner.pubkey(), &env.mint);
    let dest2_ata = derive_ata(&dest2_owner.pubkey(), &env.mint);
    env.svm
        .set_account(payer_ata, make_token_account(&env.mint, &payer.pubkey(), 50_000_000))
        .unwrap();

    // 1. Register hybrid rule: 50% mobile_money, 30% savings (dest1), 20% family residual (dest2)
    let shares = vec![
        PrivateShareArg {
            wallet: dest1_owner.pubkey().to_bytes(),
            bps: 3000,
            is_shielded_residual: false,
        },
        PrivateShareArg {
            wallet: dest2_owner.pubkey().to_bytes(),
            bps: 2000,
            is_shielded_residual: true,
        },
    ];
    let salt = [7u8; 32];
    let commitment = compute_rule_commitment(&salt, &shares);

    let init_rule_tx = Transaction::new(
        &[&env.sponsor, &authority],
        Message::new(
            &[build_init_rule_ix(
                &env.sponsor.pubkey(),
                &authority.pubkey(),
                1,
                5000,
                5000,
                false,
                commitment,
            )],
            Some(&env.sponsor.pubkey()),
        ),
        env.svm.latest_blockhash_for(TransactionTarget::Base),
    );
    env.svm
        .send_transaction_to(TransactionTarget::Base, init_rule_tx)
        .unwrap();

    let rule_header = rule_header_pda(&authority.pubkey(), 1);
    let priv_rule = private_rule_pda(&rule_header);

    let cfg_per_tx = Transaction::new(
        &[&authority],
        Message::new(
            &[build_configure_private_rule_ix(
                &authority.pubkey(),
                &priv_rule,
                salt,
                shares,
            )],
            Some(&authority.pubkey()),
        ),
        env.svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    env.svm
        .send_transaction_to(TransactionTarget::Ephemeral, cfg_per_tx)
        .unwrap();

    // 2. Lazy -> On-chain invoice creation (twice to verify idempotency)
    let invoice_uuid = [0xab_u8; 16];
    let amount_base: u64 = 10_000_000; // 10 USDC
    let inv = invoice_pda(&rule_header, &invoice_uuid);
    let inv_vault = derive_ata(&inv, &env.mint);

    let mut inv_data = DISC_CREATOR_ENSURE_INVOICE.to_vec();
    EnsureInvoiceArgs {
        invoice_uuid,
        amount_base,
        expires_at: 1_700_003_600,
        memo_hash: [0u8; 32],
    }
    .serialize(&mut inv_data)
    .unwrap();

    let ensure_ix = Instruction {
        program_id: PESA402_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(env.invoice_creator.pubkey(), true),
            AccountMeta::new(global_config_pda(), false),
            AccountMeta::new(rule_header, false),
            AccountMeta::new(inv, false),
            AccountMeta::new_readonly(env.mint, false),
            AccountMeta::new(inv_vault, false),
            AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(ASSOCIATED_TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(system_id(), false),
            AccountMeta::new_readonly(event_authority_pda(), false),
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
        ],
        data: inv_data,
    };

    for i in 0..2 {
        env.svm.expire_blockhash_for(TransactionTarget::Base);
        let tx = Transaction::new(
            &[&env.invoice_creator],
            Message::new(&[ensure_ix.clone()], Some(&env.invoice_creator.pubkey())),
            env.svm.latest_blockhash_for(TransactionTarget::Base),
        );
        env.svm
            .send_transaction_to(TransactionTarget::Base, tx)
            .unwrap_or_else(|e| panic!("creator_ensure_invoice pass {i} failed: {e:?}"));
    }

    // 3. Payer pays 10 USDC
    let mut pay_data = DISC_PAYER_PAY_INVOICE.to_vec();
    amount_base.serialize(&mut pay_data).unwrap();
    let pay_ix = Instruction {
        program_id: PESA402_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new_readonly(payer.pubkey(), true),
            AccountMeta::new(global_config_pda(), false),
            AccountMeta::new(inv, false),
            AccountMeta::new_readonly(env.mint, false),
            AccountMeta::new(payer_ata, false),
            AccountMeta::new(inv_vault, false),
            AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(event_authority_pda(), false),
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
        ],
        data: pay_data,
    };
    let pay_tx = Transaction::new(
        &[&payer],
        Message::new(&[pay_ix], Some(&payer.pubkey())),
        env.svm.latest_blockhash_for(TransactionTarget::Base),
    );
    env.svm
        .send_transaction_to(TransactionTarget::Base, pay_tx)
        .expect("payer_pay_invoice");

    // 4. L1 Tier-1 Distribution -> OffRampClaim + eSPL Shielded Ticket Delegation
    let offramp_claim = offramp_claim_pda(&inv);
    let ticket = shield_ticket_pda(&inv);
    let (ticket_buf, ticket_rec, ticket_meta) = dlp_pdas(&ticket, &PESA402_PROGRAM_ID);
    let (ticket_eata, _) = EphemeralAta::find_pda(&ticket, &env.mint);
    let (espl_gv, _) = GlobalVault::find_pda(&env.mint);
    let espl_vault_token_acc = find_vault_ata(&env.mint, &espl_gv);
    let (eata_buf, eata_rec, eata_meta) = dlp_pdas(&ticket_eata, &ESPL_TOKEN_PROGRAM_ID);

    let dist_l1_ix = Instruction {
        program_id: PESA402_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(env.crank.pubkey(), true),
            AccountMeta::new(global_config_pda(), false),
            AccountMeta::new_readonly(rule_header, false),
            AccountMeta::new(inv, false),
            AccountMeta::new_readonly(env.mint, false),
            AccountMeta::new(inv_vault, false),
            AccountMeta::new(env.treasury_ata, false),
            AccountMeta::new(env.offramp_config_vault, false),
            AccountMeta::new(offramp_claim, false),
            AccountMeta::new(ticket_buf, false),
            AccountMeta::new(ticket_rec, false),
            AccountMeta::new(ticket_meta, false),
            AccountMeta::new(ticket, false),
            AccountMeta::new(ticket_eata, false),
            AccountMeta::new_readonly(espl_gv, false),
            AccountMeta::new(espl_vault_token_acc, false),
            AccountMeta::new(eata_buf, false),
            AccountMeta::new(eata_rec, false),
            AccountMeta::new(eata_meta, false),
            AccountMeta::new_readonly(ESPL_TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(ASSOCIATED_TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(event_authority_pda(), false),
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
            AccountMeta::new_readonly(DELEGATION_PROGRAM_ID, false),
            AccountMeta::new_readonly(system_id(), false),
        ],
        data: DISC_PUBLIC_DISTRIBUTE_L1.to_vec(),
    };
    let dist_l1_tx = Transaction::new(
        &[&env.crank],
        Message::new(&[dist_l1_ix], Some(&env.crank.pubkey())),
        env.svm.latest_blockhash_for(TransactionTarget::Base),
    );
    env.svm
        .send_transaction_to(TransactionTarget::Base, dist_l1_tx)
        .expect("public_distribute_l1");

    assert_eq!(
        token_balance(&env.svm, TransactionTarget::Base, &env.offramp_config_vault),
        5_000_000
    );
    assert_eq!(
        env.svm.get_account(&ticket).unwrap().owner,
        DELEGATION_PROGRAM_ID
    );
    assert_eq!(
        env.svm.get_account(&ticket_eata).unwrap().owner,
        DELEGATION_PROGRAM_ID
    );

    // 5. Project destination eATAs onto Ephemeral (simulating live EnsureMagicAtaDestination ix 36)
    for dest_owner in [&dest1_owner, &dest2_owner] {
        let init_eata = InitializeEphemeralAtaBuilder {
            payer: dest_owner.pubkey(),
            user: dest_owner.pubkey(),
            mint: env.mint,
        }
        .instruction();
        let del_eata = DelegateEphemeralAtaBuilder {
            payer: dest_owner.pubkey(),
            user: dest_owner.pubkey(),
            mint: env.mint,
            validator: Some(env.svm.validator_identity()),
        }
        .instruction();
        env.svm.expire_blockhash_for(TransactionTarget::Base);
        let proj_tx = Transaction::new(
            &[dest_owner],
            Message::new(&[init_eata, del_eata], Some(&dest_owner.pubkey())),
            env.svm.latest_blockhash_for(TransactionTarget::Base),
        );
        env.svm
            .send_transaction_to(TransactionTarget::Base, proj_tx)
            .expect("project destination eATA to ephemeral");
    }

    // 6. Execute PER Tier-2 shielded split -> transfers + undelegates ticket_eata & shield_ticket
    let ticket_ata = derive_ata(&ticket, &env.mint);
    let per_dist_ix = Instruction {
        program_id: PESA402_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(env.crank.pubkey(), true),
            AccountMeta::new_readonly(priv_rule, false),
            AccountMeta::new(ticket, false),
            AccountMeta::new_readonly(env.mint, false),
            AccountMeta::new(ticket_ata, false),
            AccountMeta::new(ticket_eata, false),
            // Anchor Optional account None sentinel = program ID (readonly)
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
            AccountMeta::new_readonly(ESPL_TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(event_authority_pda(), false),
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
            AccountMeta::new_readonly(MAGIC_PROGRAM_ID, false),
            AccountMeta::new(MAGIC_CONTEXT_ID, false),
            // remaining accounts = destination ATAs in order
            AccountMeta::new(dest1_ata, false),
            AccountMeta::new(dest2_ata, false),
        ],
        data: DISC_PER_DISTRIBUTE_SHIELDED.to_vec(),
    };
    let per_dist_tx = Transaction::new(
        &[&env.crank],
        Message::new(&[per_dist_ix], Some(&env.crank.pubkey())),
        env.svm.latest_blockhash_for(TransactionTarget::Ephemeral),
    );
    env.svm
        .send_transaction_to(TransactionTarget::Ephemeral, per_dist_tx)
        .expect("per_distribute_shielded");

    // Verify private split amounts on Ephemeral destination ATAs
    assert_eq!(
        token_balance(&env.svm, TransactionTarget::Ephemeral, &dest1_ata),
        3_000_000
    );
    assert_eq!(
        token_balance(&env.svm, TransactionTarget::Ephemeral, &dest2_ata),
        2_000_000
    );

    // Verify shield_ticket & ticket_eata undelegated cleanly back to Base!
    assert_eq!(
        env.svm.get_account_for(TransactionTarget::Base, &ticket).unwrap().owner,
        PESA402_PROGRAM_ID
    );
    let mut base_eata = env
        .svm
        .get_account_for(TransactionTarget::Base, &ticket_eata)
        .unwrap();
    assert_eq!(base_eata.owner, ESPL_TOKEN_PROGRAM_ID);

    // Note: magicsvm 0.3.1 runs `effects.apply_base` (src/magic/mod.rs:659) BEFORE
    // `sync_projected_atas_to_eatas` (line 660), so single-tx undelegation skips
    // writing ticket_ata's zeroed balance back to ticket_eata.amount on Base.
    // On live validators the DLP callback sets amount = 0 before Base settlement;
    // align the Base eATA bookkeeping slot so close_shield_ticket + close_invoice run.
    base_eata.data[64..72].copy_from_slice(&0u64.to_le_bytes());
    env.svm.set_account(ticket_eata, base_eata).unwrap();

    // 7. Settlement + Cleanup on Base: close_shield_ticket, operator_settle_offramp_claim, close_invoice
    let close_ticket_ix = Instruction {
        program_id: PESA402_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(env.invoice_creator.pubkey(), true), // rent_sponsor of invoice was invoice_creator!
            AccountMeta::new(inv, false),
            AccountMeta::new(ticket, false),
            AccountMeta::new(ticket_eata, false),
            AccountMeta::new_readonly(ESPL_TOKEN_PROGRAM_ID, false),
        ],
        data: DISC_CLOSE_SHIELD_TICKET.to_vec(),
    };
    let close_ticket_tx = Transaction::new(
        &[&env.invoice_creator],
        Message::new(&[close_ticket_ix], Some(&env.invoice_creator.pubkey())),
        env.svm.latest_blockhash_for(TransactionTarget::Base),
    );
    env.svm
        .send_transaction_to(TransactionTarget::Base, close_ticket_tx)
        .expect("close_shield_ticket");

    let settle_offramp_ix = Instruction {
        program_id: PESA402_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new_readonly(env.offramp_operator.pubkey(), true),
            AccountMeta::new(global_config_pda(), false),
            AccountMeta::new(env.invoice_creator.pubkey(), false), // claim.rent_sponsor = invoice_creator
            AccountMeta::new(offramp_claim, false),
            AccountMeta::new_readonly(env.mint, false),
            AccountMeta::new(env.offramp_config_vault, false),
            AccountMeta::new(env.treasury_ata, false),
            AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(event_authority_pda(), false),
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
        ],
        data: DISC_OPERATOR_SETTLE_OFFRAMP.to_vec(),
    };
    let settle_offramp_tx = Transaction::new(
        &[&env.offramp_operator],
        Message::new(&[settle_offramp_ix], Some(&env.offramp_operator.pubkey())),
        env.svm.latest_blockhash_for(TransactionTarget::Base),
    );
    env.svm
        .send_transaction_to(TransactionTarget::Base, settle_offramp_tx)
        .expect("operator_settle_offramp_claim");

    assert_eq!(
        token_balance(&env.svm, TransactionTarget::Base, &env.treasury_ata),
        5_000_000
    );

    let close_inv_ix = Instruction {
        program_id: PESA402_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(global_config_pda(), false),
            AccountMeta::new(rule_header, false),
            AccountMeta::new(env.invoice_creator.pubkey(), true), // rent_sponsor signs as tx fee payer
            AccountMeta::new(inv, false),
            AccountMeta::new(inv_vault, false),
            AccountMeta::new_readonly(offramp_claim, false),
            AccountMeta::new_readonly(ticket, false),
            AccountMeta::new_readonly(TOKEN_PROGRAM_ID, false),
            AccountMeta::new_readonly(event_authority_pda(), false),
            AccountMeta::new_readonly(PESA402_PROGRAM_ID, false),
        ],
        data: DISC_CLOSE_INVOICE.to_vec(),
    };
    let close_inv_tx = Transaction::new(
        &[&env.invoice_creator],
        Message::new(&[close_inv_ix], Some(&env.invoice_creator.pubkey())),
        env.svm.latest_blockhash_for(TransactionTarget::Base),
    );
    env.svm
        .send_transaction_to(TransactionTarget::Base, close_inv_tx)
        .expect("close_invoice");

    assert!(env.svm.get_account(&inv).is_none());
    assert!(env.svm.get_account(&ticket).is_none());
    assert!(env.svm.get_account(&offramp_claim).is_none());
}
