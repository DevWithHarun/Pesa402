import { ApiRequestError, apiFetch } from '../lib/api.ts'
import type {
  CreateDestinationRequest,
  CreateInvoiceRequest,
  InvoiceResponse,
  PrepareRuleRequest,
  PrepareRuleResponse,
  VerifyResponse,
} from '../lib/contract.ts'
import { getAuthHooks, readLiveSession, writeLiveSession } from './liveSession.ts'
import type {
  CurrentRule,
  Destination,
  InvoiceListItem,
  OwnerReceipt,
  Recipient,
  RecipientApi,
} from './types.ts'

/** Frontend checkout URL for an invoice. The API's own `link` points at the API host. */
function frontendLink(invoice: InvoiceResponse): string {
  const path = new URL(invoice.link, window.location.origin).pathname
  return `${window.location.origin}${path}`
}

/**
 * Signed-in recipient calls against the deployed API (VITE_API_BASE_URL), with the Privy access
 * token as `Authorization: Bearer`. Errors are thrown as
 * ApiRequestError and shown by the screens; nothing falls back to sample data.
 */
export function createLiveRecipientApi(): RecipientApi {
  const ruleSignatures = new Map<number, { signature?: string; perSignature?: string }>()

  // A fresh token per call: Privy access tokens are short-lived, so ask the provider first and
  // fall back to the token stored at sign-in.
  const token = async () => {
    const session = readLiveSession()
    if (!session) throw new ApiRequestError(401, 'UNAUTHORIZED', 'Sign in again to continue.')
    const fresh = await getAuthHooks()?.getToken().catch(() => null)
    return fresh ?? session.token
  }
  const authed = async <T>(
    path: string,
    init: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown } = {},
  ): Promise<T> => apiFetch<T>(path, { ...init, token: await token() })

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
      ruleSignatures.clear()
      await getAuthHooks()?.signOut().catch(() => undefined)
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

    async confirmRule({ ruleVersion, baseUnsignedTx, perUnsignedTx }) {
      const auth = getAuthHooks()
      if (!auth) throw new Error('Privy transaction signing is unavailable. Refresh the page and sign in again.')

      const signatures = ruleSignatures.get(ruleVersion) ?? {}
      if (!signatures.signature) {
        signatures.signature = await auth.submitSolanaTransaction(baseUnsignedTx, 'l1')
        ruleSignatures.set(ruleVersion, signatures)
      }
      if (perUnsignedTx && !signatures.perSignature) {
        signatures.perSignature = await auth.submitSolanaTransaction(perUnsignedTx, 'tee')
        ruleSignatures.set(ruleVersion, signatures)
      }

      const result = await authed<{ ok: true }>('/rules/confirm', {
        method: 'POST',
        body: {
          ruleVersion,
          signature: signatures.signature,
          ...(signatures.perSignature ? { perSignature: signatures.perSignature } : {}),
        },
      })
      ruleSignatures.delete(ruleVersion)
      return result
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
