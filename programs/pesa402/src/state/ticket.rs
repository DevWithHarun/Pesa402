use anchor_lang::prelude::*;

pub const SHIELD_TICKET_SEED: &[u8] = b"shield_ticket:";

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum ShieldTicketStatus {
    PendingPer,
    Completed,
}

#[account]
#[derive(InitSpace)]
pub struct ShieldedSplitTicket {
    pub invoice: Pubkey,
    pub private_rule: Pubkey,
    pub authority: Pubkey,
    pub crank_authority: Pubkey,
    pub rent_sponsor: Pubkey,
    pub mint: Pubkey,
    pub net_amount: u64,
    pub shielded_amount: u64,
    pub status: ShieldTicketStatus,
    pub bump: u8,
    pub _reserved: [u8; 16],
}
