use anchor_lang::prelude::*;

pub const OFFRAMP_CLAIM_SEED: &[u8] = b"offramp_claim:";

#[account]
#[derive(InitSpace)]
pub struct OffRampClaim {
    pub invoice: Pubkey,
    pub recipient_authority: Pubkey,
    pub rent_sponsor: Pubkey,
    pub mint: Pubkey,
    pub amount_base: u64,
    pub created_at: i64,
    pub sla_expires_at: i64,
    pub bump: u8,
    pub _reserved: [u8; 16],
}
