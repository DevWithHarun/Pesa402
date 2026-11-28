use anchor_lang::prelude::*;

use crate::errors::Pesa402Error;
use crate::state::PrivateShare;

pub const BPS_DENOMINATOR: u128 = 10_000;
pub const MAX_PRIVATE_SHARES: usize = 5;
pub const MAX_PLATFORM_FEE_BPS: u16 = 250;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tier1Split {
    pub gross_amount: u64,
    pub fee_amount: u64,
    pub net_amount: u64,
    pub offramp_amount: u64,
    pub shielded_amount: u64,
}

/// Computes Tier-1 (Base Layer) protocol fee + public-offramp vs shielded split.
/// Uses u128 checked arithmetic and preserves `fee + offramp + shielded == gross`.
pub fn split_tier1(
    gross_amount: u64,
    platform_fee_bps: u16,
    offramp_bps: u16,
    shielded_bps: u16,
    offramp_is_residual: bool,
) -> Result<Tier1Split> {
    require!(gross_amount > 0, Pesa402Error::ZeroAmount);
    require!(
        platform_fee_bps <= MAX_PLATFORM_FEE_BPS,
        Pesa402Error::InvalidPlatformFee
    );
    require!(
        offramp_bps
            .checked_add(shielded_bps)
            .ok_or(Pesa402Error::MathOverflow)?
            == BPS_DENOMINATOR as u16,
        Pesa402Error::InvalidBpsTotal
    );

    let gross_u128 = gross_amount as u128;
    let fee_u128 = gross_u128
        .checked_mul(platform_fee_bps as u128)
        .ok_or(Pesa402Error::MathOverflow)?
        / BPS_DENOMINATOR;
    let fee_amount = u64::try_from(fee_u128).map_err(|_| Pesa402Error::MathOverflow)?;
    let net_amount = gross_amount
        .checked_sub(fee_amount)
        .ok_or(Pesa402Error::MathOverflow)?;

    let (offramp_amount, shielded_amount) = if shielded_bps == 0 {
        (net_amount, 0u64)
    } else if offramp_bps == 0 {
        (0u64, net_amount)
    } else if offramp_is_residual {
        let shielded = u64::try_from(
            (net_amount as u128)
                .checked_mul(shielded_bps as u128)
                .ok_or(Pesa402Error::MathOverflow)?
                / BPS_DENOMINATOR,
        )
        .map_err(|_| Pesa402Error::MathOverflow)?;
        let offramp = net_amount
            .checked_sub(shielded)
            .ok_or(Pesa402Error::MathOverflow)?;
        (offramp, shielded)
    } else {
        let offramp = u64::try_from(
            (net_amount as u128)
                .checked_mul(offramp_bps as u128)
                .ok_or(Pesa402Error::MathOverflow)?
                / BPS_DENOMINATOR,
        )
        .map_err(|_| Pesa402Error::MathOverflow)?;
        let shielded = net_amount
            .checked_sub(offramp)
            .ok_or(Pesa402Error::MathOverflow)?;
        (offramp, shielded)
    };

    require!(
        fee_amount
            .checked_add(offramp_amount)
            .and_then(|v| v.checked_add(shielded_amount))
            == Some(gross_amount),
        Pesa402Error::MathInvariantViolation
    );

    Ok(Tier1Split {
        gross_amount,
        fee_amount,
        net_amount,
        offramp_amount,
        shielded_amount,
    })
}

/// Computes Tier-2 (PER) exact share amounts from `net_amount` and `shielded_amount`.
/// Non-residual shares receive `floor(net_amount * bps / 10_000)`.
/// The designated `is_shielded_residual` share absorbs `shielded_amount - sum(others)`.
/// Asserts `sum(amounts) == shielded_amount`.
pub fn split_tier2(
    net_amount: u64,
    shielded_amount: u64,
    shares: &[PrivateShare],
) -> Result<Vec<u64>> {
    require!(
        !shares.is_empty() && shares.len() <= MAX_PRIVATE_SHARES,
        Pesa402Error::InvalidShareCount
    );

    let mut residual_idx: Option<usize> = None;
    let mut sum_bps: u32 = 0;
    for (idx, s) in shares.iter().enumerate() {
        require!(s.bps >= 1, Pesa402Error::InvalidShareBps);
        sum_bps = sum_bps
            .checked_add(s.bps as u32)
            .ok_or(Pesa402Error::MathOverflow)?;
        if s.is_shielded_residual {
            require!(residual_idx.is_none(), Pesa402Error::InvalidResidualCount);
            residual_idx = Some(idx);
        }
    }
    let residual_idx = residual_idx.ok_or(Pesa402Error::InvalidResidualCount)?;
    require!(sum_bps <= BPS_DENOMINATOR as u32, Pesa402Error::InvalidBpsTotal);

    let mut out = vec![0u64; shares.len()];
    let mut non_residual_sum: u64 = 0;
    for (idx, s) in shares.iter().enumerate() {
        if idx == residual_idx {
            continue;
        }
        let amt = u64::try_from(
            (net_amount as u128)
                .checked_mul(s.bps as u128)
                .ok_or(Pesa402Error::MathOverflow)?
                / BPS_DENOMINATOR,
        )
        .map_err(|_| Pesa402Error::MathOverflow)?;
        out[idx] = amt;
        non_residual_sum = non_residual_sum
            .checked_add(amt)
            .ok_or(Pesa402Error::MathOverflow)?;
    }

    let residual_amt = shielded_amount
        .checked_sub(non_residual_sum)
        .ok_or(Pesa402Error::MathInvariantViolation)?;
    out[residual_idx] = residual_amt;

    let total: u128 = out.iter().map(|v| *v as u128).sum();
    require!(
        total == shielded_amount as u128,
        Pesa402Error::MathInvariantViolation
    );

    Ok(out)
}

/// Computes canonical SHA-256 commitment over `salt || len(u8) || shares[wallet(32) || bps(u16 LE) || is_shielded_residual(u8)]`.
pub fn compute_rule_commitment(salt: &[u8; 32], shares: &[PrivateShare]) -> [u8; 32] {
    let mut preimage = Vec::with_capacity(33 + shares.len() * 35);
    preimage.extend_from_slice(salt);
    preimage.push(shares.len() as u8);
    for s in shares {
        preimage.extend_from_slice(s.wallet.as_ref());
        preimage.extend_from_slice(&s.bps.to_le_bytes());
        preimage.push(u8::from(s.is_shielded_residual));
    }
    solana_sha256_hasher::hash(&preimage).to_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn share(seed: u8, bps: u16, is_shielded_residual: bool) -> PrivateShare {
        PrivateShare {
            wallet: Pubkey::new_from_array([seed; 32]),
            bps,
            is_shielded_residual,
        }
    }

    #[test]
    fn tier1_and_tier2_conserve_exact_value_across_edge_cases() {
        let amounts = [1u64, 3, 7, 99, 1_000_000, 10_000_001, 999_999_999_999, u64::MAX / 10_000];
        let fee_rates = [0u16, 1, 50, 250];
        for &gross in &amounts {
            for &fee_bps in &fee_rates {
                // Case A: offramp is residual (e.g., 70% offramp residual, 20% savings, 10% family)
                let t1 = split_tier1(gross, fee_bps, 7000, 3000, true).unwrap();
                assert_eq!(t1.fee_amount + t1.offramp_amount + t1.shielded_amount, gross);
                let shares_a = vec![share(1, 2000, true), share(2, 1000, false)];
                let t2_a = split_tier2(t1.net_amount, t1.shielded_amount, &shares_a).unwrap();
                assert_eq!(t2_a.iter().sum::<u64>(), t1.shielded_amount);

                // Case B: private share is residual (e.g., 40% offramp, 35% savings residual, 25% family)
                let t1b = split_tier1(gross, fee_bps, 4000, 6000, false).unwrap();
                assert_eq!(t1b.fee_amount + t1b.offramp_amount + t1b.shielded_amount, gross);
                let shares_b = vec![share(1, 3500, true), share(2, 2500, false)];
                let t2_b = split_tier2(t1b.net_amount, t1b.shielded_amount, &shares_b).unwrap();
                assert_eq!(t2_b.iter().sum::<u64>(), t1b.shielded_amount);

                // Case C: 100% shielded with 5 shares
                let t1c = split_tier1(gross, fee_bps, 0, 10_000, false).unwrap();
                assert_eq!(t1c.offramp_amount, 0);
                assert_eq!(t1c.shielded_amount, t1c.net_amount);
                let shares_c = vec![
                    share(1, 1, false),
                    share(2, 1, false),
                    share(3, 3333, false),
                    share(4, 3333, false),
                    share(5, 3332, true),
                ];
                let t2_c = split_tier2(t1c.net_amount, t1c.shielded_amount, &shares_c).unwrap();
                assert_eq!(t2_c.iter().sum::<u64>(), t1c.shielded_amount);
            }
        }
    }

    #[test]
    fn commitment_changes_when_order_or_salt_changes() {
        let s1 = share(1, 2000, true);
        let s2 = share(2, 1000, false);
        let salt_a = [1u8; 32];
        let salt_b = [2u8; 32];
        let h1 = compute_rule_commitment(&salt_a, &[s1, s2]);
        let h2 = compute_rule_commitment(&salt_a, &[s2, s1]);
        let h3 = compute_rule_commitment(&salt_b, &[s1, s2]);
        assert_ne!(h1, h2);
        assert_ne!(h1, h3);
    }
}
