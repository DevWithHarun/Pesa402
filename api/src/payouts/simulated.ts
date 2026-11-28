import { createHash, randomUUID } from 'node:crypto';
import type { PayoutProvider, Quote } from './types.js';

// SIMULATED. Fake rates, no money moves. Phone numbers ending in 0000 fail on purpose, to test failures.
const RATES = { KES: 129, UGX: 3700 } as const;

export class SimulatedProvider implements PayoutProvider {
  name = 'simulated';
  simulated = true;
  private sent = new Map<string, { at: number; fail: boolean; providerRef: string }>();

  async quote({ amountUsdcBase, msisdn }: { amountUsdcBase: bigint; msisdn: string }): Promise<Quote> {
    const currency = msisdn.startsWith('+256') ? 'UGX' : 'KES';
    const fee = amountUsdcBase / 100n; // 1% fee
    const net = amountUsdcBase - fee;
    return {
      quoteId: randomUUID(),
      currency,
      amountUsdcBase: amountUsdcBase.toString(),
      feeUsdcBase: fee.toString(),
      localAmount: Math.floor((Number(net) / 1e6) * RATES[currency]),
      rate: RATES[currency],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
  }

  async send({ reference, msisdn }: { reference: string; quote: Quote; msisdn: string }) {
    const existing = this.sent.get(reference); // same reference, same result: no double payout
    if (existing) return { providerRef: existing.providerRef, status: 'processing' as const };
    const providerRef = 'sim_' + createHash('sha256').update(reference).digest('hex').slice(0, 16);
    this.sent.set(reference, { at: Date.now(), fail: msisdn.endsWith('0000'), providerRef });
    return { providerRef, status: 'processing' as const };
  }

  async status(reference: string) {
    const entry = this.sent.get(reference);
    if (!entry) return { status: 'delivered' as const }; // after a restart the simulator forgets; treat as done
    if (Date.now() - entry.at < 3000) return { status: 'processing' as const };
    return entry.fail
      ? { status: 'failed' as const, failureReason: 'Simulated provider failure' }
      : { status: 'delivered' as const };
  }
}
