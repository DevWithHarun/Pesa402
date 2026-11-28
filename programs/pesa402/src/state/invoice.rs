use anchor_lang::prelude::*;

pub const INVOICE_SEED: &[u8] = b"invoice:";

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum InvoiceState {
    Open,
    DistributedL1,
    Completed,
    Cancelled,
}

#[account]
#[derive(InitSpace)]
pub struct Invoice {
    pub rule_header: Pubkey,
    pub authority: Pubkey,
    pub rent_sponsor: Pubkey,
    pub mint: Pubkey,
    pub vault_ata: Pubkey,
    pub payer: Pubkey,
    pub memo_hash: [u8; 32],
    pub invoice_uuid: [u8; 16],
    pub amount_base: u64,
    pub expires_at: i64,
    pub gross_distributed: u64,
    pub fee_distributed: u64,
    pub offramp_distributed: u64,
    pub shielded_distributed: u64,
    pub state: InvoiceState,
    pub bump: u8,
    pub _reserved: [u8; 32],
}
