import nacl from 'tweetnacl';
import bs58 from 'bs58';

const base = 'http://localhost:3001';
const kp = nacl.sign.keyPair();
const wallet = bs58.encode(kp.publicKey);

const post = (path: string, body: unknown) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(r => r.json());

const { nonce, message } = await post('/auth/nonce', { wallet });
const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(message), kp.secretKey));

const verified: any = await post('/auth/verify', { wallet, nonce, signature });
console.log('verify:', verified);

const me = await fetch(base + '/me', { headers: { authorization: 'Bearer ' + verified.token } }).then(r => r.json());
console.log('me:', me);

console.log('replay (should fail):', await post('/auth/verify', { wallet, nonce, signature }));
