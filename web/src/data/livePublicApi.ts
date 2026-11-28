import { ApiRequestError, apiRequest } from '../lib/api.ts'
import type { InvoiceStatus } from './types.ts'
import type { PublicApi, PublicCheckout, PublicReceipt } from './publicTypes.ts'

// Payer-facing calls against the deployed API. No auth, and every response is reduced to the
// public shapes field by field: anything else the backend sends (memo in the x402 description,
// a full split from an older receipt route) is dropped here and never reaches a component.

const STATUSES: readonly InvoiceStatus[] = ['open', 'paid', 'cancelled', 'expired']
const isStatus = (value: unknown): value is InvoiceStatus =>
  typeof value === 'string' && (STATUSES as readonly string[]).includes(value)

const enc = encodeURIComponent

function apiError(status: number, data: unknown, fallback: string): ApiRequestError {
  const error = (data as { error?: { code?: string; message?: string } } | null)?.error
  return new ApiRequestError(status, error?.code ?? 'UNKNOWN', error?.message ?? fallback)
}

/** GET /invoices/:id/receipt -> { invoiceId, invoiceStatus, amountBase, signature }. */
async function fetchPublicReceipt(invoiceId: string): Promise<PublicReceipt> {
  const { status, data } = await apiRequest(`/invoices/${enc(invoiceId)}/receipt`)
  if (status !== 200) throw apiError(status, data, 'Receipt not found')
  const body = data as Record<string, unknown>
  if (!isStatus(body.invoiceStatus) || typeof body.amountBase !== 'string') {
    throw new ApiRequestError(502, 'BAD_RESPONSE', 'Unexpected receipt response')
  }
  return {
    invoiceId: String(body.invoiceId ?? invoiceId),
    invoiceStatus: body.invoiceStatus,
    amountBase: body.amountBase,
    signature: typeof body.signature === 'string' ? body.signature : null,
  }
}

/**
 * GET /pay/@handle/:id, the x402 resource. Without a payment header it answers:
 *   402  open: amount in accepts[0].maxAmountRequired (USDC base units)
 *   409  INVOICE_NOT_OPEN ("Invoice is paid" / "cancelled")
 *   410  INVOICE_EXPIRED
 *   404  unknown handle or invoice (the handle is checked against the invoice here)
 * Note: the backend creates a lazy invoice on-chain the first time this route is requested.
 */
async function fetchCheckout(handle: string, invoiceId: string): Promise<PublicCheckout> {
  const cleanHandle = handle.replace(/^@/, '').toLowerCase()
  const { status, data } = await apiRequest(`/pay/@${enc(cleanHandle)}/${enc(invoiceId)}`)

  if (status === 402) {
    const accepts = (data as { accepts?: { maxAmountRequired?: unknown }[] } | null)?.accepts
    const amount = accepts?.[0]?.maxAmountRequired
    if (typeof amount !== 'string' || !/^\d+$/.test(amount)) {
      throw new ApiRequestError(502, 'BAD_RESPONSE', 'Payment terms are missing an amount')
    }
    return { invoiceId, handle: cleanHandle, amountBase: amount, invoiceStatus: 'open' }
  }

  if (status === 409 || status === 410) {
    // Not payable any more: the public receipt has the amount and the final status.
    const receipt = await fetchPublicReceipt(invoiceId)
    return {
      invoiceId,
      handle: cleanHandle,
      amountBase: receipt.amountBase,
      invoiceStatus: status === 410 ? 'expired' : receipt.invoiceStatus,
    }
  }

  throw apiError(status, data, 'Invoice not found')
}

export function createLivePublicApi(): PublicApi {
  return {
    // The deployed backend runs simulated payouts on a mock or devnet chain.
    simulated: true,
    getCheckout: fetchCheckout,
    getReceipt: fetchPublicReceipt,
    // No in-browser payment yet: payers use an x402 client or agent against the /pay URL.
  }
}
