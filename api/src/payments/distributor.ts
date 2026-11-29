import { db } from '../db.js';
import { chain } from '../chain/index.js';
import { createPayout } from '../payouts/service.js';

type Amount = { destinationId: string; amountBase: string };

async function finalizePayoutAndPayment(
  invoiceId: string,
  paymentId: string,
  amounts: Amount[],
  shieldedStatus: 'none' | 'pending_per' | 'completed',
  commitmentLevel: 'confirmed' | 'finalized',
) {
  const onchainStatus = shieldedStatus === 'completed' || shieldedStatus === 'none'
    ? 'completed'
    : 'distributed_l1';

  const r1 = await db
    .from('invoices')
    .update({ status: 'paid', onchain_status: onchainStatus })
    .eq('id', invoiceId)
    .in('status', ['open', 'paid']);
  if (r1.error) throw r1.error;

  // Only create fiat payout rows once L1 distribution reached finalized commitment (R15)
  if (commitmentLevel === 'finalized' || chain.mode === 'mock') {
    const ids = amounts.filter(a => BigInt(a.amountBase) > 0n).map(a => a.destinationId);
    if (ids.length) {
      const { data: dests, error } = await db
        .from('destinations')
        .select('id, kind')
        .in('id', ids);
      if (error) throw error;
      for (const d of dests ?? []) {
        if (d.kind === 'mobile_money') {
          await createPayout(invoiceId, d.id);
        }
      }
    }
  }

  if (
    (commitmentLevel === 'finalized' || chain.mode === 'mock') &&
    shieldedStatus !== 'pending_per'
  ) {
    const r2 = await db
      .from('payments')
      .update({ finalized_at: new Date().toISOString(), lease_until: null })
      .eq('id', paymentId);
    if (r2.error) throw r2.error;
  }
}

async function claimBatch(workerId: string, limit = 20): Promise<any[]> {
  try {
    const { data: claimed, error: rpcErr } = await db.rpc('claim_payment_batch', {
      p_worker_id: workerId,
      p_limit: limit,
    });
    if (!rpcErr && Array.isArray(claimed) && claimed.length > 0) {
      const ids = claimed.map((c: any) => c.id);
      const { data, error } = await db
        .from('payments')
        .select(
          'id, invoice_id, retry_count, invoices(id, amount_base, onchain_pda, vault_ata, rule_id, rules(onchain_pda, private_rule_pda, offramp_bps, shielded_bps, offramp_is_residual))',
        )
        .in('id', ids);
      if (error) throw error;
      return data ?? [];
    }
  } catch {
    // Fallback when running against mock/test adapters without RPC support
  }

  const nowIso = new Date().toISOString();
  const { data, error } = await db
    .from('payments')
    .select(
      'id, invoice_id, retry_count, invoices(id, amount_base, onchain_pda, vault_ata, rule_id, rules(onchain_pda, private_rule_pda, offramp_bps, shielded_bps, offramp_is_residual))',
    )
    .eq('settle_status', 'settled')
    .is('finalized_at', null)
    .or(`next_retry_at.is.null,next_retry_at.lte.${nowIso}`)
    .or(`lease_until.is.null,lease_until.lt.${nowIso}`)
    .limit(limit);
  if (error) throw error;
  return data ?? [];
}

export async function distributeTick(workerId = `api-${process.pid}`) {
  const rows = await claimBatch(workerId, 20);
  let done = 0;

  for (const p of rows as any[]) {
    try {
      const inv = p.invoices;
      if (!inv) continue;

      const { data: existing, error: e0 } = await db
        .from('distributions')
        .select('tx_signature, per_tx_signature, shielded_status, amounts')
        .eq('invoice_id', inv.id)
        .maybeSingle();
      if (e0) throw e0;

      if (existing && existing.shielded_status !== 'pending_per') {
        const invState = await chain.getInvoiceState(inv.onchain_pda, inv.vault_ata);
        const commitmentLevel =
          chain.mode === 'mock' ||
          invState.state === 'distributed_l1' ||
          invState.state === 'completed'
            ? 'finalized'
            : 'confirmed';
        await finalizePayoutAndPayment(
          inv.id,
          p.id,
          existing.amounts as Amount[],
          (existing.shielded_status as 'none' | 'pending_per' | 'completed') ?? 'none',
          commitmentLevel,
        );
        done++;
        continue;
      }

      if (!existing) {
        const invState = await chain.getInvoiceState(inv.onchain_pda, inv.vault_ata);
        const alreadyOnchain =
          invState.state === 'distributed_l1' || invState.state === 'completed';
        if (!alreadyOnchain && invState.vaultBalance < BigInt(inv.amount_base)) {
          continue; // not funded yet
        }
      }

      const { data: shares, error: e1 } = await db
        .from('rule_shares')
        .select('destination_id, position, bps, is_residual, is_shielded_residual, destinations(kind, wallet_pubkey, token_account)')
        .eq('rule_id', inv.rule_id)
        .order('position', { ascending: true });
      if (e1) throw e1;
      const list = (shares ?? []) as any[];

      const rule = inv.rules ?? {};
      const offrampShares = list.filter(s => s.destinations?.kind === 'mobile_money');
      const privateShares = list.filter(s => s.destinations?.kind !== 'mobile_money');
      const offrampBps =
        rule.offramp_bps ?? offrampShares.reduce((sum, s) => sum + s.bps, 0);
      const shieldedBps =
        rule.shielded_bps ?? privateShares.reduce((sum, s) => sum + s.bps, 0);
      const offrampIsResidual =
        rule.offramp_is_residual ?? offrampShares.some(s => s.is_residual);

      const result = await chain.distribute({
        invoiceId: inv.id,
        invoicePda: inv.onchain_pda,
        rulePda: rule.onchain_pda,
        privateRulePda: rule.private_rule_pda ?? null,
        vaultAta: inv.vault_ata,
        amountBase: BigInt(inv.amount_base),
        offrampBps,
        shieldedBps,
        offrampIsResidual,
        shares: list.map(s => ({
          destinationId: s.destination_id,
          kind: s.destinations?.kind ?? 'shared',
          walletAddress: s.destinations?.wallet_pubkey ?? null,
          tokenAccount: s.destinations?.token_account,
          bps: s.bps,
          isResidual: s.is_residual,
          isShieldedResidual: !!s.is_shielded_residual,
        })),
      });

      const amounts: Amount[] = list.map((s, i) => ({
        destinationId: s.destination_id,
        amountBase: result.amounts[i].toString(),
      }));
      let offrampAmountBase = 0n;
      let shieldedAmountBase = 0n;
      for (let i = 0; i < list.length; i++) {
        if (list[i].destinations?.kind === 'mobile_money') {
          offrampAmountBase += result.amounts[i];
        } else {
          shieldedAmountBase += result.amounts[i];
        }
      }

      const { error: e2 } = await db.from('distributions').upsert(
        {
          invoice_id: inv.id,
          tx_signature: result.signature,
          per_tx_signature: result.perSignature,
          shielded_status: result.shieldedStatus,
          offramp_amount_base: offrampAmountBase.toString(),
          shielded_amount_base: shieldedAmountBase.toString(),
          amounts,
          finalized_at: result.commitmentLevel === 'finalized' ? new Date().toISOString() : null,
        },
        { onConflict: 'invoice_id' },
      );
      if (e2) throw e2;

      if (result.shieldedStatus === 'completed' && chain.mode === 'devnet') {
        await chain.closeShieldTicket({ invoicePda: inv.onchain_pda }).catch(() => {});
      }

      await finalizePayoutAndPayment(
        inv.id,
        p.id,
        amounts,
        result.shieldedStatus,
        result.commitmentLevel,
      );
      console.log(`invoice ${inv.id.slice(0, 8)}: distributed (${result.signature})`);
      done++;
    } catch (e: any) {
      const attempts = Number(p.retry_count ?? 0) + 1;
      const backoffSec = Math.min(300, Math.pow(2, Math.min(attempts, 8)) * 2);
      const nextRetry = new Date(Date.now() + backoffSec * 1000).toISOString();
      try {
        await db
          .from('payments')
          .update({
            retry_count: attempts, // payments has retry_count (no attempts/last_error columns)
            next_retry_at: nextRetry,
            lease_until: null,
          })
          .eq('id', p.id);
      } catch {
        // ignore backoff update errors
      }
      console.error('distribute error', p.id, e);
    }
  }
  return done;
}
