use anchor_lang::prelude::*;

pub const RULE_SEED: &[u8] = b"rule:";
pub const PRIVATE_RULE_SEED: &[u8] = b"private_rule:";

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub struct PrivateShare {
    pub wallet: Pubkey,
    pub bps: u16,
    pub is_shielded_residual: bool,
}

#[account]
#[derive(InitSpace)]
pub struct RuleHeader {
    pub authority: Pubkey,
    pub rent_sponsor: Pubkey,
    pub private_rule: Pubkey,
    pub expected_commitment: [u8; 32],
    pub open_invoice_count: u64,
    pub version: u32,
    pub offramp_bps: u16,
    pub shielded_bps: u16,
    pub offramp_is_residual: bool,
    pub bump: u8,
    pub _reserved: [u8; 32],
}

#[account]
#[derive(InitSpace)]
pub struct PrivateRuleConfig {
    pub rule_header: Pubkey,
    pub authority: Pubkey,
    pub crank_authority: Pubkey,
    pub expected_commitment: [u8; 32],
    pub shielded_bps: u16,
    pub is_configured: bool,
    pub bump: u8,
    pub _reserved: [u8; 32],
    #[max_len(5)]
    pub shares: Vec<PrivateShare>,
}
