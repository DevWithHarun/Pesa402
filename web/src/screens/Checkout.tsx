import { useEffect, useState } from 'react'
import { Link } from '../components/Link.tsx'
import { Loading, Notice, PublicShell } from '../components/Shell.tsx'
import { api } from '../data/index.ts'
import type { CheckoutView } from '../data/types.ts'
import { KIND_LABEL, errorMessage } from '../lib/format.ts'
import { formatUsdc } from '../lib/money.ts'
import { formatBps, splitAmount } from '../lib/split.ts'
import { navigate, receiptPath } from '../router.ts'

export function Checkout({ handle, invoiceId }: { handle: string; invoiceId: string }) {
  const [view, setView] = useState<CheckoutView | null>(null)
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .getCheckout(handle, invoiceId)
      .then((result) => {
        if (!cancelled) setView(result)
      })
      .catch(() => {
        if (!cancelled) setMissing(true)
      })
    return () => {
      cancelled = true
    }
  }, [handle, invoiceId])

  const pay = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.payDemo(handle, invoiceId)
      navigate(receiptPath(invoiceId))
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  if (missing) {
    return (
      <PublicShell demo={api.simulated}>
        <h1>Invoice not found</h1>
        <p className="lede">
          This link doesn't match an invoice. Demo invoices only exist in the browser that created
          them.
        </p>
        <Link href="/" className="btn btn-secondary">
          Go to Pesa402
        </Link>
      </PublicShell>
    )
  }

  if (!view) {
    return (
      <PublicShell demo={api.simulated}>
        <Loading label="Loading invoice…" />
      </PublicShell>
    )
  }

  const amounts = splitAmount(view.amountBase, view.shares)
  const amountText = formatUsdc(view.amountBase)

  return (
    <PublicShell demo={api.simulated}>
      <p className="eyebrow">Payment request</p>
      <h1>Pay @{view.handle}</h1>

      <div className="card card-tint pay-card">
        <p className="card-label">Amount due</p>
        <p className="amount amount-xl">
          {amountText} <span>USDC</span>
        </p>
        {view.memo && <p className="pay-memo">“{view.memo}”</p>}
      </div>

      <section className="section">
        <div className="section-head">
          <h2>Where it goes</h2>
          <span className="chip chip-locked">Set by @{view.handle}</span>
        </div>
        <p className="hint">The recipient chose this split. You pay once and can't change it.</p>
        <ul className="list list-readonly">
          {view.shares.map((share, index) => (
            <li key={`${share.label}-${index}`} className="list-row alloc-row">
              <span>
                <span className="dest-label">{share.label}</span>
                <span className="dest-detail">
                  {KIND_LABEL[share.kind]} · {formatBps(share.bps)}%
                </span>
              </span>
              <span className="alloc-amount">{formatUsdc(amounts[index])} USDC</span>
            </li>
          ))}
        </ul>
      </section>

      {error && <Notice tone="error">{error}</Notice>}

      {view.status === 'open' && (
        <>
          <button type="button" className="btn btn-primary" onClick={pay} disabled={busy}>
            {busy ? 'Paying…' : `Pay ${amountText} USDC (demo)`}
          </button>
          <p className="hint center">
            Demo payment: no wallet is connected and no real funds move. AI agents pay this same
            link over x402.
          </p>
        </>
      )}
      {view.status === 'paid' && (
        <>
          <Notice tone="info">This invoice has already been paid.</Notice>
          <Link href={receiptPath(view.invoiceId)} className="btn btn-primary">
            View receipt
          </Link>
        </>
      )}
      {(view.status === 'expired' || view.status === 'cancelled') && (
        <Notice tone="error">
          This invoice is {view.status}. Ask @{view.handle} for a new link.
        </Notice>
      )}
    </PublicShell>
  )
}
