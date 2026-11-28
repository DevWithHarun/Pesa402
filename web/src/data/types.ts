import type {
  CreateDestinationRequest,
  CreateInvoiceRequest,
  DestinationResponse,
  InvoiceResponse,
  PrepareRuleRequest,
  PrepareRuleResponse,
  ReceiptResponse,
  VerifyResponse,
} from '../lib/contract.ts'

export type DestinationKind = DestinationResponse['kind']
export type InvoiceStatus = InvoiceResponse['status']
export type PayoutStatus = ReceiptResponse['payouts'][number]['status']
export type RuleShare = PrepareRuleRequest['shares'][number]
export type Recipient = VerifyResponse['recipient']

export interface Session {
  /** 'demo' = fictional data in this browser. 'live' = signed in through the real backend. */
  mode: 'demo' | 'live'
  recipient: Recipient
}

/** DestinationResponse plus a masked phone hint. The API never returns the full number. */
export interface Destination extends DestinationResponse {
  payoutHint?: string
}

export interface NamedShare extends RuleShare {
  label: string
  kind: DestinationKind
}

/** Shape of GET /rules/current. */
export interface CurrentRule {
  version: number
  onchainPda: string
  shares: NamedShare[]
}

/**
 * What the payer sees. The API's 402 response carries the amount and description;
 * the split shown here needs a public route before this can go live.
 */
export interface CheckoutView {
  invoiceId: string
  handle: string
  amountBase: string
  memo: string | null
  status: InvoiceStatus
  expiresAt: string | null
  shares: Omit<NamedShare, 'destinationId'>[]
}

export interface InvoiceListItem extends InvoiceResponse {
  memo: string | null
}

/**
 * Everything the screens need from the backend. Phase 2 uses the mock in mockApi.ts;
 * a live implementation calls apiFetch() against the routes in api/API.md.
 */
export interface PesaApi {
  /** True when settlement and payouts are simulated, so screens can label results. */
  readonly simulated: boolean

  getSession(): Promise<Session | null>
  startDemo(): Promise<Session>
  /** Called with the result of the real login (POST /auth/verify). */
  adoptLogin(result: VerifyResponse): Promise<Session>
  signOut(): Promise<void>

  setHandle(handle: string): Promise<Recipient> // PUT /me/handle
  listDestinations(): Promise<Destination[]> // GET /destinations
  createDestination(request: CreateDestinationRequest): Promise<Destination> // POST /destinations

  getCurrentRule(): Promise<CurrentRule | null> // GET /rules/current
  prepareRule(request: PrepareRuleRequest): Promise<PrepareRuleResponse> // POST /rules/prepare
  confirmRule(request: { ruleVersion: number; signature: string }): Promise<{ ok: true }> // POST /rules/confirm

  createInvoice(request: CreateInvoiceRequest): Promise<InvoiceResponse> // POST /invoices
  listInvoices(): Promise<InvoiceListItem[]> // GET /invoices

  getCheckout(handle: string, invoiceId: string): Promise<CheckoutView> // GET /pay/@handle/:id
  payDemo(handle: string, invoiceId: string): Promise<{ invoiceId: string }> // GET /pay/... with X-PAYMENT
  getReceipt(invoiceId: string): Promise<ReceiptResponse> // GET /invoices/:id/receipt
}
