import { waitUntil } from '@vercel/functions';
import { runWorkerTick } from '../workerTick.js';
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

const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });

payRouter.get('/pay/:handle/:invoiceId', async (req, res, next) => {
  try {
    const id = z.string().uuid().safeParse(req.params.invoiceId);
    if (!id.success) return fail(res, 404, 'NOT_FOUND', 'Invoice not found');
    const handle = req.params.handle.replace(/^@/, '').toLowerCase();

    const { data: rec, error } = await db
      .from('recipients')
      .select('id, wallet_pubkey')
      .eq('handle', handle)
      .maybeSingle();
    if (error) throw error;
    if (!rec) return fail(res, 404, 'NOT_FOUND', 'Invoice not found');

    const { data: inv, error: e1 } = await db
      .from('invoices')
      .select('*, rules(version, onchain_pda)')
      .eq('id', id.data)
      .eq('recipient_id', rec.id)
      .maybeSingle();
    if (e1) throw e1;
    if (!inv) return fail(res, 404, 'NOT_FOUND', 'Invoice not found');
    if (inv.status !== 'open') return fail(res, 409, 'INVOICE_NOT_OPEN', 'Invoice is ' + inv.status);
    if (inv.expires_at && new Date(inv.expires_at) < new Date()) {
      return fail(res, 410, 'INVOICE_EXPIRED', 'Invoice has expired');
    }

    // Materialize lazy invoice on-chain the first time someone requests /pay
    if ((inv.onchain_status ?? 'lazy') === 'lazy') {
      const rule = inv.rules;
      const ensured = await chain.createInvoice({
        owner: rec.wallet_pubkey,
        ruleVersion: rule?.version ?? 1,
        rulePda: rule?.onchain_pda ?? '',
        invoiceIdHex: inv.invoice_id_hex,
        amountBase: BigInt(inv.amount_base),
        expiresAt: new Date(inv.expires_at),
        memo: inv.memo,
      });
      await db
        .from('invoices')
        .update({
          onchain_status: 'created',
          onchain_pda: ensured.invoicePda,
          vault_ata: ensured.vaultAta,
          mint: ensured.mint,
        })
        .eq('id', inv.id)
        .eq('onchain_status', 'lazy');
      inv.onchain_status = 'created';
      inv.onchain_pda = ensured.invoicePda;
      inv.vault_ata = ensured.vaultAta;
    }

    const network = chain.mode === 'mock' ? 'solana-devnet' : config.SOLANA_CLUSTER_CAIP2;
    const feePayer = await facilitator.getFeePayerAddress();

    const requirements: PaymentRequirements = {
      scheme: 'exact',
      network,
      maxAmountRequired: String(inv.amount_base),
      resource: `${config.PUBLIC_URL}/pay/@${handle}/${inv.id}`,
      description: inv.memo ?? 'Pesa402 invoice',
      mimeType: 'application/json',
      payTo: inv.onchain_pda,
      maxTimeoutSeconds: 60,
      asset: inv.mint,
      extra: {
        feePayer,
        vaultAta: inv.vault_ata,
        memo: inv.id,
        mock: chain.mode === 'mock',
      },
    };

    const header = req.header('PAYMENT-SIGNATURE') ?? req.header('X-PAYMENT');
    if (!header) {
      const requiredB64 = Buffer.from(
        JSON.stringify({ x402Version: 2, accepts: [requirements] }),
      ).toString('base64');
      res.setHeader('PAYMENT-REQUIRED', requiredB64);
      return res.status(402).json({
        x402Version: 2,
        error: 'PAYMENT-SIGNATURE or X-PAYMENT header is required',
        accepts: [requirements],
      });
    }

    const v = await facilitator.verify(requirements, header);
    if (!v.isValid) {
      return res.status(402).json({
        x402Version: 2,
        error: v.reason ?? 'Invalid payment',
        accepts: [requirements],
      });
    }

    const rawTxBase64 = facilitator.extractRawTx?.(header) ?? null;

    // Claim the invoice first: unique invoice_id prevents concurrent double-settlement.
    const { data: claim, error: e2 } = await db
      .from('payments')
      .insert({
        invoice_id: inv.id,
        payer_pubkey: v.payer || null,
        x402_signature: 'pending_' + randomUUID(),
        settle_status: 'pending',
        raw_tx_base64: rawTxBase64,
      })
      .select('id')
      .single();
    if (e2) {
      if (e2.code === '23505') {
        return fail(res, 409, 'ALREADY_PAID', 'A payment for this invoice is already in progress');
      }
      throw e2;
    }

    let settled;
    try {
      settled = await facilitator.settle(requirements, header);
    } catch (err) {
      // Ambiguous broadcast outcome: preserve lock as settle_unknown so reconciler inspects chain!
      await db
        .from('payments')
        .update({ settle_status: 'settle_unknown', raw_tx_base64: rawTxBase64 })
        .eq('id', claim.id);
      throw err;
    }

    if (!settled.success || !settled.transaction) {
      if (settled.uncertain) {
        await db
          .from('payments')
          .update({ settle_status: 'settle_unknown', raw_tx_base64: rawTxBase64 })
          .eq('id', claim.id);
        return fail(res, 502, 'SETTLE_UNCERTAIN', settled.error ?? 'Payment settlement uncertain; reconciling');
      }
      await db.from('payments').delete().eq('id', claim.id);
      return res.status(402).json({
        x402Version: 2,
        error: settled.error ?? 'Settlement failed',
        accepts: [requirements],
      });
    }

    const { error: e3 } = await db
      .from('payments')
      .update({ x402_signature: settled.transaction, settle_status: 'settled' })
      .eq('id', claim.id);
    if (e3) throw e3;

    const paymentResponseB64 = Buffer.from(
      JSON.stringify({
        success: true,
        transaction: settled.transaction,
        network,
        payer: settled.payer,
      }),
    ).toString('base64');

    res.setHeader('PAYMENT-RESPONSE', paymentResponseB64);
    res.setHeader('X-PAYMENT-RESPONSE', paymentResponseB64);
    // On Vercel there is no interval worker: start distribution for this payment right away and
    // keep the function alive until it finishes.
    if (process.env.VERCEL) waitUntil(runWorkerTick());
    res.json({
      ok: true,
      invoiceId: inv.id,
      transaction: settled.transaction,
      receiptUrl: `${config.PUBLIC_URL}/invoices/${inv.id}/receipt`,
    });
  } catch (e) {
    next(e);
  }
});
