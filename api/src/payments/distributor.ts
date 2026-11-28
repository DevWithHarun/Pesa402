import { db } from '../db.js';
import { chain } from '../chain/index.js';
import { createPayout } from '../payouts/service.js';

type Amount = { destinationId: string; amountBase: string };

async function finalize(invoiceId: string, paymentId: string, amounts: Amount[]) {
  const r1 = await db.from('invoices').update({ status: 'paid' }).eq('id', invoiceId).eq('status', 'open');
  if (r1.error) throw r1.error;

  // Only the mobile money share is cashed out. Savings and shared stay on chain as USDC.
  const ids = amounts.filter(a => BigInt(a.amountBase) > 0n).map(a => a.destinationId);
  if (ids.length) {
    const { data: dests, error } = await db.from('destinations').select('id, kind').in('id', ids);
    if (error) throw error;
    for (const d of dests ?? []) if (d.kind === 'mobile_money') await createPayout(invoiceId, d.id);
  }

  const r2 = await db.from('payments').update({ finalized_at: new Date().toISOString() }).eq('id', paymentId);
  if (r2.error) throw r2.error;
}

export async function distributeTick() {
  const { data, error } = await db.from('payments')
    .select('id, invoice_id, invoices(id, amount_base, onchain_pda, vault_ata, rule_id, rules(onchain_pda))')
    .is('finalized_at', null).limit(20);
  if (error) throw error;

  let done = 0;
  for (const p of (data ?? []) as any[]) {
    try {
      const inv = p.invoices;
      const { data: existing, error: e0 } = await db.from('distributions').select('amounts').eq('invoice_id', inv.id).maybeSingle();
      if (e0) throw e0;
      if (existing) { await finalize(inv.id, p.id, existing.amounts as Amount[]); done++; continue; }

      const balance = await chain.getVaultBalance(inv.vault_ata);
      if (balance < BigInt(inv.amount_base)) continue; // not funded yet

      const { data: shares, error: e1 } = await db.from('rule_shares')
        .select('destination_id, bps, is_residual, destinations(token_account)').eq('rule_id', inv.rule_id);
      if (e1) throw e1;
      const list = (shares ?? []) as any[];

      const result = await chain.distribute({
        invoicePda: inv.onchain_pda,
        rulePda: inv.rules.onchain_pda,
        vaultAta: inv.vault_ata,
        shares: list.map(s => ({ tokenAccount: s.destinations.token_account, bps: s.bps, isResidual: s.is_residual })),
      });
      const amounts: Amount[] = list.map((s, i) => ({ destinationId: s.destination_id, amountBase: result.amounts[i].toString() }));

      const { error: e2 } = await db.from('distributions').insert({
        invoice_id: inv.id, tx_signature: result.signature, amounts, finalized_at: new Date().toISOString(),
      });
      if (e2 && e2.code !== '23505') throw e2;

      await finalize(inv.id, p.id, amounts);
      console.log(`invoice ${inv.id.slice(0, 8)}: distributed (${result.signature})`);
      done++;
    } catch (e) {
      console.error('distribute error', p.id, e);
    }
  }
  return done;
}
