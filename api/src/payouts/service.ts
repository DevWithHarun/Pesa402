import { createHash } from 'node:crypto';
import { db } from '../db.js';
import { config } from '../config.js';
import { decryptFromBytea } from '../crypto.js';
import { chain } from '../chain/index.js';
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
  const { data, error } = await db
    .from('payouts')
    .insert({
      invoice_id: invoiceId,
      destination_id: destinationId,
      idempotency_key: key,
      provider: getProvider().name,
      status: 'awaiting_distribution',
    })
    .select('*')
    .single();
  if (!error) return data;
  if (error.code !== '23505') throw error;
  const { data: existing, error: e2 } = await db
    .from('payouts')
    .select('*')
    .eq('idempotency_key', key)
    .single();
  if (e2) throw e2;
  return existing;
}

// Strict compare-and-set status update: returns false if another worker beat us to it (R10).
async function setStatus(p: any, from: string, patch: Record<string, unknown>): Promise<boolean> {
  const { data, error } = await db
    .from('payouts')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', p.id)
    .eq('status', from)
    .select('id');
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

async function getMsisdn(destinationId: string): Promise<string | null> {
  const { data, error } = await db
    .from('destinations')
    .select('payout_msisdn_enc')
    .eq('id', destinationId)
    .single();
  if (error) throw error;
  return data.payout_msisdn_enc ? decryptFromBytea(data.payout_msisdn_enc) : null;
}

async function reconcileOnchainOfframp(p: any) {
  const { data: inv, error: invErr } = await db
    .from('invoices')
    .select('id, onchain_pda, onchain_status, offramp_claim_pda, rule_id, recipients(wallet_pubkey), rules(onchain_pda)')
    .eq('id', p.invoice_id)
    .single();
  if (invErr || !inv) return;

  const rulesRel = Array.isArray(inv.rules) ? inv.rules[0] : (inv.rules as any);
  const recipientsRel = Array.isArray(inv.recipients) ? inv.recipients[0] : (inv.recipients as any);

  if (p.status === 'delivered' && !p.onchain_settled_sig && inv.offramp_claim_pda) {
    const settled = await chain.settleOffRampClaim({ invoicePda: inv.onchain_pda });
    await db
      .from('payouts')
      .update({ onchain_settled_sig: settled.signature, updated_at: new Date().toISOString() })
      .eq('id', p.id);

    if (inv.onchain_status === 'completed' && chain.mode === 'devnet' && rulesRel?.onchain_pda) {
      await chain
        .closeInvoice({ rulePda: rulesRel.onchain_pda, invoicePda: inv.onchain_pda })
        .then(() => db.from('invoices').update({ onchain_status: 'closed' }).eq('id', inv.id))
        .catch(() => {});
    }
  } else if (
    (p.status === 'failed' || p.status === 'expired') &&
    !p.onchain_refund_sig &&
    inv.offramp_claim_pda &&
    recipientsRel?.wallet_pubkey
  ) {
    const refunded = await chain.refundOffRampClaim({
      invoicePda: inv.onchain_pda,
      recipientWallet: recipientsRel.wallet_pubkey,
    });
    await db
      .from('payouts')
      .update({ onchain_refund_sig: refunded.signature, updated_at: new Date().toISOString() })
      .eq('id', p.id);
  }
}

export async function advance(p: any): Promise<string> {
  const provider = getProvider();

  switch (p.status) {
    case 'awaiting_distribution': {
      const { data: dist, error } = await db
        .from('distributions')
        .select('amounts')
        .eq('invoice_id', p.invoice_id)
        .maybeSingle();
      if (error) throw error;
      if (!dist) return 'waiting for distribution';

      const entry = (dist.amounts as any[]).find(a => a.destinationId === p.destination_id);
      const msisdn = await getMsisdn(p.destination_id);
      if (!entry || !msisdn) {
        await setStatus(p, p.status, {
          status: 'failed',
          error: !entry ? 'No amount for this destination' : 'No phone number',
        });
        return 'failed';
      }
      const quote = await provider.quote({ amountUsdcBase: BigInt(entry.amountBase), msisdn });
      const won = await setStatus(p, p.status, { status: 'quoted', quote });
      return won ? 'quoted' : p.status;
    }

    case 'quoted': {
      const quote = p.quote as Quote;
      if (new Date(quote.expiresAt) < new Date()) {
        await setStatus(p, p.status, { status: 'awaiting_distribution', quote: null });
        return 'quote expired, will requote';
      }
      const msisdn = await getMsisdn(p.destination_id);
      if (!msisdn) {
        await setStatus(p, p.status, { status: 'failed', error: 'No phone number' });
        return 'failed';
      }

      let result: { providerRef: string | null; status: string };
      try {
        result = await provider.send({ reference: p.idempotency_key, quote, msisdn });
      } catch {
        const st = await provider.status(p.idempotency_key).catch(() => null);
        if (!st) return 'send failed, will retry';
        result = { providerRef: p.provider_ref ?? null, status: st.status };
      }
      const won = await setStatus(p, p.status, {
        status: result.status,
        provider_ref: result.providerRef,
      });
      if (!won) return p.status;
      if (result.status === 'delivered' || result.status === 'failed') {
        await reconcileOnchainOfframp({ ...p, status: result.status });
      }
      return result.status;
    }

    case 'submitted':
    case 'processing': {
      const st = await provider.status(p.idempotency_key);
      if (st.status === p.status) return p.status;
      const won = await setStatus(p, p.status, {
        status: st.status,
        error: st.failureReason ?? null,
      });
      if (!won) return p.status;
      if (st.status === 'delivered' || st.status === 'failed' || st.status === 'expired') {
        await reconcileOnchainOfframp({ ...p, status: st.status });
      }
      return st.status;
    }

    case 'delivered':
    case 'failed':
    case 'expired': {
      await reconcileOnchainOfframp(p);
      return p.status;
    }

    default:
      return p.status;
  }
}

export async function tick() {
  const { data, error } = await db
    .from('payouts')
    .select('*')
    .or(
      'status.not.in.(delivered,failed,expired),and(status.eq.delivered,onchain_settled_sig.is.null),and(status.in.(failed,expired),onchain_refund_sig.is.null)',
    )
    .order('updated_at')
    .limit(50);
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
