import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { SignJWT, createRemoteJWKSet } from 'jose';
import { PrivyClient, verifyAccessToken } from '@privy-io/node';
import { config } from './config.js';
import { db } from './db.js';
import { NonceRequest, VerifyRequest } from './contract.js';

export const authRouter = Router();

const fail = (code: string, message: string) => ({ error: { code, message } });

function decode(value: string): Uint8Array | null {
  try { return bs58.decode(value); } catch { return null; }
}

export interface VerifiedPrivyIdentity {
  privyDid: string;
  walletPubkey: string;
}

export interface PrivyTokenVerifier {
  verify(accessToken: string): Promise<VerifiedPrivyIdentity | null>;
}

let cachedVerifier: PrivyTokenVerifier | null | undefined;
let overrideVerifier: PrivyTokenVerifier | null = null;

export function setPrivyTokenVerifierForTests(verifier: PrivyTokenVerifier | null) {
  overrideVerifier = verifier;
}

export function getPrivyTokenVerifier(): PrivyTokenVerifier | null {
  if (overrideVerifier) return overrideVerifier;
  if (cachedVerifier !== undefined) return cachedVerifier;
  if (!config.PRIVY_APP_ID) {
    cachedVerifier = null;
    return null;
  }
  if (!config.PRIVY_APP_SECRET) {
    cachedVerifier = createPublicPrivyVerifier(config.PRIVY_APP_ID);
    return cachedVerifier;
  }

  const appId = config.PRIVY_APP_ID;
  const appSecret = config.PRIVY_APP_SECRET;
  const privy = new PrivyClient({ appId, appSecret });
  const verificationKey = config.PRIVY_VERIFICATION_KEY
    ? config.PRIVY_VERIFICATION_KEY
    : createRemoteJWKSet(new URL(`https://auth.privy.io/api/v1/apps/${appId}/jwks.json`));

  cachedVerifier = {
    async verify(accessToken: string): Promise<VerifiedPrivyIdentity | null> {
      const claims = await verifyAccessToken({
        access_token: accessToken,
        app_id: appId,
        verification_key: verificationKey,
      });
      const user = await privy.users()._get(claims.user_id);
      const solWallet = user.linked_accounts.find(
        (acc: any) => acc.type === 'wallet' && acc.chain_type === 'solana' && typeof acc.address === 'string',
      ) as { address?: string } | undefined;
      if (!solWallet?.address) return null;
      return { privyDid: claims.user_id, walletPubkey: solWallet.address };
    },
  };
  return cachedVerifier;
}

/** Solana wallet from a Privy user's linked accounts. */
function solanaWalletOf(user: { linked_accounts?: any[] } | undefined): string | null {
  const wallet = user?.linked_accounts?.find(
    (acc: any) => acc.type === 'wallet' && acc.chain_type === 'solana' && typeof acc.address === 'string',
  );
  return wallet?.address ?? null;
}

/**
 * Verifier for deployments without PRIVY_APP_SECRET. The access token's signature, issuer, audience
 * (app ID) and expiry are checked against Privy's public JWKS for this app. The Solana wallet then
 * comes from Privy's own user endpoint, called with that same verified token (what the Privy
 * browser SDK does). Reasons for a rejection are logged; the token never is.
 */
function createPublicPrivyVerifier(appId: string): PrivyTokenVerifier {
  const verificationKey = config.PRIVY_VERIFICATION_KEY
    ? config.PRIVY_VERIFICATION_KEY
    : createRemoteJWKSet(new URL(`https://auth.privy.io/api/v1/apps/${appId}/jwks.json`));
  return {
    async verify(accessToken: string): Promise<VerifiedPrivyIdentity | null> {
      let userId: string;
      try {
        const claims = await verifyAccessToken({ access_token: accessToken, app_id: appId, verification_key: verificationKey });
        userId = claims.user_id;
      } catch (e: any) {
        console.warn('privy: access token rejected:', e?.code ?? e?.name ?? 'error', String(e?.message ?? '').slice(0, 160));
        return null;
      }
      const res = await fetch('https://auth.privy.io/api/v1/users/me', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'privy-app-id': appId,
          // Privy checks the caller against the app's allowed origins.
          Origin: (config.CORS_ORIGINS.split(',')[0] ?? '').trim(),
        },
      });
      if (!res.ok) {
        console.warn('privy: users/me failed', res.status, (await res.text()).slice(0, 200));
        return null;
      }
      const body = (await res.json()) as { user?: { linked_accounts?: any[] }; linked_accounts?: any[] };
      const wallet = solanaWalletOf(body.user ?? body);
      if (!wallet) {
        console.warn('privy: user', userId, 'has no Solana wallet yet');
        return null;
      }
      return { privyDid: userId, walletPubkey: wallet };
    },
  };
}

/**
 * Upserts a recipient by `privy_did` and pins `wallet_pubkey` on initial creation
 * so linking additional wallets in Privy never silently shifts PDA rule authority.
 */
export async function resolveOrCreatePrivyRecipient(identity: VerifiedPrivyIdentity) {
  const { data: byDid, error: e1 } = await db
    .from('recipients')
    .select('id, wallet_pubkey, handle, privy_did')
    .eq('privy_did', identity.privyDid)
    .maybeSingle();
  if (e1) throw e1;
  if (byDid) return byDid;

  const { data: byWallet, error: e2 } = await db
    .from('recipients')
    .select('id, wallet_pubkey, handle, privy_did')
    .eq('wallet_pubkey', identity.walletPubkey)
    .maybeSingle();
  if (e2) throw e2;
  if (byWallet) {
    if (!byWallet.privy_did) {
      const { data: updated, error: e3 } = await db
        .from('recipients')
        .update({ privy_did: identity.privyDid })
        .eq('id', byWallet.id)
        .select('id, wallet_pubkey, handle, privy_did')
        .single();
      if (e3) throw e3;
      return updated;
    }
    return byWallet;
  }

  const { data: inserted, error: e4 } = await db
    .from('recipients')
    .insert({
      privy_did: identity.privyDid,
      wallet_pubkey: identity.walletPubkey,
    })
    .select('id, wallet_pubkey, handle, privy_did')
    .single();
  if (e4) throw e4;
  return inserted;
}

export function buildSiwsMessage(wallet: string, nonce: string, issued: Date, expires: Date): string {
  return [
    `${config.SIWS_DOMAIN} wants you to sign in with your Solana account:`,
    wallet,
    '',
    'Sign in to Pesa402',
    '',
    `URI: ${config.SIWS_URI}`,
    `Chain ID: ${config.SOLANA_CLUSTER_CAIP2}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issued.toISOString()}`,
    `Expiration Time: ${expires.toISOString()}`,
  ].join('\n');
}

authRouter.post('/auth/nonce', async (req, res, next) => {
  try {
    const { wallet } = NonceRequest.parse(req.body);
    if (decode(wallet)?.length !== 32) return res.status(400).json(fail('BAD_WALLET', 'Invalid wallet address'));

    const nonce = randomBytes(16).toString('hex');
    const issued = new Date();
    const expires = new Date(issued.getTime() + 5 * 60 * 1000);
    const message = buildSiwsMessage(wallet, nonce, issued, expires);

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

    const { data: used, error: e1 } = await db.from('auth_nonces')
      .update({ used_at: new Date().toISOString() }).eq('nonce', nonce).is('used_at', null).select('nonce');
    if (e1) throw e1;
    if (!used?.length) return res.status(401).json(fail('INVALID_NONCE', 'Nonce already used'));

    const { data: rec, error: e2 } = await db.from('recipients')
      .upsert({ wallet_pubkey: wallet }, { onConflict: 'wallet_pubkey' })
      .select('id, wallet_pubkey, handle, privy_did').single();
    if (e2) throw e2;

    const token = await new SignJWT({ wallet })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(rec.id)
      .setIssuedAt()
      .setExpirationTime('7d')
      .sign(new TextEncoder().encode(config.JWT_SECRET));

    res.json({
      token,
      recipient: { id: rec.id, wallet: rec.wallet_pubkey, handle: rec.handle, privyDid: rec.privy_did ?? null },
    });
  } catch (e) { next(e); }
});
