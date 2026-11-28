import { useEffect, useState } from 'react'
import type { PublicApi, PublicReceipt } from './publicTypes.ts'

export const RECEIPT_POLL_MS = 3000

/** Final for the payer: nothing more will change on the public receipt. */
export function isFinalReceipt(receipt: PublicReceipt): boolean {
  if (receipt.invoiceStatus === 'paid') return receipt.signature !== null
  return receipt.invoiceStatus === 'cancelled' || receipt.invoiceStatus === 'expired'
}

interface Options {
  /** Poll while true. Turn it on once a payment is pending. */
  enabled: boolean
  intervalMs?: number
}

/**
 * Polls GET /invoices/:id/receipt (through the public API) every few seconds.
 * Stops on a final status or when the component unmounts, and skips polls while the tab is
 * hidden, resuming as soon as it is visible again.
 */
export function usePublicReceipt(
  source: PublicApi,
  invoiceId: string,
  { enabled, intervalMs = RECEIPT_POLL_MS }: Options,
) {
  const [receipt, setReceipt] = useState<PublicReceipt | null>(null)
  const [error, setError] = useState<unknown>(null)

  useEffect(() => {
    if (!enabled) return
    let stopped = false
    let timer: number | undefined
    let inFlight = false

    const schedule = () => {
      if (!stopped) timer = window.setTimeout(tick, intervalMs)
    }

    const tick = async () => {
      if (stopped || inFlight) return
      if (document.hidden) return // resumed by the visibilitychange listener
      inFlight = true
      try {
        const next = await source.getReceipt(invoiceId)
        if (stopped) return
        setReceipt(next)
        setError(null)
        if (isFinalReceipt(next)) {
          stopped = true
          return
        }
      } catch (err) {
        if (stopped) return
        setError(err) // keep polling: a cold-starting backend or a blip should not end the wait
      } finally {
        inFlight = false
      }
      schedule()
    }

    const onVisible = () => {
      if (!document.hidden && !stopped && !inFlight) {
        window.clearTimeout(timer)
        void tick()
      }
    }

    document.addEventListener('visibilitychange', onVisible)
    void tick()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [source, invoiceId, enabled, intervalMs])

  return { receipt, error }
}
