import { createHash } from 'node:crypto';
import { db } from '../db.js';
import { config } from '../config.js';
import { decryptFromBytea } from '../crypto.js';
import type { PayoutProvider, Quote } from './types.js';
import { SimulatedProvider } from './simulated.js';

const simulated = new SimulatedProvider();

export function getProvider(): PayoutProvider {
  if (config.PAYOUT_PROVIDER === 'simulated') return simulated;
  throw new Error('Provider not implemented yet: ' + config.PAYOUT_PROVIDER);
}

export const idempotencyKey = (invoiceId: string, destinationId: string) =>
  createHash('sha256').update(`${invoiceId}:${destinationId}`).digest('hex');

// One payout row per invoice and destination. Calling this twice returns the same row.
export async function createPayout(invoiceId: string, destinationId: string) {
  const key = idempotencyKey(invoiceId, destinationId);
  const { data, error } = await db.from('payouts').insert({
    invoice_id: invoiceId,
    destination_id: destinationId,
    idempotency_key: key,
    provider: getProvider().name,
    status: 'awaiting_distribution',
  }).select('*').single();
  if (!error) return data;
  if (error.code !== '23505') throw error;
  const { data: existing, error: e2 } = await db.from('payouts').select('*').eq('idempotency_key', key).single();
  if (e2) throw e2;
  return existing;
}

// Only moves a row if it is still in the status we saw. Two workers cannot both advance it.
async function setStatus(p: any, from: string, patch: Record<string, unknown>) {
  const { error } = await db.from('payouts')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', p.id).eq('status', from);
  if (error) throw error;
}

async function getMsisdn(destinationId: string): Promise<string | null> {
  const { data, error } = await db.from('destinations').select('payout_msisdn_enc').eq('id', destinationId).single();
  if (error) throw error;
  return data.payout_msisdn_enc ? decryptFromBytea(data.payout_msisdn_enc) : null;
}

export async function advance(p: any): Promise<string> {
  const provider = getProvider();

  switch (p.status) {
    case 'awaiting_distribution': {
      const { data: dist, error } = await db.from('distributions').select('amounts').eq('invoice_id', p.invoice_id).maybeSingle();
      if (error) throw error;
      if (!dist) return 'waiting for distribution';

      const entry = (dist.amounts as any[]).find(a => a.destinationId === p.destination_id);
      const msisdn = await getMsisdn(p.destination_id);
      if (!entry || !msisdn) {
        await setStatus(p, p.status, { status: 'failed', error: !entry ? 'No amount for this destination' : 'No phone number' });
        return 'failed';
      }
      const quote = await provider.quote({ amountUsdcBase: BigInt(entry.amountBase), msisdn });
      await setStatus(p, p.status, { status: 'quoted', quote });
      return 'quoted';
    }

    case 'quoted': {
      const quote = p.quote as Quote;
      if (new Date(quote.expiresAt) < new Date()) {
        await setStatus(p, p.status, { status: 'awaiting_distribution', quote: null });
        return 'quote expired, will requote';
      }
      const msisdn = await getMsisdn(p.destination_id);
      if (!msisdn) { await setStatus(p, p.status, { status: 'failed', error: 'No phone number' }); return 'failed'; }

      let result: { providerRef: string | null; status: string };
      try {
        result = await provider.send({ reference: p.idempotency_key, quote, msisdn });
      } catch {
        // timeout or error: ask the provider what happened BEFORE any resend
        const st = await provider.status(p.idempotency_key).catch(() => null);
        if (!st) return 'send failed, will retry';
        result = { providerRef: p.provider_ref ?? null, status: st.status };
      }
      await setStatus(p, p.status, { status: result.status, provider_ref: result.providerRef });
      return result.status;
    }

    case 'submitted':
    case 'processing': {
      const st = await provider.status(p.idempotency_key);
      if (st.status === p.status) return p.status;
      await setStatus(p, p.status, { status: st.status, error: st.failureReason ?? null });
      return st.status;
    }

    default:
      return p.status; // delivered, failed, expired: finished
  }
}

export async function tick() {
  const { data, error } = await db.from('payouts').select('*')
    .not('status', 'in', '(delivered,failed,expired)').order('updated_at').limit(50);
  if (error) throw error;
  for (const p of data ?? []) {
    try {
      const result = await advance(p);
      if (result !== p.status) console.log(`payout ${p.id.slice(0, 8)}: ${p.status} -> ${result}`);
    } catch (e) {
      console.error('payout error', p.id, e);
    }
  }
  return data?.length ?? 0;
}
