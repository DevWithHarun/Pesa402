use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};
use ephemeral_rollups_sdk::anchor::commit;
use ephemeral_rollups_sdk::consts::ESPL_TOKEN_PROGRAM_ID;
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};
use ephemeral_spl_api::instruction::ESplInstruction;
use ephemeral_spl_api::state::ephemeral_ata::EphemeralAta;
use solana_address::Address;

use crate::errors::Pesa402Error;
use crate::events::ShieldedSplitCompleted;
use crate::instructions::helpers::canonical_ata;
use crate::math::split_tier2;
use crate::state::{
    PrivateRuleConfig, ShieldTicketStatus, ShieldedSplitTicket, PRIVATE_RULE_SEED,
    SHIELD_TICKET_SEED,
};

#[event_cpi]
#[commit]
#[derive(Accounts)]
pub struct PerDistributeShielded<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        seeds = [PRIVATE_RULE_SEED, private_rule.rule_header.as_ref()],
        bump = private_rule.bump
    )]
    pub private_rule: Box<Account<'info, PrivateRuleConfig>>,

    #[account(
        mut,
        seeds = [SHIELD_TICKET_SEED, shield_ticket.invoice.as_ref()],
        bump = shield_ticket.bump,
        has_one = private_rule @ Pesa402Error::InvalidAccountOwner
    )]
    pub shield_ticket: Box<Account<'info, ShieldedSplitTicket>>,

    #[account(address = shield_ticket.mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,

    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = shield_ticket
    )]
    pub ticket_ata: Box<Account<'info, TokenAccount>>,

    /// CHECK: Delegated eSPL EphemeralAta PDA for `[shield_ticket, usdc_mint]`.
    #[account(mut)]
    pub ticket_eata: UncheckedAccount<'info>,

    /// CHECK: Optional executing TEE validator magic fee vault (pass None for published 5-account eSPL, Some for 6-account fee-vault eSPL).
    #[account(mut)]
    pub magic_fee_vault: Option<UncheckedAccount<'info>>,

    /// CHECK: MagicBlock Ephemeral SPL Token program (`ESPL_TOKEN_PROGRAM_ID`).
    #[account(address = ESPL_TOKEN_PROGRAM_ID)]
    pub espl_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_per_distribute_shielded<'info>(
    ctx: Context<'info, PerDistributeShielded<'info>>,
) -> Result<()> {
    let caller = ctx.accounts.payer.key();
    let ticket = &mut ctx.accounts.shield_ticket;
    require!(
        caller == ticket.crank_authority || caller == ticket.authority,
        Pesa402Error::Unauthorized
    );
    require!(
        ticket.status == ShieldTicketStatus::PendingPer,
        Pesa402Error::TicketAlreadyCompleted
    );

    let private_rule = &ctx.accounts.private_rule;
    require!(
        private_rule.is_configured,
        Pesa402Error::PrivateRuleNotConfigured
    );

    let shares = &private_rule.shares;
    require!(
        ctx.remaining_accounts.len() == shares.len(),
        Pesa402Error::RemainingAccountsMismatch
    );

    let mint_key = ctx.accounts.usdc_mint.key();
    let decimals = ctx.accounts.usdc_mint.decimals;
    let amounts = split_tier2(ticket.net_amount, ticket.shielded_amount, shares)?;

    let ticket_key = ticket.key();
    let inv_key = ticket.invoice;
    let ticket_bump = ticket.bump;
    let ticket_seeds: &[&[u8]] = &[SHIELD_TICKET_SEED, inv_key.as_ref(), &[ticket_bump]];

    for (idx, share) in shares.iter().enumerate() {
        let dest_info = &ctx.remaining_accounts[idx];
        let expected_ata = canonical_ata(&share.wallet, &mint_key);
        require_keys_eq!(
            dest_info.key(),
            expected_ata,
            Pesa402Error::InvalidDestinationAta
        );
        let amt = amounts[idx];
        if amt == 0 {
            continue;
        }
        token::transfer_checked(
            CpiContext::new_with_signer(
                Token::id(),
                TransferChecked {
                    from: ctx.accounts.ticket_ata.to_account_info(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: dest_info.clone(),
                    authority: ticket.to_account_info(),
                },
                &[ticket_seeds],
            ),
            amt,
            decimals,
        )?;
    }

    ctx.accounts.ticket_ata.reload()?;
    require!(
        ctx.accounts.ticket_ata.amount == 0,
        Pesa402Error::MathInvariantViolation
    );

    let ticket_addr = Address::new_from_array(ticket_key.to_bytes());
    let mint_addr = Address::new_from_array(mint_key.to_bytes());
    let (expected_eata, _) = EphemeralAta::find_pda(&ticket_addr, &mint_addr);
    require_keys_eq!(
        ctx.accounts.ticket_eata.key(),
        Pubkey::new_from_array(expected_eata.to_bytes()),
        Pesa402Error::InvalidAccountOwner
    );

    let shielded_amount = ticket.shielded_amount;
    ticket.status = ShieldTicketStatus::Completed;
    ticket.exit(&crate::ID)?;

    // eSPL ix 5: UndelegateEphemeralAta (5 required accounts + optional 6th magic_fee_vault when provided)
    let mut undelegate_accounts_meta = vec![
        AccountMeta::new(ticket_key, true),
        AccountMeta::new(ctx.accounts.ticket_ata.key(), false),
        AccountMeta::new_readonly(ctx.accounts.ticket_eata.key(), false),
        AccountMeta::new(ctx.accounts.magic_context.key(), false),
        AccountMeta::new_readonly(ctx.accounts.magic_program.key(), false),
    ];
    let mut undelegate_infos = vec![
        ctx.accounts.shield_ticket.to_account_info(),
        ctx.accounts.ticket_ata.to_account_info(),
        ctx.accounts.ticket_eata.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    ];
    if let Some(vault) = ctx.accounts.magic_fee_vault.as_ref() {
        undelegate_accounts_meta.push(AccountMeta::new(vault.key(), false));
        undelegate_infos.push(vault.to_account_info());
    }
    let undelegate_eata_ix = Instruction {
        program_id: ctx.accounts.espl_program.key(),
        accounts: undelegate_accounts_meta,
        data: ESplInstruction::UndelegateEphemeralAta.to_vec(),
    };
    invoke_signed(&undelegate_eata_ix, &undelegate_infos, &[ticket_seeds])?;

    MagicIntentBundleBuilder::new(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(&[ctx.accounts.shield_ticket.to_account_info()])
    .build_and_invoke()?;

    emit_cpi!(ShieldedSplitCompleted {
        invoice: inv_key,
        shield_ticket: ticket_key,
        shielded_amount,
        share_count: shares.len() as u8,
    });

    Ok(())
}
