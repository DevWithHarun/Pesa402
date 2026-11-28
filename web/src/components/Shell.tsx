import type { ReactNode } from 'react'
import { publicApi } from '../data/public.ts'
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

export function DemoChip() {
  return (
    <span className="chip chip-demo" title="Fictional data. No real money moves.">
      Demo
    </span>
  )
}

interface RecipientShellProps {
  steps: readonly Step[]
  currentIndex: number
  allowedIndex: number
  handle: string | null
  demo: boolean
  /** Use the wider desktop column (split editor, invoice breakdown). */
  wide?: boolean
  onReset: () => void
  children: ReactNode
}

/** Frame for the signed-in recipient screens: brand, progress, content. */
export function RecipientShell(props: RecipientShellProps) {
  const { steps, currentIndex, allowedIndex, handle, demo, wide, onReset, children } = props
  return (
    <div className={wide ? 'page page-wide' : 'page'}>
      <header className="topbar">
        <Brand />
        <div className="topbar-meta">
          {handle && <span className="handle-tag">@{handle}</span>}
          {demo && <DemoChip />}
        </div>
      </header>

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
        {demo ? 'Demo data stays in this browser. ' : ''}
        <button type="button" className="link-button" onClick={onReset}>
          {demo ? 'Reset demo' : 'Sign out'}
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
          <div className="topbar-meta">{publicApi.simulated && <DemoChip />}</div>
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
