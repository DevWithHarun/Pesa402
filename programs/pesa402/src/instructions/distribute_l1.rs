use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;
use anchor_lang::AccountSerialize;
use anchor_spl::associated_token::{self, AssociatedToken};
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};
use ephemeral_rollups_sdk::anchor::delegate;
use ephemeral_rollups_sdk::consts::ESPL_TOKEN_PROGRAM_ID;
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::pda::{
    DELEGATE_BUFFER_TAG, DELEGATION_METADATA_TAG, DELEGATION_RECORD_TAG,
};
use ephemeral_spl_api::instruction::ESplInstruction;
use ephemeral_spl_api::state::ephemeral_ata::EphemeralAta;
use ephemeral_spl_api::state::global_vault::GlobalVault;
use solana_address::Address;

use crate::errors::Pesa402Error;
use crate::events::InvoiceDistributedL1;
use crate::instructions::helpers::create_pda_allow_prefund;
use crate::math::split_tier1;
use crate::state::{
    GlobalConfig, Invoice, InvoiceState, OffRampClaim, OperatingMode, RuleHeader,
    ShieldTicketStatus, ShieldedSplitTicket, GLOBAL_CONFIG_SEED, INVOICE_SEED, OFFRAMP_CLAIM_SEED,
    RULE_SEED, SHIELD_TICKET_SEED,
};

#[event_cpi]
#[delegate]
#[derive(Accounts)]
pub struct PublicDistributeL1<'info> {
    /// Permissionless cranker paying temporary ticket/eATA rent (recovered via rent_sponsor).
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        seeds = [GLOBAL_CONFIG_SEED],
        bump = global_config.bump
    )]
    pub global_config: Box<Account<'info, GlobalConfig>>,

    #[account(
        seeds = [RULE_SEED, rule_header.authority.as_ref(), &rule_header.version.to_le_bytes()],
        bump = rule_header.bump
    )]
    pub rule_header: Box<Account<'info, RuleHeader>>,

    #[account(
        mut,
        seeds = [INVOICE_SEED, rule_header.key().as_ref(), &invoice.invoice_uuid],
        bump = invoice.bump,
        has_one = rule_header @ Pesa402Error::InvalidAccountOwner
    )]
    pub invoice: Box<Account<'info, Invoice>>,

    #[account(address = global_config.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,

    #[account(
        mut,
        address = invoice.vault_ata
    )]
    pub invoice_vault: Box<Account<'info, TokenAccount>>,

    /// CHECK: Protocol treasury USDC ATA validated against `global_config.protocol_treasury_ata` and SPL Token CPI.
    #[account(
        mut,
        address = global_config.protocol_treasury_ata
    )]
    pub protocol_treasury_ata: UncheckedAccount<'info>,

    /// CHECK: Canonical USDC ATA owned by `global_config` validated against derived ATA and SPL Token CPI.
    #[account(
        mut,
        address = associated_token::get_associated_token_address(&global_config.key(), &global_config.usdc_mint)
    )]
    pub offramp_config_vault: UncheckedAccount<'info>,

    /// CHECK: OffRampClaim PDA; initialized if `offramp_amount > 0`.
    #[account(
        mut,
        seeds = [OFFRAMP_CLAIM_SEED, invoice.key().as_ref()],
        bump
    )]
    pub offramp_claim: UncheckedAccount<'info>,

    /// CHECK: ShieldedSplitTicket PDA; initialized & delegated if `shielded_amount > 0`.
    #[account(
        mut,
        del,
        seeds = [SHIELD_TICKET_SEED, invoice.key().as_ref()],
        bump
    )]
    pub shield_ticket: UncheckedAccount<'info>,

    /// CHECK: eSPL EphemeralAta PDA for `[shield_ticket, usdc_mint]`.
    #[account(mut)]
    pub ticket_eata: UncheckedAccount<'info>,

    /// CHECK: eSPL GlobalVault PDA for `[usdc_mint]`.
    pub espl_global_vault: UncheckedAccount<'info>,

    /// CHECK: eSPL GlobalVault token account holding vaulted USDC.
    #[account(mut)]
    pub espl_vault_token_acc: UncheckedAccount<'info>,

    /// CHECK: DLP delegation buffer for `ticket_eata` (seeds under `espl_program`).
    #[account(mut)]
    pub ticket_eata_buffer: UncheckedAccount<'info>,

    /// CHECK: DLP delegation record for `ticket_eata`.
    #[account(mut)]
    pub ticket_eata_delegation_record: UncheckedAccount<'info>,

    /// CHECK: DLP delegation metadata for `ticket_eata`.
    #[account(mut)]
    pub ticket_eata_delegation_metadata: UncheckedAccount<'info>,

    /// CHECK: MagicBlock Ephemeral SPL Token program (`ESPL_TOKEN_PROGRAM_ID`).
    #[account(address = ESPL_TOKEN_PROGRAM_ID)]
    pub espl_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

pub fn handle_public_distribute_l1(ctx: Context<PublicDistributeL1>) -> Result<()> {
    let mode = ctx.accounts.global_config.mode;
    let platform_fee_bps = ctx.accounts.global_config.platform_fee_bps;
    let offramp_sla_seconds = ctx.accounts.global_config.offramp_sla_seconds;
    let crank_authority = ctx.accounts.global_config.crank_authority;
    let tee_validator = ctx.accounts.global_config.tee_validator;
    require!(
        mode != OperatingMode::WithdrawOnly,
        Pesa402Error::WithdrawOnlyMode
    );

    if matches!(
        ctx.accounts.invoice.state,
        InvoiceState::DistributedL1 | InvoiceState::Completed
    ) {
        return err!(Pesa402Error::AlreadyDistributed);
    }
    require!(
        ctx.accounts.invoice.state == InvoiceState::Open,
        Pesa402Error::InvalidInvoiceState
    );

    let gross = ctx.accounts.invoice_vault.amount;
    require!(
        gross >= ctx.accounts.invoice.amount_base,
        Pesa402Error::VaultUnderfunded
    );

    let t1 = split_tier1(
        gross,
        platform_fee_bps,
        ctx.accounts.rule_header.offramp_bps,
        ctx.accounts.rule_header.shielded_bps,
        ctx.accounts.rule_header.offramp_is_residual,
    )?;

    let rule_header_key = ctx.accounts.rule_header.key();
    let private_rule_key = ctx.accounts.rule_header.private_rule;
    let inv_key = ctx.accounts.invoice.key();
    let inv_authority = ctx.accounts.invoice.authority;
    let inv_rent_sponsor = ctx.accounts.invoice.rent_sponsor;
    let inv_mint = ctx.accounts.invoice.mint;
    let inv_uuid = ctx.accounts.invoice.invoice_uuid;
    let inv_bump = ctx.accounts.invoice.bump;
    let inv_signer_seeds: &[&[u8]] = &[
        INVOICE_SEED,
        rule_header_key.as_ref(),
        &inv_uuid,
        &[inv_bump],
    ];
    let decimals = ctx.accounts.usdc_mint.decimals;

    // 1. Transfer protocol fee (if configured > 0)
    if t1.fee_amount > 0 {
        token::transfer_checked(
            CpiContext::new_with_signer(
                Token::id(),
                TransferChecked {
                    from: ctx.accounts.invoice_vault.to_account_info(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.protocol_treasury_ata.to_account_info(),
                    authority: ctx.accounts.invoice.to_account_info(),
                },
                &[inv_signer_seeds],
            ),
            t1.fee_amount,
            decimals,
        )?;
    }

    let now = Clock::get()?.unix_timestamp;
    let mut offramp_claim_key = Pubkey::default();

    // 2. Lock mobile-money share into OffRampVault + OffRampClaim PDA
    if t1.offramp_amount > 0 {
        token::transfer_checked(
            CpiContext::new_with_signer(
                Token::id(),
                TransferChecked {
                    from: ctx.accounts.invoice_vault.to_account_info(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.offramp_config_vault.to_account_info(),
                    authority: ctx.accounts.invoice.to_account_info(),
                },
                &[inv_signer_seeds],
            ),
            t1.offramp_amount,
            decimals,
        )?;

        let claim_bump = ctx.bumps.offramp_claim;
        let claim_seeds: &[&[u8]] = &[OFFRAMP_CLAIM_SEED, inv_key.as_ref(), &[claim_bump]];
        create_pda_allow_prefund(
            &ctx.accounts.payer.to_account_info(),
            &ctx.accounts.offramp_claim.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            8 + OffRampClaim::INIT_SPACE,
            0,
            claim_seeds,
        )?;

        let claim_state = OffRampClaim {
            invoice: inv_key,
            recipient_authority: inv_authority,
            rent_sponsor: inv_rent_sponsor,
            mint: inv_mint,
            amount_base: t1.offramp_amount,
            created_at: now,
            sla_expires_at: now
                .checked_add(offramp_sla_seconds)
                .ok_or(Pesa402Error::MathOverflow)?,
            bump: claim_bump,
            _reserved: [0u8; 16],
        };
        let mut data = ctx.accounts.offramp_claim.try_borrow_mut_data()?;
        let mut writer: &mut [u8] = &mut data[..];
        claim_state.try_serialize(&mut writer)?;
        offramp_claim_key = ctx.accounts.offramp_claim.key();
    }

    let mut shield_ticket_key = Pubkey::default();

    // 3. Deposit shielded share into eSPL + delegate ticket & eATA to PER
    if t1.shielded_amount > 0 {
        let ticket_bump = ctx.bumps.shield_ticket;
        shield_ticket_key = ctx.accounts.shield_ticket.key();
        let ticket_seeds: &[&[u8]] = &[SHIELD_TICKET_SEED, inv_key.as_ref(), &[ticket_bump]];

        // Verify eSPL PDAs deterministically
        let ticket_addr = Address::new_from_array(shield_ticket_key.to_bytes());
        let mint_addr = Address::new_from_array(ctx.accounts.usdc_mint.key().to_bytes());
        let (expected_eata, _) = EphemeralAta::find_pda(&ticket_addr, &mint_addr);
        let (expected_global_vault, _) = GlobalVault::find_pda(&mint_addr);
        require_keys_eq!(
            ctx.accounts.ticket_eata.key(),
            Pubkey::new_from_array(expected_eata.to_bytes()),
            Pesa402Error::InvalidAccountOwner
        );
        require_keys_eq!(
            ctx.accounts.espl_global_vault.key(),
            Pubkey::new_from_array(expected_global_vault.to_bytes()),
            Pesa402Error::InvalidAccountOwner
        );

        let (expected_eata_buf, _) = Pubkey::find_program_address(
            &[DELEGATE_BUFFER_TAG, ctx.accounts.ticket_eata.key().as_ref()],
            &ctx.accounts.espl_program.key(),
        );
        let (expected_eata_rec, _) = Pubkey::find_program_address(
            &[DELEGATION_RECORD_TAG, ctx.accounts.ticket_eata.key().as_ref()],
            &ctx.accounts.delegation_program.key(),
        );
        let (expected_eata_meta, _) = Pubkey::find_program_address(
            &[DELEGATION_METADATA_TAG, ctx.accounts.ticket_eata.key().as_ref()],
            &ctx.accounts.delegation_program.key(),
        );
        require_keys_eq!(
            ctx.accounts.ticket_eata_buffer.key(),
            expected_eata_buf,
            Pesa402Error::InvalidAccountOwner
        );
        require_keys_eq!(
            ctx.accounts.ticket_eata_delegation_record.key(),
            expected_eata_rec,
            Pesa402Error::InvalidAccountOwner
        );
        require_keys_eq!(
            ctx.accounts.ticket_eata_delegation_metadata.key(),
            expected_eata_meta,
            Pesa402Error::InvalidAccountOwner
        );

        // Initialize ShieldedSplitTicket
        create_pda_allow_prefund(
            &ctx.accounts.payer.to_account_info(),
            &ctx.accounts.shield_ticket.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            8 + ShieldedSplitTicket::INIT_SPACE,
            0,
            ticket_seeds,
        )?;
        {
            let ticket_state = ShieldedSplitTicket {
                invoice: inv_key,
                private_rule: private_rule_key,
                authority: inv_authority,
                crank_authority,
                rent_sponsor: inv_rent_sponsor,
                mint: inv_mint,
                net_amount: t1.net_amount,
                shielded_amount: t1.shielded_amount,
                status: ShieldTicketStatus::PendingPer,
                bump: ticket_bump,
                _reserved: [0u8; 16],
            };
            let mut data = ctx.accounts.shield_ticket.try_borrow_mut_data()?;
            let mut writer: &mut [u8] = &mut data[..];
            ticket_state.try_serialize(&mut writer)?;
        }

        // eSPL ix 0: InitializeEphemeralAta for shield_ticket
        let init_eata_ix = Instruction {
            program_id: ctx.accounts.espl_program.key(),
            accounts: vec![
                AccountMeta::new(ctx.accounts.ticket_eata.key(), false),
                AccountMeta::new(ctx.accounts.payer.key(), true),
                AccountMeta::new_readonly(shield_ticket_key, false),
                AccountMeta::new_readonly(ctx.accounts.usdc_mint.key(), false),
                AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
            ],
            data: ESplInstruction::InitializeEphemeralAta.to_vec(),
        };
        invoke_signed(
            &init_eata_ix,
            &[
                ctx.accounts.ticket_eata.to_account_info(),
                ctx.accounts.payer.to_account_info(),
                ctx.accounts.shield_ticket.to_account_info(),
                ctx.accounts.usdc_mint.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
            ],
            &[],
        )?;

        // eSPL ix 2: DepositSplTokens from invoice_vault (signed by invoice PDA) -> ticket_eata
        let deposit_ix = Instruction {
            program_id: ctx.accounts.espl_program.key(),
            accounts: vec![
                AccountMeta::new(ctx.accounts.ticket_eata.key(), false),
                AccountMeta::new_readonly(ctx.accounts.espl_global_vault.key(), false),
                AccountMeta::new_readonly(ctx.accounts.usdc_mint.key(), false),
                AccountMeta::new(ctx.accounts.invoice_vault.key(), false),
                AccountMeta::new(ctx.accounts.espl_vault_token_acc.key(), false),
                AccountMeta::new_readonly(inv_key, true),
                AccountMeta::new_readonly(ctx.accounts.token_program.key(), false),
            ],
            data: ESplInstruction::DepositSplTokens.with_data(&t1.shielded_amount.to_le_bytes()),
        };
        invoke_signed(
            &deposit_ix,
            &[
                ctx.accounts.ticket_eata.to_account_info(),
                ctx.accounts.espl_global_vault.to_account_info(),
                ctx.accounts.usdc_mint.to_account_info(),
                ctx.accounts.invoice_vault.to_account_info(),
                ctx.accounts.espl_vault_token_acc.to_account_info(),
                ctx.accounts.invoice.to_account_info(),
                ctx.accounts.token_program.to_account_info(),
            ],
            &[inv_signer_seeds],
        )?;

        // eSPL ix 4: DelegateEphemeralAta (accounts[0] = clean zero-data payer so SystemProgram can fund buffer)
        let delegate_eata_ix = Instruction {
            program_id: ctx.accounts.espl_program.key(),
            accounts: vec![
                AccountMeta::new(ctx.accounts.payer.key(), true),
                AccountMeta::new(ctx.accounts.ticket_eata.key(), false),
                AccountMeta::new_readonly(ctx.accounts.espl_program.key(), false),
                AccountMeta::new(ctx.accounts.ticket_eata_buffer.key(), false),
                AccountMeta::new(ctx.accounts.ticket_eata_delegation_record.key(), false),
                AccountMeta::new(ctx.accounts.ticket_eata_delegation_metadata.key(), false),
                AccountMeta::new_readonly(ctx.accounts.delegation_program.key(), false),
                AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
            ],
            data: ESplInstruction::DelegateEphemeralAta
                .with_data(tee_validator.as_ref()),
        };
        invoke_signed(
            &delegate_eata_ix,
            &[
                ctx.accounts.payer.to_account_info(),
                ctx.accounts.ticket_eata.to_account_info(),
                ctx.accounts.espl_program.to_account_info(),
                ctx.accounts.ticket_eata_buffer.to_account_info(),
                ctx.accounts.ticket_eata_delegation_record.to_account_info(),
                ctx.accounts.ticket_eata_delegation_metadata.to_account_info(),
                ctx.accounts.delegation_program.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
            ],
            &[],
        )?;

        // Delegate ShieldedSplitTicket PDA itself to the same TEE validator
        ctx.accounts.delegate_shield_ticket(
            &ctx.accounts.payer,
            &[SHIELD_TICKET_SEED, inv_key.as_ref()],
            DelegateConfig {
                validator: Some(tee_validator),
                ..Default::default()
            },
        )?;

        ctx.accounts.invoice.state = InvoiceState::DistributedL1;
    } else {
        ctx.accounts.invoice.state = InvoiceState::Completed;
    }

    ctx.accounts.invoice.gross_distributed = t1.gross_amount;
    ctx.accounts.invoice.fee_distributed = t1.fee_amount;
    ctx.accounts.invoice.offramp_distributed = t1.offramp_amount;
    ctx.accounts.invoice.shielded_distributed = t1.shielded_amount;

    let event_seq = ctx.accounts.global_config.next_seq()?;
    emit_cpi!(InvoiceDistributedL1 {
        event_seq,
        invoice: inv_key,
        gross_amount: t1.gross_amount,
        fee_amount: t1.fee_amount,
        offramp_amount: t1.offramp_amount,
        shielded_amount: t1.shielded_amount,
        offramp_claim: offramp_claim_key,
        shield_ticket: shield_ticket_key,
    });

    Ok(())
}
