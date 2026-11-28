use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::Pesa402Error;
use crate::events::{OffRampRefunded, OffRampSettled};
use crate::state::{GlobalConfig, OffRampClaim, GLOBAL_CONFIG_SEED, OFFRAMP_CLAIM_SEED};

#[event_cpi]
#[derive(Accounts)]
pub struct OperatorSettleOffRampClaim<'info> {
    pub offramp_operator: Signer<'info>,

    #[account(
        mut,
        seeds = [GLOBAL_CONFIG_SEED],
        bump = global_config.bump,
        has_one = offramp_operator @ Pesa402Error::Unauthorized
    )]
    pub global_config: Box<Account<'info, GlobalConfig>>,

    /// CHECK: Rent sponsor receiving closed claim lamports.
    #[account(mut, address = offramp_claim.rent_sponsor)]
    pub rent_sponsor: UncheckedAccount<'info>,

    #[account(
        mut,
        close = rent_sponsor,
        seeds = [OFFRAMP_CLAIM_SEED, offramp_claim.invoice.as_ref()],
        bump = offramp_claim.bump
    )]
    pub offramp_claim: Box<Account<'info, OffRampClaim>>,

    #[account(address = global_config.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,

    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = global_config
    )]
    pub offramp_config_vault: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        address = global_config.protocol_treasury_ata
    )]
    pub protocol_treasury_ata: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
}

#[event_cpi]
#[derive(Accounts)]
pub struct RefundOffRampClaim<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(
        mut,
        seeds = [GLOBAL_CONFIG_SEED],
        bump = global_config.bump
    )]
    pub global_config: Box<Account<'info, GlobalConfig>>,

    /// CHECK: Rent sponsor receiving closed claim lamports.
    #[account(mut, address = offramp_claim.rent_sponsor)]
    pub rent_sponsor: UncheckedAccount<'info>,

    #[account(
        mut,
        close = rent_sponsor,
        seeds = [OFFRAMP_CLAIM_SEED, offramp_claim.invoice.as_ref()],
        bump = offramp_claim.bump
    )]
    pub offramp_claim: Box<Account<'info, OffRampClaim>>,

    /// CHECK: Recipient wallet authority that receives the refunded USDC.
    #[account(address = offramp_claim.recipient_authority)]
    pub recipient_authority: UncheckedAccount<'info>,

    #[account(address = global_config.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,

    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = global_config
    )]
    pub offramp_config_vault: Box<Account<'info, TokenAccount>>,

    #[account(
        init_if_needed,
        payer = caller,
        associated_token::mint = usdc_mint,
        associated_token::authority = recipient_authority
    )]
    pub recipient_ata: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn handle_operator_settle_offramp_claim(
    ctx: Context<OperatorSettleOffRampClaim>,
) -> Result<()> {
    let cfg = &mut ctx.accounts.global_config;
    let claim = &ctx.accounts.offramp_claim;
    let bump = cfg.bump;
    let signer_seeds: &[&[u8]] = &[GLOBAL_CONFIG_SEED, &[bump]];

    token::transfer_checked(
        CpiContext::new_with_signer(
            Token::id(),
            TransferChecked {
                from: ctx.accounts.offramp_config_vault.to_account_info(),
                mint: ctx.accounts.usdc_mint.to_account_info(),
                to: ctx.accounts.protocol_treasury_ata.to_account_info(),
                authority: cfg.to_account_info(),
            },
            &[signer_seeds],
        ),
        claim.amount_base,
        ctx.accounts.usdc_mint.decimals,
    )?;

    let invoice = claim.invoice;
    let claim_key = claim.key();
    let amount_base = claim.amount_base;
    let event_seq = cfg.next_seq()?;
    emit_cpi!(OffRampSettled {
        event_seq,
        invoice,
        offramp_claim: claim_key,
        amount_base,
    });

    Ok(())
}

pub fn handle_refund_offramp_claim(ctx: Context<RefundOffRampClaim>) -> Result<()> {
    let cfg = &mut ctx.accounts.global_config;
    let claim = &ctx.accounts.offramp_claim;
    let caller = ctx.accounts.caller.key();
    let now = Clock::get()?.unix_timestamp;

    if caller != cfg.offramp_operator {
        require!(
            caller == claim.recipient_authority,
            Pesa402Error::Unauthorized
        );
        require!(
            now >= claim.sla_expires_at,
            Pesa402Error::OffRampSlaNotExpired
        );
    }

    let bump = cfg.bump;
    let signer_seeds: &[&[u8]] = &[GLOBAL_CONFIG_SEED, &[bump]];
    token::transfer_checked(
        CpiContext::new_with_signer(
            Token::id(),
            TransferChecked {
                from: ctx.accounts.offramp_config_vault.to_account_info(),
                mint: ctx.accounts.usdc_mint.to_account_info(),
                to: ctx.accounts.recipient_ata.to_account_info(),
                authority: cfg.to_account_info(),
            },
            &[signer_seeds],
        ),
        claim.amount_base,
        ctx.accounts.usdc_mint.decimals,
    )?;

    let invoice = claim.invoice;
    let claim_key = claim.key();
    let recipient = claim.recipient_authority;
    let amount_base = claim.amount_base;
    let event_seq = cfg.next_seq()?;
    emit_cpi!(OffRampRefunded {
        event_seq,
        invoice,
        offramp_claim: claim_key,
        recipient,
        amount_base,
    });

    Ok(())
}
