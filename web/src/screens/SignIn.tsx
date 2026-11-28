import { useState } from 'react'
import { LOGIN_METHOD_LABEL, LoginNotConnectedError, PrivyLoginError } from '../auth/login.ts'
import type { LoginMethod } from '../auth/login.ts'
import { useLoginHandler } from '../auth/loginContext.ts'
import { Logo } from '../components/Logo.tsx'
import { ProviderIcon } from '../components/ProviderIcon.tsx'
import { Notice } from '../components/Shell.tsx'
import { api } from '../data/index.ts'
import { errorMessage } from '../lib/format.ts'
import { navigate } from '../router.ts'

const METHODS: LoginMethod[] = ['email', 'google', 'twitter', 'discord']

export function SignIn() {
  const login = useLoginHandler()
  const [busy, setBusy] = useState<LoginMethod | null>(null)
  const [notice, setNotice] = useState<{ tone: 'error' | 'info'; text: string } | null>(null)

  const signInWith = async (method: LoginMethod) => {
    setBusy(method)
    setNotice(null)
    try {
      // Only a resolved login (Privy session accepted by GET /me) signs the user in.
      await api.adoptLogin(await login(method))
      navigate('/handle')
    } catch (error) {
      if (error instanceof LoginNotConnectedError) {
        setNotice({ tone: 'error', text: error.message })
      } else if (error instanceof PrivyLoginError && error.code === 'exited_auth_flow') {
        setNotice({ tone: 'info', text: 'Sign-in was closed before it finished.' })
      } else {
        setNotice({ tone: 'error', text: errorMessage(error) })
      }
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

        <p className="field-label center">Sign in to get paid</p>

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
