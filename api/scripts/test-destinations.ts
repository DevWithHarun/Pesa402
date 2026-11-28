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
  }).then(async r => ({ status: r.status, body: await r.json() }));

const n: any = (await call('POST', '/auth/nonce', { wallet })).body;
const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(n.message), kp.secretKey));
const token = ((await call('POST', '/auth/verify', { wallet, nonce: n.nonce, signature })).body as any).token;

const handle = 'test_' + Math.floor(Math.random() * 100000);
console.log('set handle:', await call('PUT', '/me/handle', { handle }, token));
console.log('add mobile money:', await call('POST', '/destinations', {
  kind: 'mobile_money', label: 'My M-Pesa', tokenAccount: bs58.encode(nacl.randomBytes(32)), payoutMsisdn: '+254712345678',
}, token));
console.log('add savings:', await call('POST', '/destinations', {
  kind: 'savings', label: 'Personal savings', tokenAccount: bs58.encode(nacl.randomBytes(32)),
}, token));
console.log('mobile money without phone (should fail):', await call('POST', '/destinations', {
  kind: 'mobile_money', label: 'Bad', tokenAccount: bs58.encode(nacl.randomBytes(32)),
}, token));
console.log('list:', await call('GET', '/destinations', undefined, token));
console.log('no token (should fail):', await call('GET', '/destinations'));
