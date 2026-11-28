// USDC has 6 decimals. Amounts travel as base-unit strings ("10000000" = 10 USDC)
// and are only ever computed with BigInt, never floats.
const UNIT = 1_000_000n

/** "12.5" -> "12500000". Returns null when the text is not a valid USDC amount. */
export function parseUsdc(input: string): string | null {
  const text = input.trim().replace(/,/g, '')
  const match = /^(\d{1,12})(?:\.(\d{0,6}))?$/.exec(text)
  if (!match) return null
  const base = BigInt(match[1]) * UNIT + BigInt((match[2] ?? '').padEnd(6, '0'))
  return base.toString()
}

/** "12500000" -> "12.50". Always at least two decimals, never more than six. */
export function formatUsdc(base: string): string {
  const value = BigInt(base)
  const whole = value / UNIT
  const fraction = (value % UNIT).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0')
  return `${whole.toLocaleString('en-US')}.${fraction}`
}

export function isPositive(base: string): boolean {
  return BigInt(base) > 0n
}
