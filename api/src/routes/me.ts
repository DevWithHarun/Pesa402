import { Router } from 'express';
import type { Response } from 'express';
import bs58 from 'bs58';
import { db } from '../db.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { encryptToBytea } from '../crypto.js';
import { chain } from '../chain/index.js';
import { CreateDestinationRequest, SetHandleRequest } from '../contract.js';

export const meRouter = Router();
meRouter.use(['/me', '/destinations'], requireAuth);

const fail = (res: Response, status: number, code: string, message: string) =>
  res.status(status).json({ error: { code, message } });

const toDestination = (d: any) => ({
  id: d.id,
  kind: d.kind,
  label: d.label,
  walletAddress: d.wallet_address ?? null,
  tokenAccount: d.token_account,
  verified: !!d.verified_at,
});

meRouter.put('/me/handle', async (req, res, next) => {
  try {
    const { handle } = SetHandleRequest.parse(req.body);
    const { data, error } = await db
      .from('recipients')
      .update({ handle })
      .eq('id', res.locals.recipientId)
      .select('id, wallet_pubkey, handle, privy_did')
      .single();
    if (error) {
      if (error.code === '23505') return fail(res, 409, 'HANDLE_TAKEN', 'That handle is already taken');
      throw error;
    }
    res.json({
      id: data.id,
      wallet: data.wallet_pubkey,
      handle: data.handle,
      privyDid: data.privy_did ?? null,
    });
  } catch (e) {
    next(e);
  }
});

meRouter.get('/destinations', async (_req, res, next) => {
  try {
    const { data, error } = await db
      .from('destinations')
      .select('id, kind, label, wallet_address, token_account, verified_at')
      .eq('recipient_id', res.locals.recipientId)
      .order('verified_at', { ascending: true });
    if (error) throw error;
    res.json((data ?? []).map(toDestination));
  } catch (e) {
    next(e);
  }
});

meRouter.post('/destinations', async (req, res, next) => {
  try {
    const body = CreateDestinationRequest.parse(req.body);
    const recipientId = res.locals.recipientId as string;

    if (body.kind === 'mobile_money') {
      if (!body.payoutMsisdn) {
        return fail(res, 400, 'MSISDN_REQUIRED', 'Mobile money destinations need a phone number');
      }
    } else if (!body.walletAddress) {
      return fail(res, 400, 'WALLET_REQUIRED', 'Savings and shared destinations need a wallet address');
    }

    let ownerWallet = body.walletAddress;
    if (!ownerWallet) {
      const { data: me, error: meErr } = await db
        .from('recipients')
        .select('wallet_pubkey')
        .eq('id', recipientId)
        .single();
      if (meErr) throw meErr;
      ownerWallet = me.wallet_pubkey;
    }

    let decoded: Uint8Array | undefined;
    try {
      decoded = bs58.decode(ownerWallet!);
    } catch {
      /* handled below */
    }
    if (decoded?.length !== 32) {
      return fail(res, 400, 'BAD_WALLET', 'Invalid wallet address');
    }

    const tokenAccount = await chain.deriveUsdcAta(ownerWallet!);

    const { count, error: e1 } = await db
      .from('destinations')
      .select('id', { count: 'exact', head: true })
      .eq('recipient_id', recipientId);
    if (e1) throw e1;
    if ((count ?? 0) >= 10) return fail(res, 400, 'TOO_MANY_DESTINATIONS', 'Limit is 10 destinations');

    const { data, error } = await db
      .from('destinations')
      .insert({
        recipient_id: recipientId,
        kind: body.kind,
        label: body.label,
        wallet_address: body.walletAddress ?? ownerWallet,
        token_account: tokenAccount,
        payout_msisdn_enc: body.payoutMsisdn ? encryptToBytea(body.payoutMsisdn) : null,
      })
      .select('id, kind, label, wallet_address, token_account, verified_at')
      .single();
    if (error) throw error;
    res.status(201).json(toDestination(data));
  } catch (e) {
    next(e);
  }
});
