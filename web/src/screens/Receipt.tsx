import { useEffect, useState } from 'react'
import { Link } from '../components/Link.tsx'
import { Loading, PublicShell } from '../components/Shell.tsx'
import { Signature } from '../components/Signature.tsx'
import { publicApi } from '../data/public.ts'
import type { PublicReceipt } from '../data/publicTypes.ts'
import { copyText } from '../lib/format.ts'
import { formatUsdc } from '../lib/money.ts'

const POLL_MS = 1000

interface ReceiptProps {
  invoiceId: string
  /**
   * Set by the router only when the viewer is the signed-in recipient who owns this invoice.
   * It is just a link: the private breakdown itself loads on the authenticated screen.
   */
  ownerHref?: string
}

// PUBLIC SCREEN. Shows amount, status and the transaction signature.
// It only ever sees PublicReceipt: no allocations, no destinations, no payout details.
export function Receipt({ invoiceId, ownerHref }: ReceiptProps) {
  const [receipt, setReceipt] = useState<PublicReceipt | null>(null)
  const [missing, setMissing] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    const poll = async () => {
      try {
        const next = await publicApi.getReceipt(invoiceId)
        if (cancelled) return
        setReceipt(next)
        // Paid but not yet settled: keep checking until the signature arrives.
        if (next.invoiceStatus === 'paid' && next.signature === null) {
          timer = window.setTimeout(poll, POLL_MS)
        }
      } catch {
        if (!cancelled) setMissing(true)
      }
    }
    void poll()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [invoiceId])

  if (missing) {
    return (
      <PublicShell>
        <h1>Receipt not found</h1>
        <p className="lede">Demo receipts only exist in the browser that created the invoice.</p>
        <Link href="/" className="btn btn-secondary">
          Go to Pesa402
        </Link>
      </PublicShell>
    )
  }

  if (!receipt) {
    return (
      <PublicShell>
        <Loading label="Loading receipt…" />
      </PublicShell>
    )
  }

  const paid = receipt.invoiceStatus === 'paid'
  const settled = paid && receipt.signature !== null

  return (
    <PublicShell>
      <p className="eyebrow">Receipt · invoice {invoiceId.slice(0, 8)}</p>
      <h1>{paid ? 'Payment received' : `Invoice ${receipt.invoiceStatus}`}</h1>

      <div className="card card-tint pay-card">
        <div className="pay-card-head">
          <p className="card-label">{paid ? 'Paid' : 'Amount'}</p>
          <span
            className="status"
            data-tone={settled ? 'ok' : receipt.invoiceStatus === 'open' || paid ? 'pending' : 'bad'}
          >
            {settled ? 'Settled' : paid ? 'Settling…' : receipt.invoiceStatus}
          </span>
        </div>
        <p className="amount amount-xl">
          {formatUsdc(receipt.amountBase)} <span>USDC</span>
        </p>
      </div>

      {paid &&
        (receipt.signature !== null ? (
          <Signature value={receipt.signature} simulated={publicApi.simulated} />
        ) : (
          <Loading label="Waiting for the payment to settle…" />
        ))}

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
