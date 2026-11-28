import { useEffect, useState } from 'react'
import { Link } from '../components/Link.tsx'
import { Loading, PublicShell } from '../components/Shell.tsx'
import { api } from '../data/index.ts'
import type { PayoutStatus } from '../data/types.ts'
import type { ReceiptResponse } from '../lib/contract.ts'
import { KIND_LABEL, PAYOUT_LABEL, copyText, shortAddress } from '../lib/format.ts'
import { formatUsdc } from '../lib/money.ts'

const POLL_MS = 1000

function payoutTone(status: PayoutStatus): 'ok' | 'pending' | 'bad' {
  if (status === 'delivered') return 'ok'
  if (status === 'failed' || status === 'expired') return 'bad'
  return 'pending'
}

function isSettled(receipt: ReceiptResponse): boolean {
  if (receipt.invoiceStatus !== 'paid') return true // nothing in flight
  return (
    receipt.distribution !== null &&
    receipt.payouts.every((payout) => payoutTone(payout.status) !== 'pending')
  )
}

function SimulatedTag() {
  return <span className="chip chip-sim">Simulated</span>
}

export function Receipt({ invoiceId }: { invoiceId: string }) {
  const [receipt, setReceipt] = useState<ReceiptResponse | null>(null)
  const [missing, setMissing] = useState(false)
  const [signedIn, setSignedIn] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    const poll = async () => {
      try {
        const next = await api.getReceipt(invoiceId)
        if (cancelled) return
        setReceipt(next)
        // The split and the payout finish at different times, so keep checking until both are final.
        if (!isSettled(next)) timer = window.setTimeout(poll, POLL_MS)
      } catch {
        if (!cancelled) setMissing(true)
      }
    }
    void poll()
    void api.getSession().then((session) => {
      if (!cancelled) setSignedIn(session !== null)
    })
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [invoiceId])

  if (missing) {
    return (
      <PublicShell demo={api.simulated}>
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
      <PublicShell demo={api.simulated}>
        <Loading label="Loading receipt…" />
      </PublicShell>
    )
  }

  const paid = receipt.invoiceStatus === 'paid'
  const { distribution, payouts } = receipt
  const labelFor = (destinationId: string) =>
    distribution?.amounts.find((item) => item.destinationId === destinationId)?.label ??
    'Mobile money'

  return (
    <PublicShell demo={api.simulated}>
      <p className="eyebrow">Receipt · invoice {invoiceId.slice(0, 8)}</p>
      <h1>{paid ? 'Payment received' : `Invoice ${receipt.invoiceStatus}`}</h1>

      <div className="card card-tint pay-card">
        <p className="card-label">{paid ? 'Paid' : 'Amount'}</p>
        <p className="amount amount-xl">
          {formatUsdc(receipt.amountBase)} <span>USDC</span>
        </p>
      </div>

      {paid && (
        <>
          <section className="section">
            <div className="section-head">
              <h2>1. USDC settlement</h2>
              <span className="status" data-tone={distribution ? 'ok' : 'pending'}>
                {distribution ? 'Split on-chain' : 'Splitting…'}
              </span>
            </div>
            <p className="hint">
              The payment is divided by the recipient's rule.{' '}
              {api.simulated && 'In this demo the chain is simulated.'}
            </p>
            {distribution ? (
              <>
                <ul className="list list-readonly">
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
                <p className="meta-line">
                  Transaction <code>{shortAddress(distribution.signature)}</code>
                  {api.simulated && <SimulatedTag />}
                </p>
              </>
            ) : (
              <Loading label="Waiting for the split to confirm…" />
            )}
          </section>

          <section className="section">
            <div className="section-head">
              <h2>2. Mobile money payout</h2>
            </div>
            <p className="hint">
              Separate from settlement: the mobile money share is paid out to the phone afterwards.
            </p>
            {payouts.length === 0 ? (
              <p className="empty">
                {distribution
                  ? 'No mobile money in this split. Everything stays as USDC.'
                  : 'Starts once the split confirms.'}
              </p>
            ) : (
              <ul className="list list-readonly">
                {payouts.map((payout) => (
                  <li key={payout.destinationId} className="list-row alloc-row">
                    <span>
                      <span className="dest-label">{labelFor(payout.destinationId)}</span>
                      <span className="dest-detail">
                        {payout.providerRef ? `Ref ${payout.providerRef}` : 'No reference yet'}
                      </span>
                    </span>
                    <span className="status-stack">
                      <span className="status" data-tone={payoutTone(payout.status)}>
                        {PAYOUT_LABEL[payout.status]}
                      </span>
                      {payout.simulated && <SimulatedTag />}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {signedIn ? (
        <Link href="/invoice" className="btn btn-primary">
          Create another invoice
        </Link>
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
