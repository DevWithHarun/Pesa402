import { useEffect, useState } from 'react'
import { Link } from '../components/Link.tsx'
import { Loading, Notice } from '../components/Shell.tsx'
import { Signature } from '../components/Signature.tsx'
import { api } from '../data/index.ts'
import type { OwnerReceipt, PayoutStatus } from '../data/types.ts'
import { KIND_LABEL, PAYOUT_LABEL } from '../lib/format.ts'
import { formatUsdc } from '../lib/money.ts'
import { receiptPath } from '../router.ts'

const POLL_MS = 1000

function payoutTone(status: PayoutStatus): 'ok' | 'pending' | 'bad' {
  if (status === 'delivered') return 'ok'
  if (status === 'failed' || status === 'expired') return 'bad'
  return 'pending'
}

/** "Delivered" only for a real payout. A simulated payout never claims money reached a phone. */
function payoutLabel(payout: OwnerReceipt['payouts'][number]): string {
  if (payout.simulated && payout.status === 'delivered') return 'Simulated, not delivered'
  return PAYOUT_LABEL[payout.status]
}

function isFinal(receipt: OwnerReceipt): boolean {
  if (receipt.invoiceStatus !== 'paid') return true // nothing in flight
  return (
    receipt.distribution !== null &&
    receipt.payouts.every((payout) => payoutTone(payout.status) !== 'pending')
  )
}

// RECIPIENT SCREEN (behind sign-in). The full breakdown of one of the recipient's own invoices:
// where each share went and how the mobile money payout is doing. Never shown to payers.
export function InvoiceDetail({ invoiceId }: { invoiceId: string }) {
  const [receipt, setReceipt] = useState<OwnerReceipt | null>(null)
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    const poll = async () => {
      try {
        const next = await api.getInvoiceReceipt(invoiceId)
        if (cancelled) return
        setReceipt(next)
        // The split and the payout finish at different times, so keep checking until both are final.
        if (!isFinal(next)) timer = window.setTimeout(poll, POLL_MS)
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
      <>
        <h1>Invoice not found</h1>
        <Notice tone="error">This invoice isn't one of yours.</Notice>
        <Link href="/invoice" className="btn btn-secondary">
          Back to invoices
        </Link>
      </>
    )
  }
  if (!receipt) return <Loading label="Loading breakdown…" />

  const paid = receipt.invoiceStatus === 'paid'
  const { distribution, payouts } = receipt
  const labelFor = (destinationId: string) =>
    distribution?.amounts.find((item) => item.destinationId === destinationId)?.label ??
    'Mobile money'

  return (
    <>
      <p className="eyebrow">Your invoice · {invoiceId.slice(0, 8)}</p>
      <h1>{paid ? 'Where this payment went' : `Invoice ${receipt.invoiceStatus}`}</h1>
      <p className="lede">Private to you. The payer's receipt shows only the amount and status.</p>

      <div className="card card-tint pay-card">
        <p className="card-label">{paid ? 'Received' : 'Amount'}</p>
        <p className="amount amount-xl">
          {formatUsdc(receipt.amountBase)} <span>USDC</span>
        </p>
      </div>

      {paid && (
        <div className="detail-grid">
          <section className="section">
            <div className="section-head">
              <h2>1. Solana payment (USDC)</h2>
              <span className="status" data-tone={distribution ? 'ok' : 'pending'}>
                {distribution ? 'Confirmed on Solana' : 'Confirming…'}
              </span>
            </div>
            <p className="hint">
              The USDC payment is confirmed and split by your rule on Solana. This does not mean
              the mobile money has reached the phone.
            </p>
            {distribution ? (
              <>
                <ul className="list">
                  {distribution.amounts.map((item) => (
                    <li key={item.destinationId} className="list-row alloc-row">
                      <span>
                        <span className="dest-label">{item.label}</span>
                        <span className="dest-detail">{KIND_LABEL[item.kind]}</span>
                      </span>
                      <span className="alloc-amount">{formatUsdc(item.amountBase)} USDC</span>
                    </li>
                  ))}
                </ul>
                <Signature value={distribution.signature} simulated={api.simulated} />
              </>
            ) : (
              <Loading label="Waiting for the split to confirm…" />
            )}
          </section>

          <section className="section">
            <div className="section-head">
              <h2>2. Mobile money delivery</h2>
            </div>
            <p className="hint">
              Tracked separately: the mobile money share is sent to the phone after the Solana
              payment confirms. Only “Delivered” means it reached the phone; a simulated payout is
              labelled as such and never counts as delivered.
            </p>
            {payouts.length === 0 ? (
              <p className="empty">
                {distribution
                  ? 'No mobile money in this split. Everything stays as USDC.'
                  : 'Starts once the split confirms.'}
              </p>
            ) : (
              <ul className="list">
                {payouts.map((payout) => (
                  <li key={payout.destinationId} className="list-row alloc-row">
                    <span>
                      <span className="dest-label">{labelFor(payout.destinationId)}</span>
                      <span className="dest-detail">
                        {payout.providerRef ? `Ref ${payout.providerRef}` : 'No reference yet'}
                      </span>
                    </span>
                    <span className="status-stack">
                      <span
                        className="status"
                        data-tone={payout.simulated && payout.status === 'delivered' ? 'pending' : payoutTone(payout.status)}
                      >
                        {payoutLabel(payout)}
                      </span>
                      {payout.simulated && <span className="chip chip-sim">Simulated</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      <Link href="/invoice" className="btn btn-primary">
        Create another invoice
      </Link>
      {paid && (
        <Link href={receiptPath(invoiceId)} className="btn btn-ghost">
          See the payer's receipt
        </Link>
      )}
    </>
  )
}
