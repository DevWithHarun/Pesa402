import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { SignJWT } from 'jose';
import { config } from './config.js';
import { db } from './db.js';
import { NonceRequest, VerifyRequest } from './contract.js';

export const authRouter = Router();

const fail = (code: string, message: string) => ({ error: { code, message } });

function decode(value: string): Uint8Array | null {
  try { return bs58.decode(value); } catch { return null; }
}

authRouter.post('/auth/nonce', async (req, res, next) => {
  try {
    const { wallet } = NonceRequest.parse(req.body);
    if (decode(wallet)?.length !== 32) return res.status(400).json(fail('BAD_WALLET', 'Invalid wallet address'));

    const nonce = randomBytes(16).toString('hex');
    const issued = new Date();
    const expires = new Date(issued.getTime() + 5 * 60 * 1000);
    const message = `Sign in to Pesa402\nWallet: ${wallet}\nNonce: ${nonce}\nIssued: ${issued.toISOString()}`;

    const { error } = await db.from('auth_nonces').insert({
      nonce, wallet_pubkey: wallet, message, expires_at: expires.toISOString(),
    });
    if (error) throw error;
    res.json({ nonce, message });
  } catch (e) { next(e); }
});

authRouter.post('/auth/verify', async (req, res, next) => {
  try {
    const { wallet, nonce, signature } = VerifyRequest.parse(req.body);

    const { data: row, error } = await db.from('auth_nonces').select('*')
      .eq('nonce', nonce).eq('wallet_pubkey', wallet).is('used_at', null).maybeSingle();
    if (error) throw error;
    if (!row || new Date(row.expires_at) < new Date()) {
      return res.status(401).json(fail('INVALID_NONCE', 'Nonce is invalid or expired'));
    }

    const sig = decode(signature);
    const pub = decode(wallet);
    const ok = !!sig && !!pub && nacl.sign.detached.verify(new TextEncoder().encode(row.message), sig, pub);
    if (!ok) return res.status(401).json(fail('BAD_SIGNATURE', 'Signature does not match'));

    // single use: only one request can flip used_at
    const { data: used, error: e1 } = await db.from('auth_nonces')
      .update({ used_at: new Date().toISOString() }).eq('nonce', nonce).is('used_at', null).select('nonce');
    if (e1) throw e1;
    if (!used?.length) return res.status(401).json(fail('INVALID_NONCE', 'Nonce already used'));

    const { data: rec, error: e2 } = await db.from('recipients')
      .upsert({ wallet_pubkey: wallet }, { onConflict: 'wallet_pubkey' })
      .select('id, wallet_pubkey, handle').single();
    if (e2) throw e2;

    const token = await new SignJWT({ wallet })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(rec.id)
      .setIssuedAt()
      .setExpirationTime('7d')
      .sign(new TextEncoder().encode(config.JWT_SECRET));

    res.json({ token, recipient: { id: rec.id, wallet: rec.wallet_pubkey, handle: rec.handle } });
  } catch (e) { next(e); }
});
