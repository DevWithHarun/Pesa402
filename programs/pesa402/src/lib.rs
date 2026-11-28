use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::ephemeral;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod math;
pub mod state;

use instructions::*;
use state::PrivateShare;

declare_id!("44ZBxX51WD2hqdXnWBHna7QGJLQYEpUyvrb9mVdrAo1a");

#[ephemeral]
#[program]
pub mod pesa402 {
    use super::*;

    pub fn admin_init_global(
        ctx: Context<AdminInitGlobal>,
        args: InitGlobalArgs,
    ) -> Result<()> {
        instructions::admin::handle_admin_init_global(ctx, args)
    }

    pub fn admin_update_global(
        ctx: Context<AdminUpdateGlobal>,
        args: UpdateGlobalArgs,
    ) -> Result<()> {
        instructions::admin::handle_admin_update_global(ctx, args)
    }

    pub fn user_init_rule_header_and_delegate(
        ctx: Context<UserInitRuleHeaderAndDelegate>,
        args: InitRuleArgs,
    ) -> Result<()> {
        instructions::rule::handle_user_init_rule_header_and_delegate(ctx, args)
    }

    pub fn user_configure_private_rule(
        ctx: Context<UserConfigurePrivateRule>,
        salt: [u8; 32],
        shares: Vec<PrivateShare>,
    ) -> Result<()> {
        instructions::rule::handle_user_configure_private_rule(ctx, salt, shares)
    }

    pub fn user_prepare_close_private_rule(
        ctx: Context<UserPrepareClosePrivateRule>,
    ) -> Result<()> {
        instructions::rule::handle_user_prepare_close_private_rule(ctx)
    }

    pub fn user_close_rule(ctx: Context<UserCloseRule>) -> Result<()> {
        instructions::rule::handle_user_close_rule(ctx)
    }

    pub fn creator_ensure_invoice(
        ctx: Context<CreatorEnsureInvoice>,
        args: EnsureInvoiceArgs,
    ) -> Result<()> {
        instructions::invoice::handle_creator_ensure_invoice(ctx, args)
    }

    pub fn payer_pay_invoice(ctx: Context<PayerPayInvoice>, amount: u64) -> Result<()> {
        instructions::invoice::handle_payer_pay_invoice(ctx, amount)
    }

    pub fn owner_cancel_invoice(ctx: Context<OwnerCancelInvoice>) -> Result<()> {
        instructions::invoice::handle_owner_cancel_invoice(ctx)
    }

    pub fn public_distribute_l1(ctx: Context<PublicDistributeL1>) -> Result<()> {
        instructions::distribute_l1::handle_public_distribute_l1(ctx)
    }

    pub fn per_distribute_shielded<'info>(
        ctx: Context<'info, PerDistributeShielded<'info>>,
    ) -> Result<()> {
        instructions::distribute_per::handle_per_distribute_shielded(ctx)
    }

    pub fn operator_settle_offramp_claim(
        ctx: Context<OperatorSettleOffRampClaim>,
    ) -> Result<()> {
        instructions::offramp::handle_operator_settle_offramp_claim(ctx)
    }

    pub fn refund_offramp_claim(ctx: Context<RefundOffRampClaim>) -> Result<()> {
        instructions::offramp::handle_refund_offramp_claim(ctx)
    }

    pub fn refund_stray_vault_funds(ctx: Context<RefundStrayVaultFunds>) -> Result<()> {
        instructions::cleanup::handle_refund_stray_vault_funds(ctx)
    }

    pub fn close_shield_ticket(ctx: Context<CloseShieldTicket>) -> Result<()> {
        instructions::cleanup::handle_close_shield_ticket(ctx)
    }

    pub fn close_invoice(ctx: Context<CloseInvoice>) -> Result<()> {
        instructions::cleanup::handle_close_invoice(ctx)
    }
}
