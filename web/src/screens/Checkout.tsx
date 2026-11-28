import { useEffect, useState } from 'react'
import { Link } from '../components/Link.tsx'
import { Loading, Notice, PublicShell } from '../components/Shell.tsx'
import { publicApi } from '../data/public.ts'
import type { PublicCheckout } from '../data/publicTypes.ts'
import { errorMessage } from '../lib/format.ts'
import { formatUsdc } from '../lib/money.ts'
import { navigate, receiptPath } from '../router.ts'

// PUBLIC SCREEN. Shows the recipient and the invoice amount, plus the payment action.
// It only ever sees PublicCheckout: no split, no destinations, no memo.
export function Checkout({ handle, invoiceId }: { handle: string; invoiceId: string }) {
  const [view, setView] = useState<PublicCheckout | null>(null)
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    publicApi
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
      await publicApi.payDemo(handle, invoiceId)
      navigate(receiptPath(invoiceId))
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  if (missing) {
    return (
      <PublicShell>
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
      <PublicShell>
        <Loading label="Loading invoice…" />
      </PublicShell>
    )
  }

  const amountText = formatUsdc(view.amountBase)

  return (
    <PublicShell>
      <p className="eyebrow">Payment request</p>
      <h1>Pay @{view.handle}</h1>

      <div className="card card-tint pay-card">
        <p className="card-label">Amount due</p>
        <p className="amount amount-xl">
          {amountText} <span>USDC</span>
        </p>
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      {view.invoiceStatus === 'open' && (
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
      {view.invoiceStatus === 'paid' && (
        <>
          <Notice tone="info">This invoice has already been paid.</Notice>
          <Link href={receiptPath(view.invoiceId)} className="btn btn-primary">
            View receipt
          </Link>
        </>
      )}
      {(view.invoiceStatus === 'expired' || view.invoiceStatus === 'cancelled') && (
        <Notice tone="error">
          This invoice is {view.invoiceStatus}. Ask @{view.handle} for a new link.
        </Notice>
      )}

      <p className="privacy-note">
        You pay @{view.handle} once. What they do with the money stays private to them.
      </p>
    </PublicShell>
  )
}
