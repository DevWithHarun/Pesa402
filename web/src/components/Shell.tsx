import { useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from './Link.tsx'
import { Logo } from './Logo.tsx'

export interface Step {
  path: string
  label: string
}

export function Brand({ href = '/' }: { href?: string }) {
  return (
    <Link href={href} className="brand">
      <Logo />
      <span>Pesa402</span>
    </Link>
  )
}

interface RecipientShellProps {
  steps: readonly Step[]
  currentIndex: number
  allowedIndex: number
  handle: string | null
  walletAddress: string
  /** Use the wider desktop column (split editor, invoice breakdown). */
  wide?: boolean
  onReset: () => void
  children: ReactNode
}

/** Frame for the signed-in recipient screens: brand, progress, content. */
export function RecipientShell(props: RecipientShellProps) {
  const { steps, currentIndex, allowedIndex, handle, walletAddress, wide, onReset, children } = props
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  const copyWalletAddress = async () => {
    try {
      await navigator.clipboard.writeText(walletAddress)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }

  return (
    <div className={wide ? 'page page-wide' : 'page'}>
      <header className="topbar">
        <Brand />
        <div className="topbar-meta">
          {handle && <span className="handle-tag">@{handle}</span>}
        </div>
      </header>

      <section className="wallet-address" aria-label="Your Solana wallet">
        <span className="wallet-address-label">Your Solana wallet</span>
        <code className="wallet-address-value">{walletAddress}</code>
        <button type="button" className="btn btn-secondary wallet-copy" onClick={copyWalletAddress}>
          Copy address
        </button>
        {copyStatus !== 'idle' && (
          <p className="hint" role="status">
            {copyStatus === 'copied'
              ? 'Wallet address copied.'
              : 'Unable to copy automatically. Select and copy the address above.'}
          </p>
        )}
      </section>

      <nav className="stepper" aria-label="Setup progress">
        {steps.map((step, index) => {
          const state = index === currentIndex ? 'current' : index <= allowedIndex ? 'open' : 'locked'
          const body = (
            <>
              <span className="step-bar" />
              <span className="step-label">{step.label}</span>
            </>
          )
          return state === 'locked' ? (
            <span key={step.path} className="step" data-state={state} aria-disabled="true">
              {body}
            </span>
          ) : (
            <Link
              key={step.path}
              href={step.path}
              className="step"
              data-state={state}
              aria-current={state === 'current' ? 'step' : undefined}
            >
              {body}
            </Link>
          )
        })}
      </nav>

      <main className="content">{children}</main>

      <footer className="footnote">
        <button type="button" className="link-button" onClick={onReset}>
          Sign out
        </button>
      </footer>
    </div>
  )
}

/** Focused frame for the public payer screens (checkout and receipt): one card, one action. */
export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div className="page page-focus">
      <main className="content focus-card">
        <header className="topbar topbar-card">
          <Brand />
        </header>
        {children}
      </main>
    </div>
  )
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <p className="loading" role="status">
      {label}
    </p>
  )
}

export function Notice({ tone, children }: { tone: 'error' | 'info'; children: ReactNode }) {
  return (
    <p className="notice" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </p>
  )
}
