use anchor_lang::prelude::*;

#[error_code]
pub enum Pesa402Error {
    #[msg("Unauthorized caller for this operation")]
    Unauthorized,
    #[msg("Program operations are currently paused")]
    ProgramPaused,
    #[msg("Program is in withdraw-only mode")]
    WithdrawOnlyMode,
    #[msg("Invalid basis points total; shares must sum to 10000")]
    InvalidBpsTotal,
    #[msg("Invalid private share count (expected 1..=5)")]
    InvalidShareCount,
    #[msg("Share basis points must be at least 1")]
    InvalidShareBps,
    #[msg("Exactly one residual share is required")]
    InvalidResidualCount,
    #[msg("Duplicate destination wallet in rule shares")]
    DuplicateShareWallet,
    #[msg("Platform fee basis points exceeds maximum (250)")]
    InvalidPlatformFee,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Invoice has already been distributed")]
    AlreadyDistributed,
    #[msg("Invalid invoice state for this transition")]
    InvalidInvoiceState,
    #[msg("Invoice has expired")]
    InvoiceExpired,
    #[msg("Invoice has not expired yet")]
    InvoiceNotExpired,
    #[msg("Invoice vault is underfunded")]
    VaultUnderfunded,
    #[msg("Invoice vault must be empty before closing or cancelling")]
    VaultNotEmpty,
    #[msg("Invoice fields do not match existing idempotent account")]
    InvoiceIdempotencyMismatch,
    #[msg("Rule still has open invoices")]
    RuleHasOpenInvoices,
    #[msg("Rule has no shielded shares")]
    RuleHasNoShieldedShares,
    #[msg("Private rule commitment mismatch")]
    CommitmentMismatch,
    #[msg("Private rule shares are not configured yet")]
    PrivateRuleNotConfigured,
    #[msg("Private rule is already configured")]
    PrivateRuleAlreadyConfigured,
    #[msg("Shielded ticket has already been completed")]
    TicketAlreadyCompleted,
    #[msg("Shielded ticket is not completed yet")]
    TicketNotCompleted,
    #[msg("Shielded ticket destination accounts count mismatch")]
    RemainingAccountsMismatch,
    #[msg("Destination ATA does not match canonical ATA for rule share wallet")]
    InvalidDestinationAta,
    #[msg("Off-ramp SLA window has not expired yet")]
    OffRampSlaNotExpired,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Split invariant violation")]
    MathInvariantViolation,
    #[msg("Invalid account owner or PDA")]
    InvalidAccountOwner,
    #[msg("Invalid SLA duration")]
    InvalidSlaSeconds,
}
