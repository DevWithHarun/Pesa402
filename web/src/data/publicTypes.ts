import type { InvoiceResponse } from '../lib/contract.ts'

// PUBLIC VIEW CONTRACT (confirmed by Harun).
// These are the only shapes the payer-facing screens may receive. They are separate types,
// built field by field, so allocations, destinations, memos and payout details can never
// reach a public component by accident. Do not extend them from the recipient types.

type InvoiceStatus = InvoiceResponse['status']

/** Checkout: who is being paid and how much. Nothing else. */
export interface PublicCheckout {
  invoiceId: string
  handle: string
  amountBase: string
  status: InvoiceStatus
}

/** Public receipt: amount, status and the transaction signature. Nothing else. */
export interface PublicReceipt {
  invoiceId: string
  amountBase: string
  status: InvoiceStatus
  /** Null until the payment has settled. */
  signature: string | null
  /** True when the signature is not a real on-chain transaction. */
  simulated: boolean
}

/** Unauthenticated calls. Checkout and the public receipt use only this. */
export interface PublicApi {
  /** True when payments are simulated, so public screens can say so. */
  readonly simulated: boolean

  getCheckout(handle: string, invoiceId: string): Promise<PublicCheckout> // GET /pay/@handle/:id
  /** Demo only: stands in for an x402 payment (X-PAYMENT header). */
  payDemo(handle: string, invoiceId: string): Promise<{ invoiceId: string }>
  getReceipt(invoiceId: string): Promise<PublicReceipt>
}
