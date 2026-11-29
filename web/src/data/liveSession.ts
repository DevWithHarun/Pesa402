import type { WalletSigner } from '../auth/ruleSigning.ts'
import type { Recipient } from './types.ts'

// The signed-in recipient for live mode. Kept in sessionStorage (this tab, cleared when it
// closes) so a refresh keeps you signed in.
const KEY = 'pesa402.live.session'

export interface LiveSession {
  token: string
  recipient: Recipient
}

export function readLiveSession(): LiveSession | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as LiveSession) : null
  } catch {
    return null
  }
}

export function writeLiveSession(session: LiveSession | null): void {
  try {
    if (session) sessionStorage.setItem(KEY, JSON.stringify(session))
    else sessionStorage.removeItem(KEY)
  } catch {
    // Storage blocked: live mode then lasts for this page load only.
  }
}

/**
 * Hooks registered by the auth provider (Privy). getToken returns a fresh access token for each
 * API call; signOut ends the provider session. Without them the stored token is used.
 */
export interface AuthHooks {
  getToken: () => Promise<string | null>
  signOut: () => Promise<void>
  /** The user's Privy Solana wallet, once Privy has connected it. */
  wallet: WalletSigner | null
}

let authHooks: AuthHooks | null = null

export function setAuthHooks(hooks: AuthHooks | null): void {
  authHooks = hooks
}

export function getAuthHooks(): AuthHooks | null {
  return authHooks
}
