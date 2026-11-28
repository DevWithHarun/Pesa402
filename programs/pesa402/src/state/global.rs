use anchor_lang::prelude::*;

pub const GLOBAL_CONFIG_SEED: &[u8] = b"global_config";

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum OperatingMode {
    Active,
    Paused,
    WithdrawOnly,
}

#[account]
#[derive(InitSpace)]
pub struct GlobalConfig {
    pub admin: Pubkey,
    pub invoice_creator: Pubkey,
    pub crank_authority: Pubkey,
    pub offramp_operator: Pubkey,
    pub rent_sponsor: Pubkey,
    pub protocol_treasury_ata: Pubkey,
    pub usdc_mint: Pubkey,
    pub tee_validator: Pubkey,
    pub offramp_sla_seconds: i64,
    pub event_seq: u64,
    pub platform_fee_bps: u16,
    pub mode: OperatingMode,
    pub bump: u8,
    pub _reserved: [u8; 64],
}

impl GlobalConfig {
    pub fn next_seq(&mut self) -> Result<u64> {
        self.event_seq = self
            .event_seq
            .checked_add(1)
            .ok_or(crate::errors::Pesa402Error::MathOverflow)?;
        Ok(self.event_seq)
    }
}
