import { PrivyProvider, useLogin, usePrivy } from '@privy-io/react-auth'
import type { PrivyErrorCode } from '@privy-io/react-auth'
import { useEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { ApiRequestError, apiFetch } from '../lib/api.ts'
import type { VerifyResponse } from '../lib/contract.ts'
import { setAuthHooks } from '../data/liveSession.ts'
import { PrivyLoginError } from './login.ts'
import { LoginContext } from './loginContext.ts'
import type { LoginHandler, LoginMethod } from './login.ts'

// Public Privy app ID (safe to ship to the browser). Set VITE_PRIVY_APP_ID in web/.env.local
// and in the Vercel project.
const PRIVY_APP_ID: string | undefined = import.meta.env.VITE_PRIVY_APP_ID

type Pending = {
  resolve: (result: VerifyResponse) => void
  reject: (error: unknown) => void
}

/**
 * Exchanges the Privy session for a Pesa402 session: the Privy access token goes to GET /me as
 * `Authorization: Bearer`. The backend verifies it and creates or finds the recipient from the
 * user's Privy Solana wallet (api/src/middleware/requireAuth.ts). No nonce or message signing.
 */
async function sessionFromPrivyToken(getAccessToken: () => Promise<string | null>): Promise<VerifyResponse> {
  const token = await getAccessToken()
  if (!token) throw new PrivyLoginError('privy', 'Privy did not return an access token.')
  try {
    const recipient = await apiFetch<VerifyResponse['recipient']>('/me', { token })
    return { token, recipient }
  } catch (err) {
    if (err instanceof ApiRequestError) {
      // Say which side failed: Privy signed the user in, the Pesa402 API did not accept it.
      throw new PrivyLoginError(
        'api',
        `Signed in with Privy, but the Pesa402 API rejected the session (${err.status} ${err.code}: ${err.message}).`,
      )
    }
    throw err
  }
}

function PrivyLoginBridge({ children }: { children: ReactNode }) {
  const { getAccessToken, logout } = usePrivy()
  const pending = useRef<Pending | null>(null)

  const { login } = useLogin({
    onComplete: () => {
      const request = pending.current
      if (!request) return // already-authenticated users trigger this on load; ignore unless asked
      pending.current = null
      sessionFromPrivyToken(getAccessToken).then(request.resolve, request.reject)
    },
    onError: (code: PrivyErrorCode) => {
      const request = pending.current
      pending.current = null
      request?.reject(new PrivyLoginError('privy', `Privy sign-in did not complete (${code}).`, code))
    },
  })

  // Live API calls fetch a fresh Privy token each time (they are short-lived), and signing out of
  // Pesa402 also ends the Privy session.
  useEffect(() => {
    setAuthHooks({ getToken: getAccessToken, signOut: logout })
    return () => setAuthHooks(null)
  }, [getAccessToken, logout])

  const handler = useMemo<LoginHandler>(
    () => (method: LoginMethod) =>
      new Promise<VerifyResponse>((resolve, reject) => {
        pending.current?.reject(new PrivyLoginError('privy', 'Another sign-in was started.'))
        pending.current = { resolve, reject }
        login({ loginMethods: [method] })
      }),
    [login],
  )

  return <LoginContext.Provider value={handler}>{children}</LoginContext.Provider>
}

export function AuthProvider({ children }: { children: ReactNode }) {
  if (!PRIVY_APP_ID) return <>{children}</>
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        loginMethods: ['email', 'google', 'twitter', 'discord'],
        // The backend needs a Solana wallet on the Privy user to create the recipient.
        embeddedWallets: { solana: { createOnLogin: 'users-without-wallets' } },
        appearance: { accentColor: '#059669', theme: 'light' },
      }}
    >
      <PrivyLoginBridge>{children}</PrivyLoginBridge>
    </PrivyProvider>
  )
}
