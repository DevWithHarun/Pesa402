import { PrivyProvider, useLogin, usePrivy } from '@privy-io/react-auth'
import {
  useSignAndSendTransaction,
  useSignMessage,
  useSignTransaction,
  useWallets,
} from '@privy-io/react-auth/solana'
import { createSolanaRpc, createSolanaRpcSubscriptions, devnet } from '@solana/kit'
import type { PrivyErrorCode } from '@privy-io/react-auth'
import { useEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { ApiRequestError, apiFetch } from '../lib/api.ts'
import type { VerifyResponse } from '../lib/contract.ts'
import { readLiveSession, setAuthHooks } from '../data/liveSession.ts'
import type { WalletSigner } from './ruleSigning.ts'
import { PrivyLoginError } from './login.ts'
import { LoginContext } from './loginContext.ts'
import type { LoginHandler, LoginMethod } from './login.ts'

// Public Privy app ID (safe to ship to the browser). Set VITE_PRIVY_APP_ID in web/.env.local
// and in the Vercel project.
const PRIVY_APP_ID: string | undefined = import.meta.env.VITE_PRIVY_APP_ID
const DEVNET_RPC = import.meta.env.VITE_SOLANA_RPC_URL ?? 'https://api.devnet.solana.com'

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
  const { wallets } = useWallets()
  const { signAndSendTransaction } = useSignAndSendTransaction()
  const { signTransaction } = useSignTransaction()
  const { signMessage } = useSignMessage()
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
    // Prefer the wallet the backend pinned as this recipient's wallet; else the first Privy wallet.
    const pinned = readLiveSession()?.recipient.wallet
    const connected = wallets.find((w) => w.address === pinned) ?? wallets[0] ?? null
    const wallet: WalletSigner | null = connected && {
      address: connected.address,
      signAndSend: async (transaction) =>
        (await signAndSendTransaction({ transaction, wallet: connected, chain: 'solana:devnet' })).signature,
      sign: async (transaction) =>
        (await signTransaction({ transaction, wallet: connected, chain: 'solana:devnet' })).signedTransaction,
      signMessage: async (message) => (await signMessage({ message, wallet: connected })).signature,
    }
    setAuthHooks({ getToken: getAccessToken, signOut: logout, wallet })
    return () => setAuthHooks(null)
  }, [getAccessToken, logout, wallets, signAndSendTransaction, signTransaction, signMessage])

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
        // Rule registration is sent to Solana Devnet with the user's Privy wallet.
        solana: {
          rpcs: {
            'solana:devnet': {
              rpc: createSolanaRpc(devnet(DEVNET_RPC)),
              rpcSubscriptions: createSolanaRpcSubscriptions(devnet(DEVNET_RPC.replace(/^http/, 'ws'))),
              blockExplorerUrl: 'https://explorer.solana.com/?cluster=devnet',
            },
          },
        },
      }}
    >
      <PrivyLoginBridge>{children}</PrivyLoginBridge>
    </PrivyProvider>
  )
}
