use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, CloseAccount, Mint, Token, TokenAccount, TransferChecked};
use ephemeral_rollups_sdk::consts::ESPL_TOKEN_PROGRAM_ID;
use ephemeral_spl_api::instruction::ESplInstruction;
use ephemeral_spl_api::state::ephemeral_ata::EphemeralAta;
use solana_address::Address;

use crate::errors::Pesa402Error;
use crate::events::InvoiceClosed;
use crate::instructions::helpers::close_pda_to;
use crate::state::{
    GlobalConfig, Invoice, InvoiceState, RuleHeader, ShieldTicketStatus, ShieldedSplitTicket,
    GLOBAL_CONFIG_SEED, INVOICE_SEED, OFFRAMP_CLAIM_SEED, RULE_SEED, SHIELD_TICKET_SEED,
};

#[derive(Accounts)]
pub struct RefundStrayVaultFunds<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        seeds = [GLOBAL_CONFIG_SEED],
        bump = global_config.bump
    )]
    pub global_config: Box<Account<'info, GlobalConfig>>,

    #[account(
        seeds = [INVOICE_SEED, invoice.rule_header.as_ref(), &invoice.invoice_uuid],
        bump = invoice.bump
    )]
    pub invoice: Box<Account<'info, Invoice>>,

    #[account(address = invoice.mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,

    #[account(
        mut,
        address = invoice.vault_ata
    )]
    pub invoice_vault: Box<Account<'info, TokenAccount>>,

    /// CHECK: Target refund authority: recorded `invoice.payer` if non-default, otherwise `invoice.authority`.
    #[account(
        address = if invoice.payer != Pubkey::default() { invoice.payer } else { invoice.authority }
    )]
    pub refund_authority: UncheckedAccount<'info>,

    #[account(
        init_if_needed,
        payer = payer,
        associated_token::mint = usdc_mint,
        associated_token::authority = refund_authority
    )]
    pub refund_ata: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CloseShieldTicket<'info> {
    /// CHECK: Receives reclaimed rent from ShieldedSplitTicket and EphemeralAta.
    #[account(mut, address = shield_ticket.rent_sponsor)]
    pub rent_sponsor: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [INVOICE_SEED, invoice.rule_header.as_ref(), &invoice.invoice_uuid],
        bump = invoice.bump
    )]
    pub invoice: Box<Account<'info, Invoice>>,

    #[account(
        mut,
        close = rent_sponsor,
        seeds = [SHIELD_TICKET_SEED, invoice.key().as_ref()],
        bump = shield_ticket.bump,
        has_one = invoice @ Pesa402Error::InvalidAccountOwner
    )]
    pub shield_ticket: Box<Account<'info, ShieldedSplitTicket>>,

    /// CHECK: Undelegated EphemeralAta PDA derived from `[shield_ticket, usdc_mint]`.
    #[account(mut)]
    pub ticket_eata: UncheckedAccount<'info>,

    /// CHECK: MagicBlock Ephemeral SPL Token program (`ESPL_TOKEN_PROGRAM_ID`).
    #[account(address = ESPL_TOKEN_PROGRAM_ID)]
    pub espl_program: UncheckedAccount<'info>,
}

#[event_cpi]
#[derive(Accounts)]
pub struct CloseInvoice<'info> {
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

    /// CHECK: Receives reclaimed rent from Invoice and invoice_vault.
    #[account(mut, address = invoice.rent_sponsor)]
    pub rent_sponsor: UncheckedAccount<'info>,

    #[account(
        mut,
        close = rent_sponsor,
        seeds = [INVOICE_SEED, rule_header.key().as_ref(), &invoice.invoice_uuid],
        bump = invoice.bump,
        has_one = rule_header @ Pesa402Error::InvalidAccountOwner
    )]
    pub invoice: Box<Account<'info, Invoice>>,

    #[account(
        mut,
        address = invoice.vault_ata
    )]
    pub invoice_vault: Box<Account<'info, TokenAccount>>,

    /// CHECK: OffRampClaim PDA; must be empty/uninitialized (settled or refunded).
    #[account(
        seeds = [OFFRAMP_CLAIM_SEED, invoice.key().as_ref()],
        bump
    )]
    pub offramp_claim: UncheckedAccount<'info>,

    /// CHECK: ShieldedSplitTicket PDA; must be empty/uninitialized (closed via close_shield_ticket).
    #[account(
        seeds = [SHIELD_TICKET_SEED, invoice.key().as_ref()],
        bump
    )]
    pub shield_ticket: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
}

pub fn handle_refund_stray_vault_funds(ctx: Context<RefundStrayVaultFunds>) -> Result<()> {
    let inv = &ctx.accounts.invoice;
    let vault = &ctx.accounts.invoice_vault;
    require!(vault.amount > 0, Pesa402Error::ZeroAmount);

    let now = Clock::get()?.unix_timestamp;
    let refundable_open = inv.state == InvoiceState::Open
        && now > inv.expires_at
        && vault.amount < inv.amount_base;
    let refundable_terminal = matches!(
        inv.state,
        InvoiceState::Cancelled | InvoiceState::DistributedL1 | InvoiceState::Completed
    );
    require!(
        refundable_open || refundable_terminal,
        Pesa402Error::InvalidInvoiceState
    );

    let signer_seeds: &[&[u8]] = &[
        INVOICE_SEED,
        inv.rule_header.as_ref(),
        &inv.invoice_uuid,
        &[inv.bump],
    ];
    token::transfer_checked(
        CpiContext::new_with_signer(
            Token::id(),
            TransferChecked {
                from: ctx.accounts.invoice_vault.to_account_info(),
                mint: ctx.accounts.usdc_mint.to_account_info(),
                to: ctx.accounts.refund_ata.to_account_info(),
                authority: ctx.accounts.invoice.to_account_info(),
            },
            &[signer_seeds],
        ),
        vault.amount,
        ctx.accounts.usdc_mint.decimals,
    )?;

    Ok(())
}

pub fn handle_close_shield_ticket(ctx: Context<CloseShieldTicket>) -> Result<()> {
    let ticket = &ctx.accounts.shield_ticket;
    require!(
        ticket.status == ShieldTicketStatus::Completed,
        Pesa402Error::TicketNotCompleted
    );

    let ticket_key = ticket.key();
    let mint_bytes: [u8; 32] = ticket.mint.to_bytes();
    let ticket_addr = Address::new_from_array(ticket_key.to_bytes());
    let mint_addr = Address::new_from_array(mint_bytes);
    let (expected_eata, _) = EphemeralAta::find_pda(&ticket_addr, &mint_addr);
    require_keys_eq!(
        ctx.accounts.ticket_eata.key(),
        Pubkey::new_from_array(expected_eata.to_bytes()),
        Pesa402Error::InvalidAccountOwner
    );

    // Close EphemeralAta (ix 10) if it is still initialized and owned by eSPL program.
    if ctx.accounts.ticket_eata.owner == &ctx.accounts.espl_program.key()
        && !ctx.accounts.ticket_eata.data_is_empty()
    {
        let ix = Instruction {
            program_id: ctx.accounts.espl_program.key(),
            accounts: vec![
                AccountMeta::new_readonly(ticket_key, true),
                AccountMeta::new(ctx.accounts.ticket_eata.key(), false),
                AccountMeta::new(ctx.accounts.rent_sponsor.key(), false),
            ],
            data: ESplInstruction::CloseEphemeralAta.to_vec(),
        };
        let signer_seeds: &[&[u8]] = &[
            SHIELD_TICKET_SEED,
            ticket.invoice.as_ref(),
            &[ticket.bump],
        ];
        invoke_signed(
            &ix,
            &[
                ctx.accounts.shield_ticket.to_account_info(),
                ctx.accounts.ticket_eata.to_account_info(),
                ctx.accounts.rent_sponsor.to_account_info(),
            ],
            &[signer_seeds],
        )?;
    }

    ctx.accounts.invoice.state = InvoiceState::Completed;
    Ok(())
}

pub fn handle_close_invoice(ctx: Context<CloseInvoice>) -> Result<()> {
    let inv = &ctx.accounts.invoice;
    let now = Clock::get()?.unix_timestamp;
    let is_expired_open = inv.state == InvoiceState::Open && now > inv.expires_at;
    let is_terminal = matches!(inv.state, InvoiceState::Completed | InvoiceState::Cancelled);
    require!(
        is_terminal || is_expired_open,
        Pesa402Error::InvalidInvoiceState
    );
    require!(
        ctx.accounts.invoice_vault.amount == 0,
        Pesa402Error::VaultNotEmpty
    );
    require!(
        ctx.accounts.offramp_claim.data_is_empty(),
        Pesa402Error::InvalidInvoiceState
    );
    require!(
        ctx.accounts.shield_ticket.data_is_empty(),
        Pesa402Error::InvalidInvoiceState
    );

    let signer_seeds: &[&[u8]] = &[
        INVOICE_SEED,
        inv.rule_header.as_ref(),
        &inv.invoice_uuid,
        &[inv.bump],
    ];
    token::close_account(CpiContext::new_with_signer(
        Token::id(),
        CloseAccount {
            account: ctx.accounts.invoice_vault.to_account_info(),
            destination: ctx.accounts.rent_sponsor.to_account_info(),
            authority: ctx.accounts.invoice.to_account_info(),
        },
        &[signer_seeds],
    ))?;

    let rh = &mut ctx.accounts.rule_header;
    rh.open_invoice_count = rh.open_invoice_count.saturating_sub(1);

    let event_seq = ctx.accounts.global_config.next_seq()?;
    let inv_key = inv.key();
    let sponsor_key = ctx.accounts.rent_sponsor.key();
    // Unused helper reference silenced if needed; close attribute handles invoice PDA.
    let _ = close_pda_to;
    emit_cpi!(InvoiceClosed {
        event_seq,
        invoice: inv_key,
        rent_sponsor: sponsor_key,
    });

    Ok(())
}
