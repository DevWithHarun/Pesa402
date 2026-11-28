import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { tick } from '../src/payouts/service.js';
import { distributeTick } from '../src/payments/distributor.js';

const base = 'http://localhost:3001';
const kp = nacl.sign.keyPair();
const wallet = bs58.encode(kp.publicKey);
const json = { 'content-type': 'application/json' };

const call = (method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method,
    headers: { ...json, ...headers, ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async r => ({ status: r.status, body: await r.json() as any }));

const n = (await call('POST', '/auth/nonce', { wallet })).body;
const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(n.message), kp.secretKey));
const token = (await call('POST', '/auth/verify', { wallet, nonce: n.nonce, signature })).body.token;
await call('PUT', '/me/handle', { handle: 'amina_' + Math.floor(Math.random() * 100000) }, token);

const mk = async (kind: string, label: string, extra: object = {}) =>
  (await call('POST', '/destinations', {
    kind,
    label,
    ...(kind === 'mobile_money' ? {} : { walletAddress: bs58.encode(nacl.randomBytes(32)) }),
    ...extra,
  }, token)).body.id as string;
const mm = await mk('mobile_money', 'M-Pesa', { payoutMsisdn: '+254712345678' });
const sv = await mk('savings', 'Savings');
const fam = await mk('shared', 'Family');

const prep = await call('POST', '/rules/prepare', { shares: [
  { destinationId: mm, bps: 7000, isResidual: true },
  { destinationId: sv, bps: 2000, isResidual: false },
  { destinationId: fam, bps: 1000, isResidual: false },
] }, token);
await call('POST', '/rules/confirm', { ruleVersion: prep.body.ruleVersion, signature: 'mock_signature' }, token);

const mkInvoice = async () => (await call('POST', '/invoices', { amountBase: '10000000', memo: 'Logo design' }, token)).body;
const header = (req: any, amountBase: string) => Buffer.from(JSON.stringify({
  x402Version: 1, scheme: 'exact', network: req.network,
  payload: { mock: true, payer: bs58.encode(nacl.randomBytes(32)), payTo: req.payTo, amountBase },
})).toString('base64');

// 1. Underpayment must fail
const inv0 = await mkInvoice();
const path0 = new URL(inv0.link).pathname;
const t0 = await call('GET', path0);
console.log('1. no payment header:', t0.status, '| asks for', t0.body.accepts?.[0]?.maxAmountRequired, 'to', t0.body.accepts?.[0]?.payTo?.slice(0, 8) + '...');
const under = await call('GET', path0, undefined, undefined, { 'X-PAYMENT': header(t0.body.accepts[0], '5') });
console.log('2. underpay (should be 402):', under.status, under.body.error);

// 3. Real flow
const inv = await mkInvoice();
const path = new URL(inv.link).pathname;
const req = (await call('GET', path)).body.accepts[0];
const paid = await call('GET', path, undefined, undefined, { 'X-PAYMENT': header(req, req.maxAmountRequired) });
console.log('3. pay:', paid.status, paid.body.transaction);
const again = await call('GET', path, undefined, undefined, { 'X-PAYMENT': header(req, req.maxAmountRequired) });
console.log('4. pay again (should be 409):', again.status, again.body.error?.code);

for (let i = 0; i < 15; i++) {
  await distributeTick();
  await tick();
  const r = (await call('GET', `/invoices/${inv.id}/receipt`)).body;
  console.log('round', i, '| invoice:', r.invoiceStatus, '| payouts:', r.payouts.map((p: any) => p.status).join(',') || 'none');
  if (r.payouts.length && r.payouts.every((p: any) => ['delivered', 'failed'].includes(p.status))) break;
  await new Promise(r => setTimeout(r, 1500));
}
console.log(JSON.stringify((await call('GET', `/invoices/${inv.id}/receipt`)).body, null, 2));
