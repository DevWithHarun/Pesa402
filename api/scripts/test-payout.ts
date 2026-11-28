import { randomBytes } from 'node:crypto';
import { db } from '../src/db.js';
import { encryptToBytea } from '../src/crypto.js';
import { createPayout, tick } from '../src/payouts/service.js';

const must = <T>(r: { data: T | null; error: any }): T => { if (r.error) throw r.error; return r.data as T; };
const hex = () => randomBytes(16).toString('hex');

const rec: any = must(await db.from('recipients').insert({ wallet_pubkey: 'test_' + hex() }).select('id').single());
const mk = async (label: string, msisdn: string) => must(await db.from('destinations').insert({
  recipient_id: rec.id, kind: 'mobile_money', label, token_account: hex(), payout_msisdn_enc: encryptToBytea(msisdn),
}).select('id').single()) as any;
const good = await mk('Works', '+256712345678');
const bad = await mk('Fails', '+256700000000');

const inv: any = must(await db.from('invoices').insert({
  recipient_id: rec.id, invoice_id_hex: hex(), onchain_pda: 'test', vault_ata: 'test', mint: 'test', amount_base: 10000000,
}).select('id').single());

must(await db.from('distributions').insert({
  invoice_id: inv.id, tx_signature: 'test_' + hex(),
  amounts: [{ destinationId: good.id, amountBase: '7000000' }, { destinationId: bad.id, amountBase: '1000000' }],
}).select('id').single());

await createPayout(inv.id, good.id);
await createPayout(inv.id, good.id); // duplicate on purpose
await createPayout(inv.id, bad.id);

const rows: any[] = must(await db.from('payouts').select('id').eq('invoice_id', inv.id));
console.log('payout rows (expect 2, not 3):', rows.length);

for (let i = 0; i < 12; i++) {
  await tick();
  const now: any[] = must(await db.from('payouts').select('destination_id, status').eq('invoice_id', inv.id));
  console.log('round', i, now.map(r => r.status).join(' | '));
  if (now.every(r => ['delivered', 'failed'].includes(r.status))) break;
  await new Promise(r => setTimeout(r, 1500));
}

const final: any[] = must(await db.from('payouts').select('status, provider_ref, error, quote').eq('invoice_id', inv.id));
console.log(JSON.stringify(final, null, 2));
