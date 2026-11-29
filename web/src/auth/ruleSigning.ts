import { getBase58Decoder, getBase64Decoder, getBase64Encoder } from '@solana/kit'
import { getAuthHooks } from '../data/liveSession.ts'
import type { PrepareRuleResponse } from '../lib/contract.ts'

// Registers a split rule on Solana Devnet with the signed-in user's Privy Solana wallet, following
// BACKEND_INTEGRATION.md §4C:
//   1. baseUnsignedTx (already signed by the invoice_creator fee payer): the user signs it and it is
//      sent to Devnet. Creates the RuleHeader and delegates the PrivateRuleConfig to MagicBlock PER.
//   2. perUnsignedTx (only when savings/shared shares exist): authenticate with the MagicBlock TEE
//      (challenge -> signMessage -> login), sign the transaction and submit it to the TEE.
// The caller then sends both signatures to POST /rules/confirm, which checks them on-chain.

const TEE_URL = (import.meta.env.VITE_MAGICBLOCK_TEE_URL ?? 'https://devnet-tee.magicblock.app').replace(/\/$/, '')

/** Wallet operations registered by the Privy bridge (PrivyAuth.tsx). */
export interface WalletSigner {
  address: string
  /** Signs and sends a wire transaction on Solana Devnet; returns the signature bytes. */
  signAndSend(transaction: Uint8Array): Promise<Uint8Array>
  /** Signs a wire transaction without sending it; returns the signed wire transaction. */
  sign(transaction: Uint8Array): Promise<Uint8Array>
  signMessage(message: Uint8Array): Promise<Uint8Array>
}

export class RuleSigningError extends Error {
  readonly step: 'wallet' | 'base' | 'per'
  constructor(step: 'wallet' | 'base' | 'per', message: string) {
    super(message)
    this.name = 'RuleSigningError'
    this.step = step
  }
}

const b64ToBytes = (b64: string) => new Uint8Array(getBase64Encoder().encode(b64))
const bytesToB64 = (bytes: Uint8Array) => getBase64Decoder().decode(bytes)
const bytesToB58 = (bytes: Uint8Array) => getBase58Decoder().decode(bytes)

async function teeToken(wallet: WalletSigner): Promise<string> {
  const challengeRes = await fetch(`${TEE_URL}/auth/challenge?pubkey=${encodeURIComponent(wallet.address)}`)
  if (!challengeRes.ok) throw new RuleSigningError('per', `MagicBlock TEE challenge failed (${challengeRes.status}).`)
  const { challenge } = (await challengeRes.json()) as { challenge: string }
  const signature = await wallet.signMessage(new TextEncoder().encode(challenge))
  const loginRes = await fetch(`${TEE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pubkey: wallet.address, challenge, signature: bytesToB58(signature) }),
  })
  if (!loginRes.ok) throw new RuleSigningError('per', `MagicBlock TEE login failed (${loginRes.status}).`)
  const { token } = (await loginRes.json()) as { token: string }
  return token
}

/** Submits the signed PER transaction to the TEE, retrying while the delegation propagates. */
async function sendToTee(signedTx: Uint8Array, token: string): Promise<string> {
  let lastError = 'unknown error'
  for (let attempt = 0; attempt < 12; attempt++) {
    const res = await fetch(`${TEE_URL}?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'sendTransaction',
        params: [bytesToB64(signedTx), { encoding: 'base64' }],
      }),
    })
    const body = (await res.json().catch(() => null)) as { result?: string; error?: { message?: string } } | null
    if (body?.result) return body.result
    lastError = body?.error?.message ?? `HTTP ${res.status}`
    await new Promise((r) => setTimeout(r, 2500)) // delegation can take a few seconds to land
  }
  throw new RuleSigningError('per', `MagicBlock TEE rejected the private rule transaction: ${lastError}`)
}

export async function signRuleTransactions(
  prepared: PrepareRuleResponse,
): Promise<{ signature: string; perSignature?: string }> {
  const wallet = getAuthHooks()?.wallet
  if (!wallet) {
    throw new RuleSigningError('wallet', 'No Solana wallet is connected. Sign in again so Privy can open your wallet.')
  }

  let signature: string
  try {
    signature = bytesToB58(await wallet.signAndSend(b64ToBytes(prepared.baseUnsignedTx)))
  } catch (err) {
    throw new RuleSigningError('base', `Your wallet could not sign or send the rule transaction: ${(err as Error).message}`)
  }

  if (!prepared.perUnsignedTx) return { signature }

  const token = await teeToken(wallet)
  let signedPer: Uint8Array
  try {
    signedPer = await wallet.sign(b64ToBytes(prepared.perUnsignedTx))
  } catch (err) {
    throw new RuleSigningError('per', `Your wallet could not sign the private rule transaction: ${(err as Error).message}`)
  }
  const perSignature = await sendToTee(signedPer, token)
  return { signature, perSignature }
}
