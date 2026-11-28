import { Router } from 'express';
import type { Response } from 'express';
import { db } from '../db.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { chain } from '../chain/index.js';
import type { RuleShareInput } from '../chain/types.js';
import { PrepareRuleRequest, ConfirmRuleRequest } from '../contract.js';

export const rulesRouter = Router();

const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });

rulesRouter.post('/rules/prepare', requireAuth, async (req, res, next) => {
  try {
    const { shares } = PrepareRuleRequest.parse(req.body);
    const recipientId = res.locals.recipientId as string;

    const total = shares.reduce((s, x) => s + x.bps, 0);
    if (total !== 10000) {
      return fail(res, 400, 'BPS_TOTAL', 'Shares must total 10000 basis points, got ' + total);
    }
    if (shares.filter(s => s.isResidual).length !== 1) {
      return fail(res, 400, 'RESIDUAL', 'Exactly one share must be the residual');
    }

    const ids = shares.map(s => s.destinationId);
    if (new Set(ids).size !== ids.length) {
      return fail(res, 400, 'DUPLICATE_DESTINATION', 'A destination appears twice');
    }

    const { data: dests, error } = await db
      .from('destinations')
      .select('id, kind, wallet_address, token_account')
      .eq('recipient_id', recipientId)
      .in('id', ids);
    if (error) throw error;
    if (!dests || dests.length !== ids.length) {
      return fail(res, 400, 'UNKNOWN_DESTINATION', 'A destination is not yours');
    }
    const destMap = new Map(dests.map(d => [d.id, d]));

    const mobileCount = shares.filter(s => destMap.get(s.destinationId)!.kind === 'mobile_money').length;
    if (mobileCount > 1) {
      return fail(
        res,
        400,
        'MULTIPLE_MOBILE_MONEY',
        'At most one mobile_money destination is allowed per split rule',
      );
    }

    // Choose Tier-2 shielded residual share when private shares exist
    const privateItems = shares
      .map((s, position) => ({ s, position, dest: destMap.get(s.destinationId)! }))
      .filter(x => x.dest.kind !== 'mobile_money');

    let shieldedResidualDestId: string | null = null;
    if (privateItems.length > 0) {
      const explicitPrivate = privateItems.find(x => x.s.isResidual);
      if (explicitPrivate) {
        shieldedResidualDestId = explicitPrivate.s.destinationId;
      } else {
        const largestPrivate = privateItems.reduce((best, cur) =>
          cur.s.bps > best.s.bps ? cur : best,
        );
        shieldedResidualDestId = largestPrivate.s.destinationId;
      }
    }

    const ruleInputs: RuleShareInput[] = shares.map(s => {
      const dest = destMap.get(s.destinationId)!;
      return {
        destinationId: s.destinationId,
        kind: dest.kind,
        walletAddress: dest.wallet_address ?? null,
        tokenAccount: dest.token_account,
        bps: s.bps,
        isResidual: s.isResidual,
        isShieldedResidual: dest.kind !== 'mobile_money' && s.destinationId === shieldedResidualDestId,
      };
    });

    const { data: me, error: e1 } = await db
      .from('recipients')
      .select('wallet_pubkey')
      .eq('id', recipientId)
      .single();
    if (e1) throw e1;

    const { data: latest, error: e2 } = await db
      .from('rules')
      .select('version')
      .eq('recipient_id', recipientId)
      .order('version', { ascending: false })
      .limit(1);
    if (e2) throw e2;
    const startingVersion = (latest?.[0]?.version ?? 0) + 1;

    const built = await chain.buildRegisterRuleTx({
      owner: me.wallet_pubkey,
      version: startingVersion,
      shares: ruleInputs,
    });

    const storedShares = ruleInputs.map((s, position) => ({
      destinationId: s.destinationId,
      kind: s.kind,
      walletAddress: s.walletAddress,
      tokenAccount: s.tokenAccount,
      bps: s.bps,
      isResidual: s.isResidual,
      isShieldedResidual: s.isShieldedResidual,
      position,
    }));

    await db.from('pending_rules').delete().eq('recipient_id', recipientId);
    const { error: e3 } = await db.from('pending_rules').insert({
      recipient_id: recipientId,
      version: built.ruleVersion,
      rule_pda: built.rulePda,
      private_rule_pda: built.privateRulePda,
      offramp_bps: built.offrampBps,
      shielded_bps: built.shieldedBps,
      offramp_is_residual: built.offrampIsResidual,
      salt_hex: built.saltHex,
      commitment_hex: built.commitmentHex,
      shares: storedShares,
      unsigned_tx: built.baseUnsignedTx,
      per_unsigned_tx: built.perUnsignedTx,
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    if (e3) throw e3;

    res.json({
      ruleVersion: built.ruleVersion,
      unsignedTx: built.baseUnsignedTx,
      baseUnsignedTx: built.baseUnsignedTx,
      perUnsignedTx: built.perUnsignedTx,
      teeValidator: built.teeValidator,
      saltHex: built.saltHex,
      commitmentHex: built.commitmentHex,
    });
  } catch (e) {
    next(e);
  }
});

rulesRouter.post('/rules/confirm', requireAuth, async (req, res, next) => {
  try {
    const { ruleVersion, signature, perSignature } = ConfirmRuleRequest.parse(req.body);
    const recipientId = res.locals.recipientId as string;

    const { data: pending, error } = await db
      .from('pending_rules')
      .select('*')
      .eq('recipient_id', recipientId)
      .eq('version', ruleVersion)
      .maybeSingle();
    if (error) throw error;
    if (!pending || new Date(pending.expires_at) < new Date()) {
      return fail(res, 404, 'NO_PENDING_RULE', 'No pending rule for that version, or it expired. Prepare again.');
    }

    const { data: me, error: meErr } = await db
      .from('recipients')
      .select('wallet_pubkey')
      .eq('id', recipientId)
      .single();
    if (meErr) throw meErr;

    const pendingShares = (pending.shares as any[]) ?? [];
    let confirmed: { perConfigured: boolean };
    try {
      confirmed = await chain.confirmRegisterRule({
        owner: me.wallet_pubkey,
        version: ruleVersion,
        rulePda: pending.rule_pda,
        privateRulePda: pending.private_rule_pda ?? null,
        signature,
        perSignature,
        expectedCommitmentHex: pending.commitment_hex ?? '0'.repeat(64),
        shares: pendingShares,
      });
    } catch (e: any) {
      return fail(res, 400, 'CHAIN_NOT_CONFIRMED', e?.message ?? 'Transaction not confirmed');
    }

    const { data: rule, error: e1 } = await db
      .from('rules')
      .insert({
        recipient_id: recipientId,
        version: ruleVersion,
        onchain_pda: pending.rule_pda,
        private_rule_pda: pending.private_rule_pda ?? null,
        offramp_bps: pending.offramp_bps ?? 0,
        shielded_bps: pending.shielded_bps ?? 10000,
        offramp_is_residual: pending.offramp_is_residual ?? false,
        commitment_hex: pending.commitment_hex ?? null,
        per_configured: confirmed.perConfigured,
        tx_signature: signature,
        per_tx_signature: perSignature ?? null,
      })
      .select('id')
      .single();
    if (e1) {
      if (e1.code === '23505') return fail(res, 409, 'RULE_EXISTS', 'This rule version is already registered');
      throw e1;
    }

    const rows = pendingShares.map((s, idx) => ({
      rule_id: rule.id,
      destination_id: s.destinationId,
      position: s.position ?? idx,
      bps: s.bps,
      is_residual: s.isResidual,
      is_shielded_residual: !!s.isShieldedResidual,
    }));
    const { error: e2 } = await db.from('rule_shares').insert(rows);
    if (e2) throw e2;

    await db.from('pending_rules').delete().eq('recipient_id', recipientId);
    res.json({ ok: true, ruleVersion, perConfigured: confirmed.perConfigured });
  } catch (e) {
    next(e);
  }
});

rulesRouter.get('/rules/current', requireAuth, async (_req, res, next) => {
  try {
    const { data, error } = await db
      .from('rules')
      .select(
        'id, version, onchain_pda, private_rule_pda, offramp_bps, shielded_bps, per_configured, rule_shares(position, bps, is_residual, is_shielded_residual, destination_id, destinations(label, kind))',
      )
      .eq('recipient_id', res.locals.recipientId)
      .order('version', { ascending: false })
      .limit(1);
    if (error) throw error;
    if (!data?.length) return fail(res, 404, 'NO_RULE', 'No rule registered yet');
    const r: any = data[0];
    const shares = [...(r.rule_shares ?? [])].sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0));
    res.json({
      version: r.version,
      onchainPda: r.onchain_pda,
      privateRulePda: r.private_rule_pda ?? null,
      offrampBps: r.offramp_bps ?? 0,
      shieldedBps: r.shielded_bps ?? 0,
      perConfigured: !!r.per_configured,
      shares: shares.map((s: any) => ({
        destinationId: s.destination_id,
        bps: s.bps,
        isResidual: s.is_residual,
        isShieldedResidual: !!s.is_shielded_residual,
        label: s.destinations?.label,
        kind: s.destinations?.kind,
      })),
    });
  } catch (e) {
    next(e);
  }
});
