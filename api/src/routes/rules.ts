import { Router } from 'express';
import type { Response } from 'express';
import { db } from '../db.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { chain } from '../chain/index.js';
import { PrepareRuleRequest, ConfirmRuleRequest } from '../contract.js';

export const rulesRouter = Router();

const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });

rulesRouter.post('/rules/prepare', requireAuth, async (req, res, next) => {
  try {
    const { shares } = PrepareRuleRequest.parse(req.body);
    const recipientId = res.locals.recipientId as string;

    const total = shares.reduce((s, x) => s + x.bps, 0);
    if (total !== 10000) return fail(res, 400, 'BPS_TOTAL', 'Shares must total 10000 basis points, got ' + total);
    if (shares.filter(s => s.isResidual).length !== 1) return fail(res, 400, 'RESIDUAL', 'Exactly one share must be the residual');

    const ids = shares.map(s => s.destinationId);
    if (new Set(ids).size !== ids.length) return fail(res, 400, 'DUPLICATE_DESTINATION', 'A destination appears twice');

    const { data: dests, error } = await db.from('destinations')
      .select('id, token_account').eq('recipient_id', recipientId).in('id', ids);
    if (error) throw error;
    if (!dests || dests.length !== ids.length) return fail(res, 400, 'UNKNOWN_DESTINATION', 'A destination is not yours');
    const accounts = new Map(dests.map(d => [d.id, d.token_account]));

    const { data: me, error: e1 } = await db.from('recipients').select('wallet_pubkey').eq('id', recipientId).single();
    if (e1) throw e1;
    const { data: latest, error: e2 } = await db.from('rules').select('version')
      .eq('recipient_id', recipientId).order('version', { ascending: false }).limit(1);
    if (e2) throw e2;
    const version = (latest?.[0]?.version ?? 0) + 1;

    const { unsignedTx, rulePda } = await chain.buildRegisterRuleTx({
      owner: me.wallet_pubkey,
      version,
      shares: shares.map(s => ({ tokenAccount: accounts.get(s.destinationId)!, bps: s.bps, isResidual: s.isResidual })),
    });

    await db.from('pending_rules').delete().eq('recipient_id', recipientId);
    const { error: e3 } = await db.from('pending_rules').insert({
      recipient_id: recipientId, version, rule_pda: rulePda, shares, unsigned_tx: unsignedTx,
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    if (e3) throw e3;

    res.json({ ruleVersion: version, unsignedTx });
  } catch (e) { next(e); }
});

rulesRouter.post('/rules/confirm', requireAuth, async (req, res, next) => {
  try {
    const { ruleVersion, signature } = ConfirmRuleRequest.parse(req.body);
    const recipientId = res.locals.recipientId as string;

    const { data: pending, error } = await db.from('pending_rules').select('*')
      .eq('recipient_id', recipientId).eq('version', ruleVersion).maybeSingle();
    if (error) throw error;
    if (!pending || new Date(pending.expires_at) < new Date()) {
      return fail(res, 404, 'NO_PENDING_RULE', 'No pending rule for that version, or it expired. Prepare again.');
    }

    try {
      await chain.confirmRegisterRule({ signature, rulePda: pending.rule_pda });
    } catch (e: any) {
      return fail(res, 400, 'CHAIN_NOT_CONFIRMED', e?.message ?? 'Transaction not confirmed');
    }

    const { data: rule, error: e1 } = await db.from('rules').insert({
      recipient_id: recipientId, version: ruleVersion, onchain_pda: pending.rule_pda, tx_signature: signature,
    }).select('id').single();
    if (e1) {
      if (e1.code === '23505') return fail(res, 409, 'RULE_EXISTS', 'This rule version is already registered');
      throw e1;
    }

    const rows = (pending.shares as any[]).map(s => ({
      rule_id: rule.id, destination_id: s.destinationId, bps: s.bps, is_residual: s.isResidual,
    }));
    const { error: e2 } = await db.from('rule_shares').insert(rows);
    if (e2) throw e2;

    await db.from('pending_rules').delete().eq('recipient_id', recipientId);
    res.json({ ok: true, ruleVersion });
  } catch (e) { next(e); }
});

rulesRouter.get('/rules/current', requireAuth, async (_req, res, next) => {
  try {
    const { data, error } = await db.from('rules')
      .select('id, version, onchain_pda, rule_shares(bps, is_residual, destination_id, destinations(label, kind))')
      .eq('recipient_id', res.locals.recipientId).order('version', { ascending: false }).limit(1);
    if (error) throw error;
    if (!data?.length) return fail(res, 404, 'NO_RULE', 'No rule registered yet');
    const r: any = data[0];
    res.json({
      version: r.version,
      onchainPda: r.onchain_pda,
      shares: r.rule_shares.map((s: any) => ({
        destinationId: s.destination_id, bps: s.bps, isResidual: s.is_residual,
        label: s.destinations?.label, kind: s.destinations?.kind,
      })),
    });
  } catch (e) { next(e); }
});
