import type { PublicReceiptResponse } from '../lib/contract.ts'

// PUBLIC VIEW CONTRACT (confirmed by Harun, matching the backend's public receipt route).
// These are the only shapes the payer-facing screens may receive. They come from
// PublicReceiptResponse, so allocations, destinations, memos and payout details can never
// reach a public component. Do not extend them from the recipient types.

/** Public receipt. GET /invoices/:id/receipt, no auth: amount, status, signature. */
export type PublicReceipt = PublicReceiptResponse

/** Checkout: who is being paid and how much. Handle from the URL plus the public receipt. */
export interface PublicCheckout
  extends Pick<PublicReceiptResponse, 'invoiceId' | 'invoiceStatus' | 'amountBase'> {
  handle: string
}

/** Unauthenticated calls. Checkout and the public receipt use only this. */
export interface PublicApi {
  /** True when payments are simulated, so public screens can label signatures. */
  readonly simulated: boolean

  /** Live: GET /invoices/:id/receipt, paired with the handle from the checkout URL. */
  getCheckout(handle: string, invoiceId: string): Promise<PublicCheckout>
  /**
   * Demo only: stands in for an x402 payment (GET /pay/@handle/:id with X-PAYMENT).
   * Absent on the live backend, where payers use an x402 client or agent.
   */
  payDemo?(handle: string, invoiceId: string): Promise<{ invoiceId: string }>
  getReceipt(invoiceId: string): Promise<PublicReceipt> // GET /invoices/:id/receipt
}
