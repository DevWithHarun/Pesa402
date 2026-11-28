import { createHash } from 'node:crypto';
import bs58 from 'bs58';

export const BPS_DENOMINATOR = 10_000n;
export const MAX_PLATFORM_FEE_BPS = 250;

export interface PrivateShareInput {
  wallet: string;
  bps: number;
  isShieldedResidual: boolean;
}

export interface Tier1Split {
  grossAmount: bigint;
  feeAmount: bigint;
  netAmount: bigint;
  offrampAmount: bigint;
  shieldedAmount: bigint;
}

/** Exact TypeScript counterpart of `programs/pesa402/src/math.rs::split_tier1`. */
export function splitTier1(
  grossAmount: bigint,
  platformFeeBps: number,
  offrampBps: number,
  shieldedBps: number,
  offrampIsResidual: boolean,
): Tier1Split {
  if (grossAmount <= 0n) throw new Error('Amount must be > 0');
  if (platformFeeBps < 0 || platformFeeBps > MAX_PLATFORM_FEE_BPS) {
    throw new Error('Invalid platformFeeBps');
  }
  if (offrampBps + shieldedBps !== 10_000) {
    throw new Error('offrampBps + shieldedBps must total 10000');
  }

  const feeAmount = (grossAmount * BigInt(platformFeeBps)) / BPS_DENOMINATOR;
  const netAmount = grossAmount - feeAmount;

  let offrampAmount: bigint;
  let shieldedAmount: bigint;
  if (shieldedBps === 0) {
    offrampAmount = netAmount;
    shieldedAmount = 0n;
  } else if (offrampBps === 0) {
    offrampAmount = 0n;
    shieldedAmount = netAmount;
  } else if (offrampIsResidual) {
    shieldedAmount = (netAmount * BigInt(shieldedBps)) / BPS_DENOMINATOR;
    offrampAmount = netAmount - shieldedAmount;
  } else {
    offrampAmount = (netAmount * BigInt(offrampBps)) / BPS_DENOMINATOR;
    shieldedAmount = netAmount - offrampAmount;
  }

  if (feeAmount + offrampAmount + shieldedAmount !== grossAmount) {
    throw new Error('Tier1 split conservation failed');
  }

  return { grossAmount, feeAmount, netAmount, offrampAmount, shieldedAmount };
}

/** Exact TypeScript counterpart of `programs/pesa402/src/math.rs::split_tier2`. */
export function splitTier2(
  netAmount: bigint,
  shieldedAmount: bigint,
  shares: { bps: number; isShieldedResidual: boolean }[],
): bigint[] {
  if (shares.length === 0 || shares.length > 5) {
    throw new Error('Private share count must be 1..=5');
  }
  const residualIndices = shares
    .map((s, idx) => (s.isShieldedResidual ? idx : -1))
    .filter(idx => idx >= 0);
  if (residualIndices.length !== 1) {
    throw new Error('Exactly one shielded residual share required');
  }
  const residualIdx = residualIndices[0];

  const out = shares.map((s, idx) => {
    if (s.bps < 1) throw new Error('Share bps must be >= 1');
    if (idx === residualIdx) return 0n;
    return (netAmount * BigInt(s.bps)) / BPS_DENOMINATOR;
  });
  const nonResidualSum = out.reduce((a, b) => a + b, 0n);
  if (shieldedAmount < nonResidualSum) {
    throw new Error('Tier2 shielded invariant violation');
  }
  out[residualIdx] = shieldedAmount - nonResidualSum;
  return out;
}

/** Computes both Tier-1 and Tier-2 splits in a single call for mock mode & receipts. */
export function splitTwoTier(input: {
  grossAmount: bigint;
  platformFeeBps: number;
  offrampBps: number;
  shieldedBps: number;
  offrampIsResidual: boolean;
  privateShares: { bps: number; isShieldedResidual: boolean }[];
}): { tier1: Tier1Split; privateAmounts: bigint[] } {
  const tier1 = splitTier1(
    input.grossAmount,
    input.platformFeeBps,
    input.offrampBps,
    input.shieldedBps,
    input.offrampIsResidual,
  );
  if (tier1.shieldedAmount === 0n || input.privateShares.length === 0) {
    return { tier1, privateAmounts: [] };
  }
  const privateAmounts = splitTier2(
    tier1.netAmount,
    tier1.shieldedAmount,
    input.privateShares,
  );
  return { tier1, privateAmounts };
}

/** Single-tier helper matching legacy floor(amount * bps / 10000) + residual. */
export function splitAmount(amount: bigint, shares: { bps: number; isResidual: boolean }[]): bigint[] {
  if (shares.reduce((s, x) => s + x.bps, 0) !== 10000) throw new Error('Shares must total 10000');
  if (shares.filter(s => s.isResidual).length !== 1) throw new Error('Exactly one residual share required');
  const out = shares.map(s => (s.isResidual ? 0n : (amount * BigInt(s.bps)) / 10000n));
  const sent = out.reduce((a, b) => a + b, 0n);
  return out.map((v, i) => (shares[i].isResidual ? amount - sent : v));
}

/**
 * Exact TypeScript counterpart of `programs/pesa402/src/math.rs::compute_rule_commitment`.
 * SHA-256 over `salt(32) || len(u8) || shares[wallet(32) || bps(u16 LE) || is_shielded_residual(u8)]`.
 */
export function computeRuleCommitment(salt: Uint8Array, shares: PrivateShareInput[]): Uint8Array {
  if (salt.length !== 32) throw new Error('Salt must be 32 bytes');
  const buf = Buffer.alloc(33 + shares.length * 35);
  buf.set(salt, 0);
  buf[32] = shares.length;
  let offset = 33;
  for (const s of shares) {
    const pub = bs58.decode(s.wallet);
    if (pub.length !== 32) throw new Error('Invalid share wallet');
    buf.set(pub, offset);
    offset += 32;
    buf.writeUInt16LE(s.bps, offset);
    offset += 2;
    buf[offset] = s.isShieldedResidual ? 1 : 0;
    offset += 1;
  }
  return new Uint8Array(createHash('sha256').update(buf).digest());
}
