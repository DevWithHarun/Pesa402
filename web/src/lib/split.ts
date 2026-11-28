export const BPS_TOTAL = 10000
export const MAX_SHARES = 5 // contract: PrepareRuleRequest.shares max

export interface ShareLike {
  bps: number
  isResidual: boolean
}

export function totalBps(shares: readonly { bps: number }[]): number {
  return shares.reduce((sum, share) => sum + share.bps, 0)
}

/**
 * Same rule as api/src/split.ts and the on-chain program:
 * non-residual = floor(amount * bps / 10000), the residual share gets the rest.
 * For an incomplete rule (preview while editing) every share is just floored.
 */
export function splitAmount(amountBase: string, shares: readonly ShareLike[]): string[] {
  const amount = BigInt(amountBase)
  const floors = shares.map((share) => (amount * BigInt(share.bps)) / BigInt(BPS_TOTAL))
  const complete =
    totalBps(shares) === BPS_TOTAL && shares.filter((share) => share.isResidual).length === 1
  if (!complete) return floors.map(String)

  const sent = shares.reduce((sum, share, i) => (share.isResidual ? sum : sum + floors[i]), 0n)
  return shares.map((share, i) => (share.isResidual ? amount - sent : floors[i]).toString())
}

/** "25" -> 2500, "33.33" -> 3333. Returns null when the text is not a percentage. */
export function parsePercentToBps(input: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{0,2}))?$/.exec(input.trim())
  if (!match) return null
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

/** 2500 -> "25", 3333 -> "33.33" */
export function formatBps(bps: number): string {
  const whole = Math.trunc(bps / 100)
  const fraction = (bps % 100).toString().padStart(2, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : `${whole}`
}
