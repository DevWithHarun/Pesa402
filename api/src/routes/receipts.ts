import { waitUntil } from '@vercel/functions';
import { runWorkerTick } from '../workerTick.js';
import { Router } from 'express';
import type { Response } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth } from '../middleware/requireAuth.js';

export const receiptRouter = Router();

const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });

// Public: only the amount, status and transaction signature. No split, no labels.
receiptRouter.get('/invoices/:id/receipt', async (req, res, next) => {
  try {
    // Checkout and receipt pages poll this route; on Vercel each poll nudges the payment worker
    // (at most every 5 s per instance) so direct deposits and payouts keep moving.
    if (process.env.VERCEL) waitUntil(runWorkerTick(5000));
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 404, 'NOT_FOUND', 'Receipt not found');

    const { data: inv, error } = await db.from('invoices').select('id, status, amount_base').eq('id', id.data).maybeSingle();
    if (error) throw error;
    if (!inv) return fail(res, 404, 'NOT_FOUND', 'Receipt not found');

    const { data: dist } = await db.from('distributions').select('tx_signature').eq('invoice_id', inv.id).maybeSingle();
    res.json({
      invoiceId: inv.id,
      invoiceStatus: inv.status,
      amountBase: String(inv.amount_base),
      signature: dist?.tx_signature ?? null,
    });
  } catch (e) { next(e); }
});

// Recipient only: the full split and payout status.
receiptRouter.get('/invoices/:id/receipt/full', requireAuth, async (req, res, next) => {
  try {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 404, 'NOT_FOUND', 'Receipt not found');

    const { data: inv, error } = await db.from('invoices')
      .select('id, status, amount_base, recipient_id').eq('id', id.data).maybeSingle();
    if (error) throw error;
    if (!inv || inv.recipient_id !== res.locals.recipientId) return fail(res, 404, 'NOT_FOUND', 'Receipt not found');

    const { data: dist } = await db.from('distributions').select('tx_signature, amounts').eq('invoice_id', inv.id).maybeSingle();
    const { data: payouts } = await db.from('payouts').select('destination_id, status, provider, provider_ref').eq('invoice_id', inv.id);

    const destIds = [...new Set([
      ...((dist?.amounts as any[]) ?? []).map(a => a.destinationId),
      ...(payouts ?? []).map(p => p.destination_id),
    ])];
    const { data: dests } = destIds.length
      ? await db.from('destinations').select('id, label, kind').in('id', destIds)
      : { data: [] as any[] };
    const info = new Map((dests ?? []).map((d: any) => [d.id, d]));

    res.json({
      invoiceId: inv.id,
      invoiceStatus: inv.status,
      amountBase: String(inv.amount_base),
      distribution: dist ? {
        signature: dist.tx_signature,
        amounts: (dist.amounts as any[]).map(a => ({
          destinationId: a.destinationId,
          label: info.get(a.destinationId)?.label ?? '',
          kind: info.get(a.destinationId)?.kind ?? 'shared',
          amountBase: String(a.amountBase),
        })),
      } : null,
      payouts: (payouts ?? []).map(p => ({
        destinationId: p.destination_id,
        status: p.status,
        simulated: p.provider === 'simulated',
        providerRef: p.provider_ref,
      })),
    });
  } catch (e) { next(e); }
});
