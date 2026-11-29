import type { Request, Response, NextFunction } from 'express';
import { jwtVerify } from 'jose';
import { config } from '../config.js';
import { getPrivyTokenVerifier, resolveOrCreatePrivyRecipient } from '../auth.js';

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid token' } });
  }

  // 1. Primary path: Privy ES256 access token when configured (or injected in tests)
  const privyVerifier = getPrivyTokenVerifier();
  if (privyVerifier) {
    try {
      const identity = await privyVerifier.verify(token);
      if (identity) {
        const rec = await resolveOrCreatePrivyRecipient(identity);
        res.locals.recipientId = rec.id;
        res.locals.walletPubkey = rec.wallet_pubkey;
        res.locals.authMethod = 'privy';
        return next();
      }
    } catch (e: any) {
      // Log why (never the token), then fall through to headless SIWS HS256 JWT verification
      console.warn('privy: verification error:', String(e?.message ?? e).slice(0, 200));
    }
  }

  // 2. Headless / CLI / AI agent path: SIWS-derived HS256 JWT
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(config.JWT_SECRET), {
      algorithms: ['HS256'],
    });
    res.locals.recipientId = payload.sub;
    res.locals.walletPubkey = typeof payload.wallet === 'string' ? payload.wallet : undefined;
    res.locals.authMethod = 'siws_jwt';
    return next();
  } catch {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid token' } });
  }
}
