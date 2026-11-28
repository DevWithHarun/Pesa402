import { Router } from 'express';
import type { Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { db } from '../db.js';
import { config } from '../config.js';
import { chain } from '../chain/index.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { BaseUnits, Handle } from '../contract.js';

export const agentRouter = Router();

const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });

const MAX_AMOUNT = 10_000n * 1_000_000n;

// Recipient opts in to agent payments and sets a maximum per invoice.
const Settings = z.object({ accepts: z.boolean(), maxBase: BaseUnits.optional() });
agentRouter.put('/me/agent-settings', requireAuth, async (req, res, next) => {
  try {
    const s = Settings.parse(req.body);
    const patch: Record<string, unknown> = { accepts_agent_payments: s.accepts };
    if (s.maxBase !== undefined) {
      if (BigInt(s.maxBase) <= 0n || BigInt(s.maxBase) > MAX_AMOUNT) return fail(res, 400, 'BAD_AMOUNT', 'Maximum out of range');
      patch.agent_max_base = s.maxBase;
    }
    const { data, error } = await db.from('recipients').update(patch)
      .eq('id', res.locals.recipientId).select('accepts_agent_payments, agent_max_base').single();
    if (error) throw error;
    res.json({ accepts: data.accepts_agent_payments, maxBase: String(data.agent_max_base) });
  } catch (e) { next(e); }
});

// An agent creates an invoice for a recipient who opted in.
const AgentInvoice = z.object({
  handle: Handle,
  amountBase: BaseUnits,
  memo: z.string().max(140).optional(),
  expiresInSeconds: z.number().int().min(60).max(86400).default(900),
});

agentRouter.post('/agent/invoices', async (req, res, next) => {
  try {
    const key = req.header('x-agent-key') ?? '';
    if (!key) return fail(res, 401, 'UNAUTHORIZED', 'Missing agent key');
    const keyHash = createHash('sha256').update(key).digest('hex');

    const { data: agent, error } = await db.from('agent_keys')
      .select('id, max_per_payment_base').eq('key_hash', keyHash).is('revoked_at', null).maybeSingle();
    if (error) throw error;
    if (!agent) return fail(res, 401, 'UNAUTHORIZED', 'Invalid agent key');

    const body = AgentInvoice.parse(req.body);
    const amount = BigInt(body.amountBase);

    const { data: rec, error: e1 } = await db.from('recipients')
      .select('id, wallet_pubkey, handle, accepts_agent_payments, agent_max_base')
      .eq('handle', body.handle).maybeSingle();
    if (e1) throw e1;
    if (!rec || !rec.accepts_agent_payments) {
      return fail(res, 404, 'NOT_FOUND', 'Recipient not found or not accepting agent payments');
    }

    const agentCap = BigInt(String(agent.max_per_payment_base));
    const recipientCap = BigInt(String(rec.agent_max_base));
    const cap = agentCap < recipientCap ? agentCap : recipientCap;
    if (amount <= 0n || amount > cap) {
      return fail(res, 400, 'OVER_LIMIT', 'Amount must be between 1 and ' + cap.toString() + ' base units');
    }

    const { data: rules, error: e2 } = await db.from('rules').select('id, version, onchain_pda')
      .eq('recipient_id', rec.id).order('version', { ascending: false }).limit(1);
    if (e2) throw e2;
    if (!rules?.length) return fail(res, 400, 'NO_RULE', 'Recipient has no split rule yet');
    const rule = rules[0];

    const invoiceIdHex = randomBytes(16).toString('hex');
    const expiresAt = new Date(Date.now() + body.expiresInSeconds * 1000);
    const created = await chain.createInvoice({
      owner: rec.wallet_pubkey, ruleVersion: rule.version, rulePda: rule.onchain_pda,
      invoiceIdHex, amountBase: amount, expiresAt,
    });

    const { data: inv, error: e3 } = await db.from('invoices').insert({
      recipient_id: rec.id, rule_id: rule.id, invoice_id_hex: invoiceIdHex,
      onchain_pda: created.invoicePda, vault_ata: created.vaultAta, mint: created.mint,
      amount_base: body.amountBase, memo: body.memo ?? null, expires_at: expiresAt.toISOString(),
    }).select('id, status, amount_base, expires_at').single();
    if (e3) throw e3;

    res.status(201).json({
      id: inv.id,
      link: `${config.PUBLIC_URL}/pay/@${rec.handle}/${inv.id}`,
      status: inv.status,
      amountBase: String(inv.amount_base),
      expiresAt: inv.expires_at,
    });
  } catch (e) { next(e); }
});
