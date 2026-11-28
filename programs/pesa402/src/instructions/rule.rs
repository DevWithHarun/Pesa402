use std::collections::BTreeSet;

use anchor_lang::prelude::*;
use anchor_lang::AccountSerialize;
use ephemeral_rollups_sdk::access_control::instructions::{
    CloseEphemeralPermissionCpi, CreateEphemeralPermissionCpi,
};
use ephemeral_rollups_sdk::access_control::structs::{
    EphemeralMembersArgs, EphemeralPermission, Member, ACCOUNT_SIGNATURES_FLAG, AUTHORITY_FLAG,
    PERMISSION_SEED, TX_BALANCES_FLAG, TX_LOGS_FLAG, TX_MESSAGE_FLAG,
};
use ephemeral_rollups_sdk::anchor::{commit, delegate};
use ephemeral_rollups_sdk::consts::{
    EPHEMERAL_VAULT_ID, MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID,
};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};

use crate::errors::Pesa402Error;
use crate::events::{PrivateRuleConfigured, RuleHeaderCreated};
use crate::instructions::helpers::{close_pda_to, create_pda_allow_prefund};
use crate::math::{compute_rule_commitment, BPS_DENOMINATOR, MAX_PRIVATE_SHARES};
use crate::state::{
    GlobalConfig, OperatingMode, PrivateRuleConfig, PrivateShare, RuleHeader, GLOBAL_CONFIG_SEED,
    PRIVATE_RULE_SEED, RULE_SEED,
};

const MAX_PERMISSION_MEMBERS: usize = 4;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitRuleArgs {
    pub version: u32,
    pub offramp_bps: u16,
    pub shielded_bps: u16,
    pub offramp_is_residual: bool,
    pub expected_commitment: [u8; 32],
}

#[event_cpi]
#[delegate]
#[derive(Accounts)]
#[instruction(args: InitRuleArgs)]
pub struct UserInitRuleHeaderAndDelegate<'info> {
    /// Rent & transaction fee payer (can be Kora / sponsor so 0-SOL Privy users work gaslessly).
    #[account(mut)]
    pub payer: Signer<'info>,

    /// Freelancer wallet authority (does NOT need SOL).
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [GLOBAL_CONFIG_SEED],
        bump = global_config.bump
    )]
    pub global_config: Box<Account<'info, GlobalConfig>>,

    #[account(
        init,
        payer = payer,
        space = 8 + RuleHeader::INIT_SPACE,
        seeds = [RULE_SEED, authority.key().as_ref(), &args.version.to_le_bytes()],
        bump
    )]
    pub rule_header: Box<Account<'info, RuleHeader>>,

    /// CHECK: Private rule shell PDA; initialized and delegated when `shielded_bps > 0`.
    #[account(
        mut,
        del,
        seeds = [PRIVATE_RULE_SEED, rule_header.key().as_ref()],
        bump
    )]
    pub private_rule: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[event_cpi]
#[derive(Accounts)]
pub struct UserConfigurePrivateRule<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [PRIVATE_RULE_SEED, private_rule.rule_header.as_ref()],
        bump = private_rule.bump,
        has_one = authority @ Pesa402Error::Unauthorized
    )]
    pub private_rule: Account<'info, PrivateRuleConfig>,

    /// CHECK: Ephemeral permission PDA derived from `[PERMISSION_SEED, private_rule]` under `PERMISSION_PROGRAM_ID`.
    #[account(
        mut,
        seeds = [PERMISSION_SEED, private_rule.key().as_ref()],
        bump,
        seeds::program = PERMISSION_PROGRAM_ID
    )]
    pub permission: UncheckedAccount<'info>,

    /// CHECK: MagicBlock ephemeral vault (`EPHEMERAL_VAULT_ID`).
    #[account(mut, address = EPHEMERAL_VAULT_ID)]
    pub ephemeral_vault: UncheckedAccount<'info>,

    /// CHECK: Magic program (`MAGIC_PROGRAM_ID`).
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,

    /// CHECK: MagicBlock Permission program (`PERMISSION_PROGRAM_ID`).
    #[account(address = PERMISSION_PROGRAM_ID)]
    pub permission_program: UncheckedAccount<'info>,
}

#[commit]
#[derive(Accounts)]
pub struct UserPrepareClosePrivateRule<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [PRIVATE_RULE_SEED, private_rule.rule_header.as_ref()],
        bump = private_rule.bump,
        has_one = authority @ Pesa402Error::Unauthorized
    )]
    pub private_rule: Account<'info, PrivateRuleConfig>,

    /// CHECK: Ephemeral permission PDA on PER.
    #[account(
        mut,
        seeds = [PERMISSION_SEED, private_rule.key().as_ref()],
        bump,
        seeds::program = PERMISSION_PROGRAM_ID
    )]
    pub permission: UncheckedAccount<'info>,

    /// CHECK: MagicBlock ephemeral vault.
    #[account(mut, address = EPHEMERAL_VAULT_ID)]
    pub ephemeral_vault: UncheckedAccount<'info>,

    /// CHECK: MagicBlock Permission program.
    #[account(address = PERMISSION_PROGRAM_ID)]
    pub permission_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct UserCloseRule<'info> {
    pub authority: Signer<'info>,

    /// CHECK: Receives reclaimed rent from RuleHeader and PrivateRuleConfig.
    #[account(mut, address = rule_header.rent_sponsor)]
    pub rent_sponsor: UncheckedAccount<'info>,

    #[account(
        mut,
        close = rent_sponsor,
        seeds = [RULE_SEED, authority.key().as_ref(), &rule_header.version.to_le_bytes()],
        bump = rule_header.bump,
        has_one = authority @ Pesa402Error::Unauthorized
    )]
    pub rule_header: Account<'info, RuleHeader>,

    /// CHECK: Optional PrivateRuleConfig PDA (already undelegated back to crate::ID if shielded_bps > 0).
    #[account(
        mut,
        seeds = [PRIVATE_RULE_SEED, rule_header.key().as_ref()],
        bump
    )]
    pub private_rule: UncheckedAccount<'info>,
}

pub fn handle_user_init_rule_header_and_delegate(
    ctx: Context<UserInitRuleHeaderAndDelegate>,
    args: InitRuleArgs,
) -> Result<()> {
    let tee_validator = ctx.accounts.global_config.tee_validator;
    let crank_authority = ctx.accounts.global_config.crank_authority;
    require!(
        ctx.accounts.global_config.mode == OperatingMode::Active,
        Pesa402Error::ProgramPaused
    );
    require!(
        args.offramp_bps
            .checked_add(args.shielded_bps)
            .ok_or(Pesa402Error::MathOverflow)?
            == BPS_DENOMINATOR as u16,
        Pesa402Error::InvalidBpsTotal
    );
    if args.shielded_bps == 0 {
        require!(args.offramp_is_residual, Pesa402Error::InvalidResidualCount);
    }

    let rule_header_key = ctx.accounts.rule_header.key();
    let authority_key = ctx.accounts.authority.key();
    let payer_key = ctx.accounts.payer.key();

    {
        let rule_header = &mut ctx.accounts.rule_header;
        rule_header.authority = authority_key;
        rule_header.rent_sponsor = payer_key;
        rule_header.private_rule = if args.shielded_bps > 0 {
            ctx.accounts.private_rule.key()
        } else {
            Pubkey::default()
        };
        rule_header.expected_commitment = args.expected_commitment;
        rule_header.open_invoice_count = 0;
        rule_header.version = args.version;
        rule_header.offramp_bps = args.offramp_bps;
        rule_header.shielded_bps = args.shielded_bps;
        rule_header.offramp_is_residual = args.offramp_is_residual;
        rule_header.bump = ctx.bumps.rule_header;
        rule_header._reserved = [0u8; 32];
    }

    if args.shielded_bps > 0 {
        let space = 8 + PrivateRuleConfig::INIT_SPACE;
        let perm_rent = ephemeral_rollups_sdk::ephemeral_accounts::rent(
            EphemeralPermission::size_of(MAX_PERMISSION_MEMBERS) as u32,
        );
        let private_rule_bump = ctx.bumps.private_rule;
        let seeds: &[&[u8]] = &[
            PRIVATE_RULE_SEED,
            rule_header_key.as_ref(),
            &[private_rule_bump],
        ];
        create_pda_allow_prefund(
            &ctx.accounts.payer.to_account_info(),
            &ctx.accounts.private_rule.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            space,
            perm_rent,
            seeds,
        )?;

        let state = PrivateRuleConfig {
            rule_header: rule_header_key,
            authority: authority_key,
            crank_authority,
            expected_commitment: args.expected_commitment,
            shielded_bps: args.shielded_bps,
            is_configured: false,
            bump: private_rule_bump,
            _reserved: [0u8; 32],
            shares: Vec::new(),
        };
        {
            let mut data = ctx.accounts.private_rule.try_borrow_mut_data()?;
            let mut writer: &mut [u8] = &mut data[..];
            state.try_serialize(&mut writer)?;
        }

        ctx.accounts.delegate_private_rule(
            &ctx.accounts.payer,
            &[PRIVATE_RULE_SEED, rule_header_key.as_ref()],
            DelegateConfig {
                validator: Some(tee_validator),
                ..Default::default()
            },
        )?;
    }

    let event_seq = ctx.accounts.global_config.next_seq()?;
    emit_cpi!(RuleHeaderCreated {
        event_seq,
        rule_header: rule_header_key,
        authority: authority_key,
        version: args.version,
        offramp_bps: args.offramp_bps,
        shielded_bps: args.shielded_bps,
        expected_commitment: args.expected_commitment,
    });

    Ok(())
}

pub fn handle_user_configure_private_rule(
    ctx: Context<UserConfigurePrivateRule>,
    salt: [u8; 32],
    shares: Vec<PrivateShare>,
) -> Result<()> {
    let private_rule = &mut ctx.accounts.private_rule;
    require!(
        !private_rule.is_configured,
        Pesa402Error::PrivateRuleAlreadyConfigured
    );
    require!(
        !shares.is_empty() && shares.len() <= MAX_PRIVATE_SHARES,
        Pesa402Error::InvalidShareCount
    );

    let mut seen_wallets = BTreeSet::new();
    let mut sum_bps: u32 = 0;
    let mut residual_count: u8 = 0;
    for s in &shares {
        require!(s.bps >= 1, Pesa402Error::InvalidShareBps);
        require!(
            seen_wallets.insert(s.wallet),
            Pesa402Error::DuplicateShareWallet
        );
        sum_bps = sum_bps
            .checked_add(s.bps as u32)
            .ok_or(Pesa402Error::MathOverflow)?;
        if s.is_shielded_residual {
            residual_count = residual_count.saturating_add(1);
        }
    }
    require!(
        sum_bps == private_rule.shielded_bps as u32,
        Pesa402Error::InvalidBpsTotal
    );
    require!(residual_count == 1, Pesa402Error::InvalidResidualCount);

    let commitment = compute_rule_commitment(&salt, &shares);
    require!(
        commitment == private_rule.expected_commitment,
        Pesa402Error::CommitmentMismatch
    );

    private_rule.shares = shares.clone();
    private_rule.is_configured = true;

    let rule_header_key = private_rule.rule_header;
    let authority_key = private_rule.authority;
    let crank_key = private_rule.crank_authority;
    let bump = private_rule.bump;
    let private_rule_key = private_rule.key();

    // Create private PER EphemeralPermission idempotently on ER.
    if ctx.accounts.permission.owner != &PERMISSION_PROGRAM_ID
        || ctx.accounts.permission.data_is_empty()
    {
        let member_flags = AUTHORITY_FLAG
            | TX_LOGS_FLAG
            | TX_BALANCES_FLAG
            | TX_MESSAGE_FLAG
            | ACCOUNT_SIGNATURES_FLAG;
        let members = if crank_key != authority_key {
            vec![
                Member {
                    flags: member_flags,
                    pubkey: authority_key,
                },
                Member {
                    flags: member_flags,
                    pubkey: crank_key,
                },
            ]
        } else {
            vec![Member {
                flags: member_flags,
                pubkey: authority_key,
            }]
        };
        let signer_seeds: &[&[u8]] = &[PRIVATE_RULE_SEED, rule_header_key.as_ref(), &[bump]];
        CreateEphemeralPermissionCpi {
            payer: ctx.accounts.private_rule.to_account_info(),
            permissioned_account: ctx.accounts.private_rule.to_account_info(),
            permission: ctx.accounts.permission.to_account_info(),
            vault: ctx.accounts.ephemeral_vault.to_account_info(),
            magic_program: ctx.accounts.magic_program.to_account_info(),
            permission_program: ctx.accounts.permission_program.to_account_info(),
            args: EphemeralMembersArgs {
                is_private: true,
                members,
            },
        }
        .invoke_signed(&[signer_seeds])?;
    }

    emit_cpi!(PrivateRuleConfigured {
        rule_header: rule_header_key,
        private_rule: private_rule_key,
        authority: authority_key,
        share_count: shares.len() as u8,
    });

    Ok(())
}

pub fn handle_user_prepare_close_private_rule(
    ctx: Context<UserPrepareClosePrivateRule>,
) -> Result<()> {
    let private_rule = &mut ctx.accounts.private_rule;
    let rule_header_key = private_rule.rule_header;
    let bump = private_rule.bump;

    // Scrub private share wallets before committing/undelegating back to L1!
    private_rule.shares.clear();
    private_rule.is_configured = false;
    ctx.accounts.private_rule.exit(&crate::ID)?;

    if ctx.accounts.permission.owner == &PERMISSION_PROGRAM_ID
        && !ctx.accounts.permission.data_is_empty()
    {
        let signer_seeds: &[&[u8]] = &[PRIVATE_RULE_SEED, rule_header_key.as_ref(), &[bump]];
        CloseEphemeralPermissionCpi {
            payer: ctx.accounts.private_rule.to_account_info(),
            authority: ctx.accounts.private_rule.to_account_info(),
            permissioned_account: ctx.accounts.private_rule.to_account_info(),
            permission: ctx.accounts.permission.to_account_info(),
            vault: ctx.accounts.ephemeral_vault.to_account_info(),
            magic_program: ctx.accounts.magic_program.to_account_info(),
            permission_program: ctx.accounts.permission_program.to_account_info(),
            authority_is_signer: false,
        }
        .invoke_signed(&[signer_seeds])?;
    }

    MagicIntentBundleBuilder::new(
        ctx.accounts.authority.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(&[ctx.accounts.private_rule.to_account_info()])
    .build_and_invoke()?;

    Ok(())
}

pub fn handle_user_close_rule(ctx: Context<UserCloseRule>) -> Result<()> {
    let rule_header = &ctx.accounts.rule_header;
    require!(
        rule_header.open_invoice_count == 0,
        Pesa402Error::RuleHasOpenInvoices
    );
    if rule_header.shielded_bps > 0 {
        let priv_info = &ctx.accounts.private_rule.to_account_info();
        require!(
            priv_info.owner == &crate::ID,
            Pesa402Error::InvalidAccountOwner
        );
        close_pda_to(priv_info, &ctx.accounts.rent_sponsor.to_account_info())?;
    }
    Ok(())
}
