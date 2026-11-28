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
 * OKELO: connect Privy here. Replace the body of `login` with:
 *   1. Privy login for `method` (email / google / twitter / discord) to get the embedded Solana wallet.
 *   2. POST /auth/nonce { wallet }                 -> { nonce, message }
 *   3. Privy useSignMessage (Solana) over the exact `message` bytes -> signature, base58-encode it.
 *   4. POST /auth/verify { wallet, nonce, signature } -> VerifyResponse, and return it.
 * Privy's hooks need <PrivyProvider> around <App /> in src/main.tsx; if the hook must live in a
 * component, keep this LoginHandler type and pass your implementation to <SignIn login={...} />.
 * Until then the buttons report "not connected" and never pretend a login succeeded.
 */
export const login: LoginHandler = async (method) => {
  throw new LoginNotConnectedError(method)
}
