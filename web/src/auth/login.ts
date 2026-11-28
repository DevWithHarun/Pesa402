import type { VerifyResponse } from '../lib/contract.ts'

export type LoginMethod = 'email' | 'google' | 'twitter' | 'discord'

export const LOGIN_METHOD_LABEL: Record<LoginMethod, string> = {
  email: 'Email',
  google: 'Google',
  twitter: 'X',
  discord: 'Discord',
}

/**
 * The one seam between the sign-in screen and the auth provider.
 * Resolve with the backend's POST /auth/verify response; reject to show an error.
 */
export type LoginHandler = (method: LoginMethod) => Promise<VerifyResponse>

export class LoginNotConnectedError extends Error {
  readonly method: LoginMethod

  constructor(method: LoginMethod) {
    super(`${LOGIN_METHOD_LABEL[method]} sign-in is not connected yet.`)
    this.name = 'LoginNotConnectedError'
    this.method = method
  }
}

/**
 * OKELO: connect Privy here. The backend on main accepts a Privy access token directly
 * (api/src/middleware/requireAuth.ts): no nonce or message signing is needed for Privy users.
 * Replace the body of `login` with:
 *   1. Privy login for `method` (email / google / twitter / discord), creating the embedded
 *      Solana wallet on first login. The backend rejects a Privy user with no Solana wallet.
 *   2. token = await getAccessToken()
 *   3. GET /me with `Authorization: Bearer <token>` -> { id, wallet, handle, privyDid }.
 *      The first call creates the recipient. Return { token, recipient: <that body> }.
 * Privy access tokens are short-lived, so live API calls should get a fresh one from
 * getAccessToken() rather than reuse this token. POST /auth/nonce + /auth/verify (SIWS JWT) stays
 * for headless clients and agents.
 * Privy's hooks need <PrivyProvider> around <App /> in src/main.tsx; if the hook must live in a
 * component, keep this LoginHandler type and pass your implementation to <SignIn login={...} />.
 * Until then the buttons report "not connected" and never pretend a login succeeded.
 */
export const login: LoginHandler = async (method) => {
  throw new LoginNotConnectedError(method)
}
