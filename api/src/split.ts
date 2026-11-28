// Same rule as the Anchor program: non-residual = floor(amount * bps / 10000), residual gets the rest.
export function splitAmount(amount: bigint, shares: { bps: number; isResidual: boolean }[]): bigint[] {
  if (shares.reduce((s, x) => s + x.bps, 0) !== 10000) throw new Error('Shares must total 10000');
  if (shares.filter(s => s.isResidual).length !== 1) throw new Error('Exactly one residual share required');
  const out = shares.map(s => (s.isResidual ? 0n : (amount * BigInt(s.bps)) / 10000n));
  const sent = out.reduce((a, b) => a + b, 0n);
  return out.map((v, i) => (shares[i].isResidual ? amount - sent : v));
}
