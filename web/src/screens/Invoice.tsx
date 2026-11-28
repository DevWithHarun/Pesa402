import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from '../components/Link.tsx'
import { Notice } from '../components/Shell.tsx'
import { api } from '../data/index.ts'
import type { InvoiceListItem, Session } from '../data/types.ts'
import type { InvoiceResponse } from '../lib/contract.ts'
import { copyText, errorMessage } from '../lib/format.ts'
import { formatUsdc, isPositive, parseUsdc } from '../lib/money.ts'
import { checkoutPath, invoiceDetailPath } from '../router.ts'

/** In-app path of an invoice's checkout link (the link itself is absolute). */
function pathOf(link: string): string {
  return new URL(link, window.location.origin).pathname
}

export function Invoice({ session }: { session: Session }) {
  const handle = session.recipient.handle ?? ''
  const [amount, setAmount] = useState('')
  const [memo, setMemo] = useState('')
  const [created, setCreated] = useState<InvoiceResponse | null>(null)
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)
  const [history, setHistory] = useState<InvoiceListItem[]>([])
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .listInvoices()
      .then((list) => {
        if (!cancelled) {
          setHistory(list)
          setHistoryError(null)
        }
      })
      .catch((err: unknown) => {
        // The form still works, but say the list could not load rather than show nothing.
        if (!cancelled) setHistoryError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [created])

  const amountBase = parseUsdc(amount)
  const valid = amountBase !== null && isPositive(amountBase)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!valid || amountBase === null) return
    setBusy(true)
    setError(null)
    try {
      const invoice = await api.createInvoice({
        amountBase,
        ...(memo.trim() ? { memo: memo.trim() } : {}),
        expiresInSeconds: 3600,
      })
      setCreated(invoice)
      setCopied(null)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    if (!created) return
    setCopied((await copyText(created.link)) ? 'yes' : 'failed')
  }

  const startNew = () => {
    setCreated(null)
    setAmount('')
    setMemo('')
    setCopied(null)
  }

  const earlier = history.filter((item) => item.id !== created?.id)

  return (
    <>
      <p className="eyebrow">Step 4 of 4</p>
      {created ? (
        <>
          <h1>Invoice ready</h1>
          <p className="lede">Send this link to your client. It opens the payment page directly.</p>

          <div className="card card-tint">
            <p className="card-label">Invoice for @{handle}</p>
            <p className="amount">
              {formatUsdc(created.amountBase)} <span>USDC</span>
            </p>
            <input
              className="input input-mono link-field"
              value={created.link}
              readOnly
              onFocus={(event) => event.target.select()}
              aria-label="Checkout link"
            />
          </div>

          <button type="button" className="btn btn-primary" onClick={copy}>
            {copied === 'yes' ? 'Link copied' : 'Copy checkout link'}
          </button>
          {copied === 'failed' && (
            <Notice tone="info">Couldn't reach the clipboard. Select the link above and copy it.</Notice>
          )}
          <a
            className="btn btn-secondary"
            href={pathOf(created.link)}
            target="_blank"
            rel="noreferrer"
          >
            Open checkout in a new tab
          </a>
          <button type="button" className="btn btn-ghost" onClick={startNew}>
            Create another invoice
          </button>
        </>
      ) : (
        <form onSubmit={submit} noValidate>
          <h1>Request a payment</h1>
          <p className="lede">Enter what you're owed. You'll get a link your client can pay.</p>

          <label className="field">
            <span className="field-label">Amount</span>
            <span className="input-group input-group-large">
              <input
                className="input"
                value={amount}
                onChange={(event) => {
                  setAmount(event.target.value)
                  setError(null)
                }}
                inputMode="decimal"
                placeholder="0.00"
                autoFocus
              />
              <span className="input-affix">USDC</span>
            </span>
            {amount !== '' && !valid && (
              <span className="hint hint-error">Enter an amount above 0, up to 6 decimals.</span>
            )}
          </label>

          <label className="field">
            <span className="field-label">
              What's it for? <span className="muted">(optional)</span>
            </span>
            <input
              className="input"
              value={memo}
              onChange={(event) => setMemo(event.target.value)}
              placeholder="Logo design, March"
              maxLength={140}
            />
          </label>

          {error && <Notice tone="error">{error}</Notice>}

          <button type="submit" className="btn btn-primary" disabled={!valid || busy}>
            {busy ? 'Creating…' : 'Create invoice'}
          </button>
        </form>
      )}

      {historyError && <Notice tone="error">Couldn’t load earlier invoices: {historyError}</Notice>}

      {earlier.length > 0 && (
        <section className="section">
          <h2>Earlier invoices</h2>
          <ul className="list">
            {earlier.map((item) => (
              <li key={item.id} className="list-row">
                <Link
                  className="invoice-row"
                  href={item.status === 'paid' ? invoiceDetailPath(item.id) : checkoutPath(handle, item.id)}
                >
                  <span>
                    <span className="dest-label">{formatUsdc(item.amountBase)} USDC</span>
                    <span className="dest-detail">{item.memo ?? 'No note'}</span>
                  </span>
                  <span className="status" data-tone={item.status === 'paid' ? 'ok' : item.status === 'open' ? 'pending' : 'bad'}>
                    {item.status}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
