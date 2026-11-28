import { db } from '../db.js';
import { chain } from '../chain/index.js';

/**
 * Reconciles two out-of-band chain states back into `payments`:
 * 1. `settle_unknown` payments whose Kora/RPC broadcast status was ambiguous (`R4`).
 * 2. Direct SPL/program transfers into open invoice vaults that bypassed `GET /pay` (`R1`).
 */
export async function reconcileTick(): Promise<number> {
  let resolved = 0;

  // 1. Reconcile ambiguous settle_unknown payment claims
  const { data: unknownRows, error: uErr } = await db
    .from('payments')
    .select('id, invoice_id, x402_signature, created_at, invoices(id, onchain_pda, vault_ata, amount_base)')
    .eq('settle_status', 'settle_unknown')
    .limit(20);
  if (uErr) throw uErr;

  for (const row of (unknownRows ?? []) as any[]) {
    const inv = row.invoices;
    if (!inv) continue;
    try {
      const state = await chain.getInvoiceState(inv.onchain_pda, inv.vault_ata);
      const funded = state.vaultBalance >= BigInt(inv.amount_base);
      const alreadySplit = state.state === 'distributed_l1' || state.state === 'completed';

      if (funded || alreadySplit) {
        await db
          .from('payments')
          .update({
            settle_status: 'settled',
            payer_pubkey: state.payer ?? undefined,
            x402_signature: row.x402_signature.startsWith('pending_')
              ? `reconciled_${inv.id}`
              : row.x402_signature,
          })
          .eq('id', row.id)
          .eq('settle_status', 'settle_unknown');
        resolved += 1;
        continue;
      }

      const ageMs = Date.now() - new Date(row.created_at).getTime();
      if (ageMs > 120_000) {
        // Never funded on-chain after 2 minutes: release claim so payer can retry
        await db
          .from('payments')
          .delete()
          .eq('id', row.id)
          .eq('settle_status', 'settle_unknown');
      }
    } catch (e) {
      console.error('reconcile settle_unknown error', row.id, e);
    }
  }

  // 2. Discover direct transfers into created open invoice vaults (bypassing x402 /pay)
  if (chain.mode === 'mock') return resolved;

  const { data: openInvoices, error: oErr } = await db
    .from('invoices')
    .select('id, onchain_pda, vault_ata, amount_base')
    .eq('status', 'open')
    .eq('onchain_status', 'created')
    .limit(25);
  if (oErr) throw oErr;

  for (const inv of openInvoices ?? []) {
    try {
      const { data: existing } = await db
        .from('payments')
        .select('id')
        .eq('invoice_id', inv.id)
        .maybeSingle();
      if (existing) continue;

      const state = await chain.getInvoiceState(inv.onchain_pda, inv.vault_ata);
      if (
        state.vaultBalance >= BigInt(inv.amount_base) ||
        state.state === 'distributed_l1' ||
        state.state === 'completed'
      ) {
        const { error: insErr } = await db.from('payments').insert({
          invoice_id: inv.id,
          payer_pubkey: state.payer ?? null,
          x402_signature: `direct_${inv.id}`,
          settle_status: 'settled',
        });
        if (!insErr) resolved += 1;
      }
    } catch (e) {
      console.error('reconcile direct-transfer scan error', inv.id, e);
    }
  }

  return resolved;
}
