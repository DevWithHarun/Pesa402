import { useState } from 'react'
import { LOGIN_METHOD_LABEL, LoginNotConnectedError } from '../auth/login.ts'
import type { LoginHandler, LoginMethod } from '../auth/login.ts'
import { signInWithWallet } from '../auth/walletLogin.ts'
import { Logo } from '../components/Logo.tsx'
import { ProviderIcon } from '../components/ProviderIcon.tsx'
import { Notice } from '../components/Shell.tsx'
import { api } from '../data/index.ts'
import { errorMessage } from '../lib/format.ts'
import { navigate } from '../router.ts'

const METHODS: LoginMethod[] = ['email', 'google', 'twitter', 'discord']

export function SignIn({ login }: { login: LoginHandler }) {
  const [busy, setBusy] = useState<LoginMethod | 'wallet' | null>(null)
  const [notice, setNotice] = useState<{ tone: 'error' | 'info'; text: string } | null>(null)

  const signInWith = async (method: LoginMethod) => {
    setBusy(method)
    setNotice(null)
    try {
      // Only a resolved login (a real /auth/verify response) signs the user in.
      await api.adoptLogin(await login(method))
      navigate('/handle')
    } catch (error) {
      if (error instanceof LoginNotConnectedError) {
        setNotice({
          tone: 'info',
          text: `${LOGIN_METHOD_LABEL[method]} sign-in isn't connected yet. Sign in with a Solana wallet for now.`,
        })
      } else {
        setNotice({ tone: 'error', text: errorMessage(error) })
      }
    } finally {
      setBusy(null)
    }
  }

  // Live sign-in with an injected Solana wallet through the backend's SIWS routes.
  const signInWithSolanaWallet = async () => {
    setBusy('wallet')
    setNotice(null)
    try {
      await api.adoptLogin(await signInWithWallet())
      navigate('/handle')
    } catch (error) {
      setNotice({ tone: 'error', text: errorMessage(error) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="page page-focus">
      <main className="content focus-card">
        <div className="signin-brand">
          <Logo size={40} />
          <span>Pesa402</span>
        </div>

        <h1 className="display">
          Get paid in USDC.
          <br />
          <em>You</em> decide where it lands.
        </h1>
        <p className="lede">
          A client or AI agent abroad pays one link. Your rule splits it between mobile money and
          your wallets, automatically.
        </p>

        <ol className="flow" aria-label="How it works">
          <li>
            <span className="flow-dot" />
            They pay your link
          </li>
          <li>
            <span className="flow-dot" />
            Your rule splits it
          </li>
          <li>
            <span className="flow-dot" />
            Money lands where you chose
          </li>
        </ol>

        <button
          type="button"
          className="btn btn-primary"
          onClick={signInWithSolanaWallet}
          disabled={busy !== null}
        >
          {busy === 'wallet' ? 'Waiting for your wallet…' : 'Sign in with a Solana wallet'}
        </button>
        <p className="hint center">Phantom, Solflare or Backpack. You sign a message; no funds move.</p>

        <div className="divider">
          <span>or continue with</span>
        </div>

        <div className="provider-grid">
          {METHODS.map((method) => (
            <button
              key={method}
              type="button"
              className="btn btn-secondary btn-provider"
              onClick={() => signInWith(method)}
              disabled={busy !== null}
            >
              <ProviderIcon method={method} />
              {busy === method ? 'Connecting…' : LOGIN_METHOD_LABEL[method]}
            </button>
          ))}
        </div>

        {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
      </main>
    </div>
  )
}
