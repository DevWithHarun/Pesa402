use anchor_lang::prelude::*;

#[event]
pub struct RuleHeaderCreated {
    pub event_seq: u64,
    pub rule_header: Pubkey,
    pub authority: Pubkey,
    pub version: u32,
    pub offramp_bps: u16,
    pub shielded_bps: u16,
    pub expected_commitment: [u8; 32],
}

#[event]
pub struct PrivateRuleConfigured {
    pub rule_header: Pubkey,
    pub private_rule: Pubkey,
    pub authority: Pubkey,
    pub share_count: u8,
}

#[event]
pub struct InvoiceCreated {
    pub event_seq: u64,
    pub invoice: Pubkey,
    pub rule_header: Pubkey,
    pub invoice_uuid: [u8; 16],
    pub amount_base: u64,
    pub expires_at: i64,
}

#[event]
pub struct PaymentRecorded {
    pub event_seq: u64,
    pub invoice: Pubkey,
    pub payer: Pubkey,
    pub amount_base: u64,
}

#[event]
pub struct InvoiceDistributedL1 {
    pub event_seq: u64,
    pub invoice: Pubkey,
    pub gross_amount: u64,
    pub fee_amount: u64,
    pub offramp_amount: u64,
    pub shielded_amount: u64,
    pub offramp_claim: Pubkey,
    pub shield_ticket: Pubkey,
}

#[event]
pub struct ShieldedSplitCompleted {
    pub invoice: Pubkey,
    pub shield_ticket: Pubkey,
    pub shielded_amount: u64,
    pub share_count: u8,
}

#[event]
pub struct OffRampSettled {
    pub event_seq: u64,
    pub invoice: Pubkey,
    pub offramp_claim: Pubkey,
    pub amount_base: u64,
}

#[event]
pub struct OffRampRefunded {
    pub event_seq: u64,
    pub invoice: Pubkey,
    pub offramp_claim: Pubkey,
    pub recipient: Pubkey,
    pub amount_base: u64,
}

#[event]
pub struct InvoiceClosed {
    pub event_seq: u64,
    pub invoice: Pubkey,
    pub rent_sponsor: Pubkey,
}
