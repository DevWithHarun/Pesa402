import { Router } from 'express';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../db.js';
import { config } from '../config.js';
import { chain } from '../chain/index.js';
import { facilitator } from '../x402/facilitator.js';
import type { PaymentRequirements } from '../x402/facilitator.js';

export const payRouter = Router();

const NETWORK = 'solana-devnet';
const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });

payRouter.get('/pay/:handle/:invoiceId', async (req, res, next) => {
  try {
    const id = z.string().uuid().safeParse(req.params.invoiceId);
    if (!id.success) return fail(res, 404, 'NOT_FOUND', 'Invoice not found');
    const handle = req.params.handle.replace(/^@/, '').toLowerCase();

    const { data: rec, error } = await db.from('recipients').select('id').eq('handle', handle).maybeSingle();
    if (error) throw error;
    if (!rec) return fail(res, 404, 'NOT_FOUND', 'Invoice not found');

    const { data: inv, error: e1 } = await db.from('invoices').select('*').eq('id', id.data).eq('recipient_id', rec.id).maybeSingle();
    if (e1) throw e1;
    if (!inv) return fail(res, 404, 'NOT_FOUND', 'Invoice not found');
    if (inv.status !== 'open') return fail(res, 409, 'INVOICE_NOT_OPEN', 'Invoice is ' + inv.status);
    if (inv.expires_at && new Date(inv.expires_at) < new Date()) return fail(res, 410, 'INVOICE_EXPIRED', 'Invoice has expired');

    const requirements: PaymentRequirements = {
      scheme: 'exact',
      network: NETWORK,
      maxAmountRequired: String(inv.amount_base),
      resource: `${config.PUBLIC_URL}/pay/@${handle}/${inv.id}`,
      description: inv.memo ?? 'Pesa402 invoice',
      mimeType: 'application/json',
      payTo: inv.onchain_pda,
      maxTimeoutSeconds: 60,
      asset: inv.mint,
      extra: { vaultAta: inv.vault_ata, mock: chain.mode === 'mock' },
    };

    const header = req.header('X-PAYMENT');
    if (!header) {
      return res.status(402).json({ x402Version: 1, error: 'X-PAYMENT header is required', accepts: [requirements] });
    }

    const v = await facilitator.verify(requirements, header);
    if (!v.isValid) {
      return res.status(402).json({ x402Version: 1, error: v.reason ?? 'Invalid payment', accepts: [requirements] });
    }

    // Claim the invoice first: the unique invoice_id means only one payer gets past this line.
    const { data: claim, error: e2 } = await db.from('payments').insert({
      invoice_id: inv.id, payer_pubkey: v.payer || null, x402_signature: 'pending_' + randomUUID(),
    }).select('id').single();
    if (e2) {
      if (e2.code === '23505') return fail(res, 409, 'ALREADY_PAID', 'A payment for this invoice is already in progress');
      throw e2;
    }

    let settled;
    try {
      settled = await facilitator.settle(requirements, header);
    } catch (err) {
      await db.from('payments').delete().eq('id', claim.id);
      throw err;
    }
    if (!settled.success || !settled.transaction) {
      await db.from('payments').delete().eq('id', claim.id);
      return res.status(402).json({ x402Version: 1, error: settled.error ?? 'Settlement failed', accepts: [requirements] });
    }

    const { error: e3 } = await db.from('payments').update({ x402_signature: settled.transaction }).eq('id', claim.id);
    if (e3) throw e3;

    res.setHeader('X-PAYMENT-RESPONSE', Buffer.from(JSON.stringify({
      success: true, transaction: settled.transaction, network: NETWORK, payer: settled.payer,
    })).toString('base64'));
    res.json({
      ok: true,
      invoiceId: inv.id,
      transaction: settled.transaction,
      receiptUrl: `${config.PUBLIC_URL}/invoices/${inv.id}/receipt`,
    });
  } catch (e) { next(e); }
});
