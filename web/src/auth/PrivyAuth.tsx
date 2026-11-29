import { PrivyProvider, useLogin, usePrivy } from '@privy-io/react-auth'
import type { PrivyErrorCode } from '@privy-io/react-auth'
import { useSignTransaction, useWallets } from '@privy-io/react-auth/solana'
import { createSolanaRpc } from '@solana/kit'
import { getBase64EncodedWireTransaction, getTransactionDecoder } from '@solana/transactions'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { ApiRequestError, apiFetch } from '../lib/api.ts'
import type { VerifyResponse } from '../lib/contract.ts'
import { readLiveSession, setAuthHooks } from '../data/liveSession.ts'
import { PrivyLoginError } from './login.ts'
import { LoginContext } from './loginContext.ts'
import type { LoginHandler, LoginMethod } from './login.ts'

// Public Privy app ID (safe to ship to the browser). Set VITE_PRIVY_APP_ID in web/.env.local
// and in the Vercel project.
const PRIVY_APP_ID: string | undefined = import.meta.env.VITE_PRIVY_APP_ID
const SOLANA_RPC_URL = import.meta.env.VITE_SOLANA_RPC_URL ?? 'https://rpc.magicblock.app/devnet'
const MAGICBLOCK_TEE_URL = import.meta.env.VITE_MAGICBLOCK_TEE_URL ?? 'https://devnet-tee.magicblock.app'

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds))
}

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
  const { ready: walletsReady, wallets } = useWallets()
  const { signTransaction } = useSignTransaction()
  const pending = useRef<Pending | null>(null)

  const submitSolanaTransaction = useCallback(
    async (unsignedTransaction: string, network: 'l1' | 'tee') => {
      if (!walletsReady) throw new Error('Your Privy Solana wallet is still loading. Please try again.')
      const session = readLiveSession()
      if (!session) throw new Error('Your Pesa402 session expired. Sign in again to continue.')

      const wallet = wallets.find((candidate) => candidate.address === session.recipient.wallet)
      if (!wallet) {
        throw new Error('Your Privy Solana wallet is unavailable. Sign out and sign in again.')
      }

      const { signedTransaction } = await signTransaction({
        transaction: decodeBase64(unsignedTransaction),
        wallet,
        chain: 'solana:devnet',
      })
      const rpc = createSolanaRpc(network === 'l1' ? SOLANA_RPC_URL : MAGICBLOCK_TEE_URL)
      const signature = await rpc
        .sendTransaction(getBase64EncodedWireTransaction(getTransactionDecoder().decode(signedTransaction)), {
          encoding: 'base64',
          preflightCommitment: 'confirmed',
        })
        .send()

      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        const { value } = await rpc
          .getSignatureStatuses([signature], { searchTransactionHistory: true })
          .send()
        const status = value[0]
        if (status?.err) throw new Error(`Solana transaction failed: ${JSON.stringify(status.err)}`)
        if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') {
          return signature
        }
        await delay(1_000)
      }
      throw new Error('Solana transaction was submitted but not confirmed within 60 seconds.')
    },
    [signTransaction, wallets, walletsReady],
  )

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
    setAuthHooks({ getToken: getAccessToken, signOut: logout, submitSolanaTransaction })
    return () => setAuthHooks(null)
  }, [getAccessToken, logout, submitSolanaTransaction])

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
        loginMethods: ['email'],
        // The backend needs a Solana wallet on the Privy user to create the recipient.
        embeddedWallets: { solana: { createOnLogin: 'users-without-wallets' } },
        appearance: { accentColor: '#059669', theme: 'light' },
      }}
    >
      <PrivyLoginBridge>{children}</PrivyLoginBridge>
    </PrivyProvider>
  )
}
