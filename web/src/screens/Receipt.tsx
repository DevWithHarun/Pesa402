import { useMemo, useState } from 'react'
import { Link } from '../components/Link.tsx'
import { Loading, PublicShell } from '../components/Shell.tsx'
import { Signature } from '../components/Signature.tsx'
import { publicApiFor } from '../data/public.ts'
import { usePublicReceipt } from '../data/usePublicReceipt.ts'
import { ApiRequestError } from '../lib/api.ts'
import { copyText } from '../lib/format.ts'
import { formatUsdc } from '../lib/money.ts'

interface ReceiptProps {
  invoiceId: string
  /**
   * Set by the router only when the viewer is the signed-in recipient who owns this invoice.
   * It is just a link: the private breakdown itself loads on the authenticated screen.
   */
  ownerHref?: string
}

// PUBLIC SCREEN. Shows amount, status and the transaction signature.
// It only ever sees PublicReceipt (GET /invoices/:id/receipt): no allocations or destinations.
export function Receipt({ invoiceId, ownerHref }: ReceiptProps) {
  const source = useMemo(() => publicApiFor(invoiceId), [invoiceId])
  const demo = source.payDemo !== undefined
  const { receipt, error } = usePublicReceipt(source, invoiceId, { enabled: true })
  const [copied, setCopied] = useState(false)

  const notFound = !receipt && error instanceof ApiRequestError && error.status === 404
  if (notFound) {
    return (
      <PublicShell demo={demo}>
        <h1>Receipt not found</h1>
        <p className="lede">This link doesn’t match an invoice.</p>
        <Link href="/" className="btn btn-secondary">
          Go to Pesa402
        </Link>
      </PublicShell>
    )
  }

  if (!receipt) {
    return (
      <PublicShell demo={demo}>
        <Loading label={error ? 'Still trying to reach the server…' : 'Loading receipt…'} />
      </PublicShell>
    )
  }

  const status = receipt.invoiceStatus
  const paid = status === 'paid'
  const tone = paid ? 'ok' : status === 'open' ? 'pending' : 'bad'
  const label = paid ? 'Paid' : status === 'open' ? 'Awaiting payment' : status

  return (
    <PublicShell demo={demo}>
      <p className="eyebrow">Receipt · invoice {invoiceId.slice(0, 8)}</p>
      <h1>{paid ? 'Payment received' : status === 'open' ? 'Not paid yet' : `Invoice ${status}`}</h1>

      <div className="card card-tint pay-card">
        <div className="pay-card-head">
          <p className="card-label">{paid ? 'Paid' : 'Amount'}</p>
          <span className="status" data-tone={tone}>
            {label}
          </span>
        </div>
        <p className="amount amount-xl">
          {formatUsdc(receipt.amountBase)} <span>USDC</span>
        </p>
      </div>

      {receipt.signature !== null && (
        <Signature value={receipt.signature} simulated={source.simulated} />
      )}
      {status === 'open' && (
        <p className="loading" role="status">
          This page updates once the payment is confirmed.
        </p>
      )}

      {ownerHref ? (
        <>
          <Link href={ownerHref} className="btn btn-primary">
            View full breakdown
          </Link>
          <p className="hint center">Only you can see where this payment went.</p>
        </>
      ) : (
        <button
          type="button"
          className="btn btn-primary"
          onClick={async () => setCopied(await copyText(window.location.href))}
        >
          {copied ? 'Receipt link copied' : 'Copy receipt link'}
        </button>
      )}
    </PublicShell>
  )
}
