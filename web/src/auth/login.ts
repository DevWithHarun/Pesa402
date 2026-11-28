import type { VerifyResponse } from '../lib/contract.ts'

export type LoginMethod = 'email' | 'google' | 'twitter' | 'discord'

export const LOGIN_METHOD_LABEL: Record<LoginMethod, string> = {
  email: 'Email',
  google: 'Google',
  twitter: 'X',
  discord: 'Discord',
}

/**
 * The one seam between the sign-in screen and the auth provider (Privy, in PrivyAuth.tsx).
 * Resolves with a Pesa402 session ({ token, recipient } from GET /me); rejects to show an error.
 */
export type LoginHandler = (method: LoginMethod) => Promise<VerifyResponse>

/** Thrown when VITE_PRIVY_APP_ID is not set, so sign-in cannot start. */
export class LoginNotConnectedError extends Error {
  readonly method: LoginMethod

  constructor(method: LoginMethod) {
    super(`${LOGIN_METHOD_LABEL[method]} sign-in isn’t configured: VITE_PRIVY_APP_ID is not set.`)
    this.name = 'LoginNotConnectedError'
    this.method = method
  }
}

/**
 * A sign-in failure, tagged with the side that failed: 'privy' (the Privy flow itself) or
 * 'api' (Privy succeeded but the Pesa402 API did not accept the session).
 */
export class PrivyLoginError extends Error {
  readonly side: 'privy' | 'api'
  readonly code?: string

  constructor(side: 'privy' | 'api', message: string, code?: string) {
    super(message)
    this.name = 'PrivyLoginError'
    this.side = side
    this.code = code
  }
}
