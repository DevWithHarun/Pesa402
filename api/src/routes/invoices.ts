import { Router } from 'express';
import type { Response } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { chain } from '../chain/index.js';
import { CreateInvoiceRequest } from '../contract.js';

export const invoicesRouter = Router();
export const receiptRouter = Router();

const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });

const MAX_AMOUNT = 10_000n * 1_000_000n; // 10,000 USDC cap while testing

const toInvoice = (i: any, handle: string, ruleVersion: number) => ({
  id: i.id,
  link: `${config.PUBLIC_URL}/pay/@${handle}/${i.id}`,
  status: i.status,
  amountBase: String(i.amount_base),
  mint: i.mint,
  onchainPda: i.onchain_pda,
  vaultAta: i.vault_ata,
  ruleVersion,
  expiresAt: i.expires_at,
});

invoicesRouter.post('/invoices', requireAuth, async (req, res, next) => {
  try {
    const body = CreateInvoiceRequest.parse(req.body);
    const amount = BigInt(body.amountBase);
    if (amount <= 0n || amount > MAX_AMOUNT) return fail(res, 400, 'BAD_AMOUNT', 'Amount must be between 1 and 10,000,000,000 base units');

    const recipientId = res.locals.recipientId as string;
    const { data: me, error } = await db.from('recipients').select('wallet_pubkey, handle').eq('id', recipientId).single();
    if (error) throw error;
    if (!me.handle) return fail(res, 400, 'HANDLE_REQUIRED', 'Set a handle first');

    const { data: rules, error: e1 } = await db.from('rules').select('id, version, onchain_pda')
      .eq('recipient_id', recipientId).order('version', { ascending: false }).limit(1);
    if (e1) throw e1;
    if (!rules?.length) return fail(res, 400, 'NO_RULE', 'Register a split rule first');
    const rule = rules[0];

    const invoiceIdHex = randomBytes(16).toString('hex');
    const expiresAt = new Date(Date.now() + body.expiresInSeconds * 1000);
    const created = await chain.createInvoice({
      owner: me.wallet_pubkey, ruleVersion: rule.version, rulePda: rule.onchain_pda,
      invoiceIdHex, amountBase: amount, expiresAt,
    });

    const { data: inv, error: e2 } = await db.from('invoices').insert({
      recipient_id: recipientId, rule_id: rule.id, invoice_id_hex: invoiceIdHex,
      onchain_pda: created.invoicePda, vault_ata: created.vaultAta, mint: created.mint,
      amount_base: body.amountBase, memo: body.memo ?? null, expires_at: expiresAt.toISOString(),
    }).select('*').single();
    if (e2) throw e2;

    res.status(201).json(toInvoice(inv, me.handle, rule.version));
  } catch (e) { next(e); }
});

invoicesRouter.get('/invoices', requireAuth, async (_req, res, next) => {
  try {
    const recipientId = res.locals.recipientId as string;
    const { data: me, error } = await db.from('recipients').select('handle').eq('id', recipientId).single();
    if (error) throw error;
    const { data, error: e1 } = await db.from('invoices').select('*, rules(version)')
      .eq('recipient_id', recipientId).order('created_at', { ascending: false }).limit(100);
    if (e1) throw e1;
    res.json((data ?? []).map((i: any) => toInvoice(i, me.handle ?? '', i.rules?.version ?? 0)));
  } catch (e) { next(e); }
});

// Public: anyone with the unguessable invoice id can see a receipt.
receiptRouter.get('/invoices/:id/receipt', async (req, res, next) => {
  try {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 404, 'NOT_FOUND', 'Receipt not found');

    const { data: inv, error } = await db.from('invoices').select('id, status, amount_base').eq('id', id.data).maybeSingle();
    if (error) throw error;
    if (!inv) return fail(res, 404, 'NOT_FOUND', 'Receipt not found');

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
