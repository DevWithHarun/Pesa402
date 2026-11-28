use anchor_lang::prelude::*;
use anchor_lang::AccountSerialize;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::Pesa402Error;
use crate::events::{InvoiceCreated, PaymentRecorded};
use crate::instructions::helpers::create_pda_allow_prefund;
use crate::state::{
    GlobalConfig, Invoice, InvoiceState, OperatingMode, RuleHeader, GLOBAL_CONFIG_SEED,
    INVOICE_SEED, RULE_SEED,
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct EnsureInvoiceArgs {
    pub invoice_uuid: [u8; 16],
    pub amount_base: u64,
    pub expires_at: i64,
    pub memo_hash: [u8; 32],
}

#[event_cpi]
#[derive(Accounts)]
#[instruction(args: EnsureInvoiceArgs)]
pub struct CreatorEnsureInvoice<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        seeds = [GLOBAL_CONFIG_SEED],
        bump = global_config.bump
    )]
    pub global_config: Box<Account<'info, GlobalConfig>>,

    #[account(
        mut,
        seeds = [RULE_SEED, rule_header.authority.as_ref(), &rule_header.version.to_le_bytes()],
        bump = rule_header.bump
    )]
    pub rule_header: Box<Account<'info, RuleHeader>>,

    /// CHECK: Invoice PDA derived from `[INVOICE_SEED, rule_header, invoice_uuid]`, initialized idempotently.
    #[account(
        mut,
        seeds = [INVOICE_SEED, rule_header.key().as_ref(), &args.invoice_uuid],
        bump
    )]
    pub invoice: UncheckedAccount<'info>,

    #[account(address = global_config.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,

    #[account(
        init_if_needed,
        payer = payer,
        associated_token::mint = usdc_mint,
        associated_token::authority = invoice
    )]
    pub invoice_vault: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[event_cpi]
#[derive(Accounts)]
pub struct PayerPayInvoice<'info> {
    pub payer_authority: Signer<'info>,

    #[account(
        mut,
        seeds = [GLOBAL_CONFIG_SEED],
        bump = global_config.bump
    )]
    pub global_config: Box<Account<'info, GlobalConfig>>,

    #[account(
        mut,
        seeds = [INVOICE_SEED, invoice.rule_header.as_ref(), &invoice.invoice_uuid],
        bump = invoice.bump
    )]
    pub invoice: Box<Account<'info, Invoice>>,

    #[account(address = global_config.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,

    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = payer_authority
    )]
    pub payer_ata: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        address = invoice.vault_ata
    )]
    pub invoice_vault: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct OwnerCancelInvoice<'info> {
    pub caller: Signer<'info>,

    #[account(
        seeds = [GLOBAL_CONFIG_SEED],
        bump = global_config.bump
    )]
    pub global_config: Box<Account<'info, GlobalConfig>>,

    #[account(
        mut,
        seeds = [INVOICE_SEED, invoice.rule_header.as_ref(), &invoice.invoice_uuid],
        bump = invoice.bump
    )]
    pub invoice: Box<Account<'info, Invoice>>,

    #[account(address = invoice.vault_ata)]
    pub invoice_vault: Box<Account<'info, TokenAccount>>,
}

pub fn handle_creator_ensure_invoice(
    ctx: Context<CreatorEnsureInvoice>,
    args: EnsureInvoiceArgs,
) -> Result<()> {
    let cfg = &mut ctx.accounts.global_config;
    require!(cfg.mode == OperatingMode::Active, Pesa402Error::ProgramPaused);
    require!(args.amount_base > 0, Pesa402Error::ZeroAmount);

    let caller = ctx.accounts.payer.key();
    require!(
        caller == cfg.invoice_creator || caller == ctx.accounts.rule_header.authority,
        Pesa402Error::Unauthorized
    );

    let invoice_info = &ctx.accounts.invoice.to_account_info();
    if invoice_info.owner == &crate::ID && invoice_info.data_len() >= 8 + Invoice::INIT_SPACE {
        let existing = Invoice::try_deserialize(&mut &invoice_info.try_borrow_data()?[..])?;
        require!(
            existing.rule_header == ctx.accounts.rule_header.key()
                && existing.invoice_uuid == args.invoice_uuid
                && existing.amount_base == args.amount_base,
            Pesa402Error::InvoiceIdempotencyMismatch
        );
        return Ok(());
    }

    let now = Clock::get()?.unix_timestamp;
    require!(args.expires_at > now, Pesa402Error::InvoiceExpired);

    let rule_header_key = ctx.accounts.rule_header.key();
    let bump = ctx.bumps.invoice;
    let seeds: &[&[u8]] = &[
        INVOICE_SEED,
        rule_header_key.as_ref(),
        &args.invoice_uuid,
        &[bump],
    ];
    create_pda_allow_prefund(
        &ctx.accounts.payer.to_account_info(),
        invoice_info,
        &ctx.accounts.system_program.to_account_info(),
        8 + Invoice::INIT_SPACE,
        0,
        seeds,
    )?;

    let invoice_state = Invoice {
        rule_header: rule_header_key,
        authority: ctx.accounts.rule_header.authority,
        rent_sponsor: caller,
        mint: ctx.accounts.usdc_mint.key(),
        vault_ata: ctx.accounts.invoice_vault.key(),
        payer: Pubkey::default(),
        memo_hash: args.memo_hash,
        invoice_uuid: args.invoice_uuid,
        amount_base: args.amount_base,
        expires_at: args.expires_at,
        gross_distributed: 0,
        fee_distributed: 0,
        offramp_distributed: 0,
        shielded_distributed: 0,
        state: InvoiceState::Open,
        bump,
        _reserved: [0u8; 32],
    };
    {
        let mut data = invoice_info.try_borrow_mut_data()?;
        let mut writer: &mut [u8] = &mut data[..];
        invoice_state.try_serialize(&mut writer)?;
    }

    let rh = &mut ctx.accounts.rule_header;
    rh.open_invoice_count = rh
        .open_invoice_count
        .checked_add(1)
        .ok_or(Pesa402Error::MathOverflow)?;

    let event_seq = cfg.next_seq()?;
    emit_cpi!(InvoiceCreated {
        event_seq,
        invoice: invoice_info.key(),
        rule_header: rule_header_key,
        invoice_uuid: args.invoice_uuid,
        amount_base: args.amount_base,
        expires_at: args.expires_at,
    });

    Ok(())
}

pub fn handle_payer_pay_invoice(ctx: Context<PayerPayInvoice>, amount: u64) -> Result<()> {
    let cfg = &mut ctx.accounts.global_config;
    require!(cfg.mode == OperatingMode::Active, Pesa402Error::ProgramPaused);

    let inv = &mut ctx.accounts.invoice;
    require!(inv.state == InvoiceState::Open, Pesa402Error::InvalidInvoiceState);
    let now = Clock::get()?.unix_timestamp;
    require!(now <= inv.expires_at, Pesa402Error::InvoiceExpired);
    require!(amount >= inv.amount_base, Pesa402Error::VaultUnderfunded);

    let cpi_accounts = TransferChecked {
        from: ctx.accounts.payer_ata.to_account_info(),
        mint: ctx.accounts.usdc_mint.to_account_info(),
        to: ctx.accounts.invoice_vault.to_account_info(),
        authority: ctx.accounts.payer_authority.to_account_info(),
    };
    token::transfer_checked(
        CpiContext::new(Token::id(), cpi_accounts),
        amount,
        ctx.accounts.usdc_mint.decimals,
    )?;

    inv.payer = ctx.accounts.payer_authority.key();

    let event_seq = cfg.next_seq()?;
    emit_cpi!(PaymentRecorded {
        event_seq,
        invoice: inv.key(),
        payer: inv.payer,
        amount_base: amount,
    });

    Ok(())
}

pub fn handle_owner_cancel_invoice(ctx: Context<OwnerCancelInvoice>) -> Result<()> {
    let caller = ctx.accounts.caller.key();
    let inv = &mut ctx.accounts.invoice;
    require!(
        caller == inv.authority || caller == ctx.accounts.global_config.invoice_creator,
        Pesa402Error::Unauthorized
    );
    require!(inv.state == InvoiceState::Open, Pesa402Error::InvalidInvoiceState);
    require!(
        ctx.accounts.invoice_vault.amount == 0,
        Pesa402Error::VaultNotEmpty
    );
    inv.state = InvoiceState::Cancelled;
    Ok(())
}
