import { ApiRequestError, apiFetch } from '../lib/api.ts'
import type {
  CreateDestinationRequest,
  CreateInvoiceRequest,
  InvoiceResponse,
  PrepareRuleRequest,
  PrepareRuleResponse,
  VerifyResponse,
} from '../lib/contract.ts'
import { readLiveSession, writeLiveSession } from './liveSession.ts'
import type {
  CurrentRule,
  Destination,
  InvoiceListItem,
  OwnerReceipt,
  Recipient,
  RecipientApi,
} from './types.ts'

/** Thrown when a live step needs something the frontend does not have yet. */
export class LiveStepUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LiveStepUnavailableError'
  }
}

/** Frontend checkout URL for an invoice. The API's own `link` points at the API host. */
function frontendLink(invoice: InvoiceResponse): string {
  const path = new URL(invoice.link, window.location.origin).pathname
  return `${window.location.origin}${path}`
}

/**
 * Signed-in recipient calls against the deployed API (VITE_API_BASE_URL), with the token from
 * POST /auth/verify (or a Privy access token) as `Authorization: Bearer`. Errors are thrown as
 * ApiRequestError and shown by the screens; nothing falls back to sample data.
 */
export function createLiveRecipientApi(): RecipientApi {
  const token = () => {
    const session = readLiveSession()
    if (!session) throw new ApiRequestError(401, 'UNAUTHORIZED', 'Sign in again to continue.')
    return session.token
  }
  const authed = <T>(path: string, init: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown } = {}) =>
    apiFetch<T>(path, { ...init, token: token() })

  return {
    simulated: false,

    async getSession() {
      const session = readLiveSession()
      return session ? { mode: 'live', recipient: session.recipient } : null
    },

    async adoptLogin(result: VerifyResponse) {
      writeLiveSession({ token: result.token, recipient: result.recipient })
      return { mode: 'live', recipient: result.recipient }
    },

    async signOut() {
      writeLiveSession(null)
    },

    async setHandle(handle) {
      const recipient = await authed<Recipient>('/me/handle', { method: 'PUT', body: { handle } })
      const session = readLiveSession()
      if (session) writeLiveSession({ ...session, recipient })
      return recipient
    },

    listDestinations: () => authed<Destination[]>('/destinations'),

    createDestination: (request: CreateDestinationRequest) =>
      authed<Destination>('/destinations', { method: 'POST', body: request }),

    async getCurrentRule() {
      try {
        return await authed<CurrentRule>('/rules/current')
      } catch (err) {
        if (err instanceof ApiRequestError && err.code === 'NO_RULE') return null
        throw err
      }
    },

    prepareRule: (request: PrepareRuleRequest) =>
      authed<PrepareRuleResponse>('/rules/prepare', { method: 'POST', body: request }),

    async confirmRule() {
      // POST /rules/confirm needs the wallet's signature of the prepared transaction(s), sent
      // on-chain first. Wallet transaction signing is a separate decision, so stop here.
      throw new LiveStepUnavailableError(
        'The server accepted this split, but registering it needs a wallet transaction signature, which isn’t connected yet.',
      )
    },

    async createInvoice(request: CreateInvoiceRequest) {
      const invoice = await authed<InvoiceResponse>('/invoices', { method: 'POST', body: request })
      return { ...invoice, link: frontendLink(invoice) }
    },

    async listInvoices() {
      const invoices = await authed<InvoiceResponse[]>('/invoices')
      // GET /invoices does not return the memo.
      return invoices.map((invoice): InvoiceListItem => ({ ...invoice, link: frontendLink(invoice), memo: null }))
    },

    getInvoiceReceipt: (invoiceId: string) =>
      authed<OwnerReceipt>(`/invoices/${encodeURIComponent(invoiceId)}/receipt/full`),
  }
}
