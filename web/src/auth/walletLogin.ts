import { apiFetch } from '../lib/api.ts'
import { base58Encode } from '../lib/base58.ts'
import type { VerifyResponse } from '../lib/contract.ts'

// Sign in with an injected Solana wallet (Phantom, Solflare, Backpack) using the backend's SIWS
// routes: POST /auth/nonce -> sign the exact message -> POST /auth/verify with a base58 signature.
// This is the backend's headless login path and needs no Privy app ID.

interface InjectedSolanaWallet {
  publicKey?: { toString(): string } | null
  connect(): Promise<{ publicKey?: { toString(): string } } | void>
  signMessage(message: Uint8Array, encoding?: 'utf8'): Promise<{ signature: Uint8Array } | Uint8Array>
}

type WalletWindow = Window & {
  phantom?: { solana?: InjectedSolanaWallet }
  solflare?: InjectedSolanaWallet
  backpack?: InjectedSolanaWallet
  solana?: InjectedSolanaWallet
}

export function findInjectedWallet(): InjectedSolanaWallet | null {
  const w = window as WalletWindow
  return w.phantom?.solana ?? w.solflare ?? w.backpack ?? w.solana ?? null
}

export class NoWalletError extends Error {
  constructor() {
    super('No Solana wallet found in this browser. Install Phantom, Solflare or Backpack and try again.')
    this.name = 'NoWalletError'
  }
}

export async function signInWithWallet(): Promise<VerifyResponse> {
  const provider = findInjectedWallet()
  if (!provider) throw new NoWalletError()

  const connected = await provider.connect()
  const publicKey = (connected && connected.publicKey) ?? provider.publicKey
  if (!publicKey) throw new Error('The wallet did not share an address.')
  const wallet = publicKey.toString()

  const { nonce, message } = await apiFetch<{ nonce: string; message: string }>('/auth/nonce', {
    method: 'POST',
    body: { wallet },
  })
  const signed = await provider.signMessage(new TextEncoder().encode(message), 'utf8')
  const signature = base58Encode(signed instanceof Uint8Array ? signed : signed.signature)

  return apiFetch<VerifyResponse>('/auth/verify', {
    method: 'POST',
    body: { wallet, nonce, signature },
  })
}
