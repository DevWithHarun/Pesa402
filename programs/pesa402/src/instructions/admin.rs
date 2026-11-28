use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::errors::Pesa402Error;
use crate::math::MAX_PLATFORM_FEE_BPS;
use crate::state::{GlobalConfig, OperatingMode, GLOBAL_CONFIG_SEED};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitGlobalArgs {
    pub invoice_creator: Pubkey,
    pub crank_authority: Pubkey,
    pub offramp_operator: Pubkey,
    pub rent_sponsor: Pubkey,
    pub protocol_treasury_ata: Pubkey,
    pub tee_validator: Pubkey,
    pub platform_fee_bps: u16,
    pub offramp_sla_seconds: i64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, Default)]
pub struct UpdateGlobalArgs {
    pub admin: Option<Pubkey>,
    pub invoice_creator: Option<Pubkey>,
    pub crank_authority: Option<Pubkey>,
    pub offramp_operator: Option<Pubkey>,
    pub rent_sponsor: Option<Pubkey>,
    pub protocol_treasury_ata: Option<Pubkey>,
    pub tee_validator: Option<Pubkey>,
    pub platform_fee_bps: Option<u16>,
    pub offramp_sla_seconds: Option<i64>,
    pub mode: Option<OperatingMode>,
}

#[derive(Accounts)]
pub struct AdminInitGlobal<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        init,
        payer = admin,
        space = 8 + GlobalConfig::INIT_SPACE,
        seeds = [GLOBAL_CONFIG_SEED],
        bump
    )]
    pub global_config: Account<'info, GlobalConfig>,

    pub usdc_mint: Account<'info, Mint>,

    #[account(
        init_if_needed,
        payer = admin,
        associated_token::mint = usdc_mint,
        associated_token::authority = global_config
    )]
    pub offramp_config_vault: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminUpdateGlobal<'info> {
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [GLOBAL_CONFIG_SEED],
        bump = global_config.bump,
        has_one = admin @ Pesa402Error::Unauthorized
    )]
    pub global_config: Account<'info, GlobalConfig>,
}

pub fn handle_admin_init_global(
    ctx: Context<AdminInitGlobal>,
    args: InitGlobalArgs,
) -> Result<()> {
    require!(
        args.platform_fee_bps <= MAX_PLATFORM_FEE_BPS,
        Pesa402Error::InvalidPlatformFee
    );
    require!(
        args.offramp_sla_seconds >= 60,
        Pesa402Error::InvalidSlaSeconds
    );

    let cfg = &mut ctx.accounts.global_config;
    cfg.admin = ctx.accounts.admin.key();
    cfg.invoice_creator = args.invoice_creator;
    cfg.crank_authority = args.crank_authority;
    cfg.offramp_operator = args.offramp_operator;
    cfg.rent_sponsor = args.rent_sponsor;
    cfg.protocol_treasury_ata = args.protocol_treasury_ata;
    cfg.usdc_mint = ctx.accounts.usdc_mint.key();
    cfg.tee_validator = args.tee_validator;
    cfg.offramp_sla_seconds = args.offramp_sla_seconds;
    cfg.event_seq = 0;
    cfg.platform_fee_bps = args.platform_fee_bps;
    cfg.mode = OperatingMode::Active;
    cfg.bump = ctx.bumps.global_config;
    cfg._reserved = [0u8; 64];

    Ok(())
}

pub fn handle_admin_update_global(
    ctx: Context<AdminUpdateGlobal>,
    args: UpdateGlobalArgs,
) -> Result<()> {
    let cfg = &mut ctx.accounts.global_config;
    if let Some(admin) = args.admin {
        cfg.admin = admin;
    }
    if let Some(invoice_creator) = args.invoice_creator {
        cfg.invoice_creator = invoice_creator;
    }
    if let Some(crank_authority) = args.crank_authority {
        cfg.crank_authority = crank_authority;
    }
    if let Some(offramp_operator) = args.offramp_operator {
        cfg.offramp_operator = offramp_operator;
    }
    if let Some(rent_sponsor) = args.rent_sponsor {
        cfg.rent_sponsor = rent_sponsor;
    }
    if let Some(protocol_treasury_ata) = args.protocol_treasury_ata {
        cfg.protocol_treasury_ata = protocol_treasury_ata;
    }
    if let Some(tee_validator) = args.tee_validator {
        cfg.tee_validator = tee_validator;
    }
    if let Some(fee_bps) = args.platform_fee_bps {
        require!(
            fee_bps <= MAX_PLATFORM_FEE_BPS,
            Pesa402Error::InvalidPlatformFee
        );
        cfg.platform_fee_bps = fee_bps;
    }
    if let Some(sla) = args.offramp_sla_seconds {
        require!(sla >= 60, Pesa402Error::InvalidSlaSeconds);
        cfg.offramp_sla_seconds = sla;
    }
    if let Some(mode) = args.mode {
        cfg.mode = mode;
    }
    Ok(())
}
