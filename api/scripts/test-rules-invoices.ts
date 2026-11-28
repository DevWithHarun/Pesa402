import nacl from 'tweetnacl';
import bs58 from 'bs58';

const base = 'http://localhost:3001';
const kp = nacl.sign.keyPair();
const wallet = bs58.encode(kp.publicKey);
const json = { 'content-type': 'application/json' };

const call = (method: string, path: string, body?: unknown, token?: string) =>
  fetch(base + path, {
    method,
    headers: token ? { ...json, authorization: 'Bearer ' + token } : json,
    body: body ? JSON.stringify(body) : undefined,
  }).then(async r => ({ status: r.status, body: await r.json() as any }));

const n = (await call('POST', '/auth/nonce', { wallet })).body;
const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(n.message), kp.secretKey));
const token = (await call('POST', '/auth/verify', { wallet, nonce: n.nonce, signature })).body.token;

console.log('handle:', (await call('PUT', '/me/handle', { handle: 'amina_' + Math.floor(Math.random() * 100000) }, token)).status);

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

console.log('invoice before any rule (should fail):', (await call('POST', '/invoices', { amountBase: '10000000' }, token)).body.error?.code);

console.log('bad total (should fail):', (await call('POST', '/rules/prepare', {
  shares: [{ destinationId: mm, bps: 7000, isResidual: true }, { destinationId: sv, bps: 2000, isResidual: false }],
}, token)).body.error?.code);

const prep = await call('POST', '/rules/prepare', {
  shares: [
    { destinationId: mm, bps: 7000, isResidual: true },
    { destinationId: sv, bps: 2000, isResidual: false },
    { destinationId: fam, bps: 1000, isResidual: false },
  ],
}, token);
console.log('prepare:', prep.status, 'version', prep.body.ruleVersion);

console.log('confirm:', (await call('POST', '/rules/confirm', { ruleVersion: prep.body.ruleVersion, signature: 'mock_signature' }, token)).body);
console.log('current rule:', JSON.stringify((await call('GET', '/rules/current', undefined, token)).body));

console.log('zero amount (should fail):', (await call('POST', '/invoices', { amountBase: '0' }, token)).body.error?.code);
const inv = await call('POST', '/invoices', { amountBase: '10000000', memo: 'Logo design' }, token);
console.log('invoice:', inv.status, inv.body);
console.log('receipt (public):', JSON.stringify((await call('GET', `/invoices/${inv.body.id}/receipt`)).body));
console.log('my invoices:', (await call('GET', '/invoices', undefined, token)).body.length);
