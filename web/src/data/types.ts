import type {
  CreateDestinationRequest,
  CreateInvoiceRequest,
  DestinationResponse,
  InvoiceResponse,
  PrepareRuleRequest,
  PrepareRuleResponse,
  PrivateReceiptResponse,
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

export interface InvoiceListItem extends InvoiceResponse {
  memo: string | null
}

/**
 * Authenticated recipient calls. Phase 2 uses the mock in mockApi.ts; a live implementation
 * calls apiFetch() against the routes in api/API.md. Payer-facing screens must not use this:
 * they get PublicApi from ./public.ts.
 */
export interface RecipientApi {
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
  /** Full breakdown (allocations and payouts) of one of the recipient's own invoices. */
  getInvoiceReceipt(invoiceId: string): Promise<PrivateReceiptResponse>
}
