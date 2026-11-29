import { useEffect, useState } from 'react'
import { Loading, Notice } from '../components/Shell.tsx'
import { api } from '../data/index.ts'
import type { CurrentRule, Destination, RuleShare } from '../data/types.ts'
import type { PrepareRuleResponse } from '../lib/contract.ts'
import { errorMessage } from '../lib/format.ts'
import { formatUsdc, parseUsdc } from '../lib/money.ts'
import {
  BPS_TOTAL,
  MAX_SHARES,
  formatBps,
  parsePercentToBps,
  splitAmount,
  totalBps,
} from '../lib/split.ts'
import { navigate } from '../router.ts'
import { DestinationSummary } from './Destinations.tsx'

interface Row {
  included: boolean
  percent: string
}

function initialRows(destinations: Destination[], rule: CurrentRule | null): Record<string, Row> {
  const rows: Record<string, Row> = {}
  if (rule) {
    for (const destination of destinations) {
      const share = rule.shares.find((item) => item.destinationId === destination.id)
      rows[destination.id] = { included: !!share, percent: share ? formatBps(share.bps) : '' }
    }
    return rows
  }
  // No rule yet: start from an even split the recipient can adjust.
  const count = Math.min(destinations.length, MAX_SHARES)
  const even = Math.floor(100 / count)
  destinations.forEach((destination, index) => {
    const included = index < count
    const percent = index === 0 ? 100 - even * (count - 1) : even
    rows[destination.id] = { included, percent: included ? String(percent) : '' }
  })
  return rows
}

export function RuleEditor() {
  const [destinations, setDestinations] = useState<Destination[] | null>(null)
  const [rows, setRows] = useState<Record<string, Row>>({})
  const [sample, setSample] = useState('100')
  const [busy, setBusy] = useState(false)
  const [pendingApproval, setPendingApproval] = useState<PrepareRuleResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    Promise.all([api.listDestinations(), api.getCurrentRule()])
      .then(([list, rule]) => {
        if (cancelled) return
        setRows(initialRows(list, rule))
        setDestinations(list)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (destinations === null) return error ? <Notice tone="error">{error}</Notice> : <Loading />

  const included = destinations.filter((destination) => rows[destination.id]?.included)
  const bpsById = new Map(
    included.map((destination) => [destination.id, parsePercentToBps(rows[destination.id].percent)]),
  )
  const everyShareValid = included.every((destination) => {
    const bps = bpsById.get(destination.id)
    return bps !== null && bps !== undefined && bps >= 1 && bps <= BPS_TOTAL
  })

  // The largest share takes the rounding remainder (first one wins a tie).
  let residualId: string | null = null
  let largest = 0
  for (const destination of included) {
    const bps = bpsById.get(destination.id) ?? 0
    if (bps > largest) {
      largest = bps
      residualId = destination.id
    }
  }

  const shares: RuleShare[] = included.map((destination) => ({
    destinationId: destination.id,
    bps: bpsById.get(destination.id) ?? 0,
    isResidual: destination.id === residualId,
  }))
  const total = totalBps(shares)
  const sampleBase = parseUsdc(sample)
  const previews = sampleBase ? splitAmount(sampleBase, shares) : null

  const tooMany = included.length > MAX_SHARES
  const canApprove =
    included.length >= 1 && !tooMany && everyShareValid && total === BPS_TOTAL && !busy

  let status: string
  if (included.length === 0) status = 'Choose at least one destination.'
  else if (tooMany) status = `A rule can have at most ${MAX_SHARES} destinations.`
  else if (!everyShareValid) status = 'Give every chosen destination a share above 0%.'
  else if (total < BPS_TOTAL) status = `${formatBps(BPS_TOTAL - total)}% still unassigned.`
  else if (total > BPS_TOTAL) status = `${formatBps(total - BPS_TOTAL)}% over. Reduce a share.`
  else status = 'Adds up to 100%. Ready to approve.'

  const update = (id: string, patch: Partial<Row>) => {
    if (pendingApproval) return
    setRows((current) => ({ ...current, [id]: { ...current[id], ...patch } }))
    setError(null)
  }

  const approve = async () => {
    if (!canApprove) return
    setBusy(true)
    setError(null)
    try {
      const prepared = pendingApproval ?? (await api.prepareRule({ shares }))
      if (!pendingApproval) setPendingApproval(prepared)
      await api.confirmRule({
        ruleVersion: prepared.ruleVersion,
        baseUnsignedTx: prepared.baseUnsignedTx,
        perUnsignedTx: prepared.perUnsignedTx,
      })
      navigate('/invoice')
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <>
      <p className="eyebrow">Step 3 of 4</p>
      <h1>Set your split</h1>
      <p className="lede">
        Every payment is divided this way before it reaches you. Only you see this split: payers
        see your handle and the amount.
      </p>

      <div className="split-layout">
        <section className="split-inputs-col" aria-label="Shares">
          <label className="field field-inline">
            <span className="field-label">Preview with</span>
            <span className="input-group input-group-small">
              <input
                className="input"
                value={sample}
                onChange={(event) => setSample(event.target.value)}
                disabled={busy || pendingApproval !== null}
                inputMode="decimal"
                aria-label="Preview amount in USDC"
              />
              <span className="input-affix">USDC</span>
            </span>
          </label>

          <ul className="list">
            {destinations.map((destination) => {
              const row = rows[destination.id]
              return (
                <li key={destination.id} className="list-row split-row" data-off={!row.included}>
                  <label className="split-check">
                    <input
                      type="checkbox"
                      checked={row.included}
                      disabled={busy || pendingApproval !== null}
                      onChange={(event) =>
                        update(destination.id, { included: event.target.checked })
                      }
                      aria-label={`Include ${destination.label}`}
                    />
                    <DestinationSummary destination={destination} />
                  </label>
                  {row.included && (
                    <span className="input-group input-group-small">
                      <input
                        className="input"
                        value={row.percent}
                        disabled={busy || pendingApproval !== null}
                        onChange={(event) => update(destination.id, { percent: event.target.value })}
                        inputMode="decimal"
                        placeholder="0"
                        aria-label={`Percent for ${destination.label}`}
                      />
                      <span className="input-affix">%</span>
                    </span>
                  )}
                </li>
              )
            })}
          </ul>
        </section>

        <aside
          className="summary"
          data-state={total === BPS_TOTAL ? 'ok' : total > BPS_TOTAL ? 'over' : 'under'}
          aria-label="Live allocation"
        >
          <p className="card-label">
            Live allocation{sampleBase ? ` of ${formatUsdc(sampleBase)} USDC` : ''}
          </p>

          <div className="alloc-bar" aria-hidden="true">
            {shares.map((share, index) => (
              <span
                key={share.destinationId}
                data-slot={index % 5}
                style={{ flexGrow: Math.max(share.bps, 0) }}
              />
            ))}
            {total < BPS_TOTAL && <span data-slot="empty" style={{ flexGrow: BPS_TOTAL - total }} />}
          </div>

          {included.length > 0 ? (
            <ul className="summary-rows">
              {included.map((destination, index) => (
                <li key={destination.id}>
                  <span className="summary-dot" data-slot={index % 5} />
                  <span className="summary-name">{destination.label}</span>
                  <span className="summary-pct">{formatBps(shares[index].bps)}%</span>
                  <span className="summary-amount">
                    {previews ? `${formatUsdc(previews[index])} USDC` : '—'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">Nothing selected yet.</p>
          )}

          <div className="total-head">
            <span>Total</span>
            <strong>{formatBps(total)}%</strong>
          </div>
          <p className="total-status" role="status">
            {status}
          </p>

          {error && <Notice tone="error">{error}</Notice>}

          <button
            type="button"
            className="btn btn-primary"
            onClick={approve}
            disabled={!canApprove}
          >
            {busy ? 'Approving…' : pendingApproval ? 'Retry split approval' : 'Approve split'}
          </button>
          {pendingApproval && (
            <p className="hint center">
              The prepared transaction is being reused. Finish or retry this approval before changing the split.
            </p>
          )}
          <p className="hint center">The server checks the split before it is registered.</p>
        </aside>
      </div>
    </>
  )
}
