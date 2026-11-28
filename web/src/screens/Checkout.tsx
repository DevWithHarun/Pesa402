import { useEffect, useState } from 'react'
import { Link } from '../components/Link.tsx'
import { Loading, Notice, PublicShell } from '../components/Shell.tsx'
import { publicApi } from '../data/public.ts'
import type { PublicCheckout } from '../data/publicTypes.ts'
import { usePublicReceipt } from '../data/usePublicReceipt.ts'
import { API_BASE_URL, ApiRequestError } from '../lib/api.ts'
import { copyText, errorMessage } from '../lib/format.ts'
import { formatUsdc } from '../lib/money.ts'
import { receiptPath } from '../router.ts'

// PUBLIC SCREEN. Shows the recipient and the invoice amount, plus the payment action.
// It only ever sees PublicCheckout / PublicReceipt: no split, no destinations, no memo.
export function Checkout({ handle, invoiceId }: { handle: string; invoiceId: string }) {
  const [view, setView] = useState<PublicCheckout | null>(null)
  const [loadError, setLoadError] = useState<{ notFound: boolean; message: string } | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    publicApi
      .getCheckout(handle, invoiceId)
      .then((result) => {
        if (!cancelled) setView(result)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const notFound = err instanceof ApiRequestError && err.status === 404
        setLoadError({ notFound, message: errorMessage(err) })
      })
    return () => {
      cancelled = true
    }
  }, [handle, invoiceId])

  // Poll the public receipt while the invoice is open: an agent or x402 client can pay this
  // link at any moment. Stops on a final status or when the user leaves.
  const { receipt } = usePublicReceipt(publicApi, invoiceId, {
    enabled: view?.invoiceStatus === 'open',
  })
  const status = receipt?.invoiceStatus ?? view?.invoiceStatus

  if (loadError) {
    return (
      <PublicShell>
        <h1>{loadError.notFound ? 'Invoice not found' : 'Couldn’t load this invoice'}</h1>
        <p className="lede">
          {loadError.notFound
            ? 'This link doesn’t match an invoice. Check the link with the person who sent it.'
            : `${loadError.message} The server may be waking up; try again in a minute.`}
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
  const paymentUrl = `${API_BASE_URL}/pay/@${view.handle}/${view.invoiceId}`

  return (
    <PublicShell>
      <p className="eyebrow">Payment request</p>
      <h1>{status === 'paid' ? `@${view.handle} has been paid` : `Pay @${view.handle}`}</h1>

      <div className="card card-tint pay-card">
        <div className="pay-card-head">
          <p className="card-label">{status === 'paid' ? 'Paid' : 'Amount due'}</p>
          {status === 'paid' && (
            <span className="status" data-tone="ok">
              Paid
            </span>
          )}
        </div>
        <p className="amount amount-xl">
          {amountText} <span>USDC</span>
        </p>
      </div>

      {status === 'open' && (
        <>
          <button
            type="button"
            className="btn btn-primary"
            onClick={async () => setCopied(await copyText(paymentUrl))}
          >
            {copied ? 'Payment link copied' : 'Copy x402 payment link'}
          </button>
          <p className="hint center">
            Pay with an x402 client or AI agent. In-browser wallet payment is coming. This page
            updates when the payment is confirmed.
          </p>
        </>
      )}

      {status === 'paid' && (
        <Link href={receiptPath(view.invoiceId)} className="btn btn-primary">
          View receipt
        </Link>
      )}

      {(status === 'expired' || status === 'cancelled') && (
        <Notice tone="error">
          This invoice is {status}. Ask @{view.handle} for a new link.
        </Notice>
      )}

      <p className="privacy-note">
        You pay @{view.handle} once. Where the money goes after that isn’t shown to you.
      </p>
    </PublicShell>
  )
}
