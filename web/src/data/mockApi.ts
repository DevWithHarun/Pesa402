import { ApiRequestError } from '../lib/api.ts'
import type { InvoiceResponse } from '../lib/contract.ts'
import { maskPhone } from '../lib/format.ts'
import { isPositive } from '../lib/money.ts'
import { BPS_TOTAL, MAX_SHARES, splitAmount, totalBps } from '../lib/split.ts'
import type { PublicApi, PublicCheckout, PublicReceipt } from './publicTypes.ts'
import type {
  CurrentRule,
  Destination,
  InvoiceStatus,
  NamedShare,
  OwnerReceipt,
  PayoutStatus,
  RecipientApi,
  Session,
} from './types.ts'

// Demo backend. Everything is fictional and lives in this browser's localStorage,
// so a checkout link opened in another tab of the same browser still resolves.
const STORAGE_KEY = 'pesa402.demo.v2'
const TAKEN_HANDLES = new Set(['admin', 'pesa402', 'support'])

interface StoredInvoice {
  invoice: InvoiceResponse
  recipientId: string
  handle: string
  memo: string | null
  shares: NamedShare[]
  paidAt: number | null
  signature: string | null
}

interface DemoState {
  session: Session | null
  destinations: Destination[]
  rule: CurrentRule | null
  pendingRule: { version: number; shares: NamedShare[] } | null
  invoices: StoredInvoice[]
}

const emptyState = (): DemoState => ({
  session: null,
  destinations: [],
  rule: null,
  pendingRule: null,
  invoices: [],
})

function load(): DemoState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return { ...emptyState(), ...(JSON.parse(raw) as Partial<DemoState>) }
  } catch {
    // Unreadable or blocked storage: start a fresh demo.
  }
  return emptyState()
}

function save(state: DemoState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Storage blocked: the demo still works within this page load.
  }
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** Random base58-looking text. These are NOT real Solana addresses or signatures. */
export function fakeBase58(length = 44): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  return Array.from(bytes, (byte) => BASE58[byte % BASE58.length]).join('')
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const fail = (status: number, code: string, message: string) =>
  new ApiRequestError(status, code, message)

// Mirrors the backend: an invoice reads 'paid' only after the worker confirms the split,
// a few seconds after the payment. Until then a paid-but-unconfirmed invoice still reads 'open'.
function statusOf(stored: StoredInvoice): InvoiceStatus {
  if (stored.paidAt !== null) return Date.now() - stored.paidAt >= SPLIT_AT ? 'paid' : 'open'
  const { expiresAt } = stored.invoice
  if (expiresAt && new Date(expiresAt).getTime() < Date.now()) return 'expired'
  return stored.invoice.status
}

// Simulated timeline after a demo payment, in milliseconds.
const SPLIT_AT = 3000
const PROCESSING_AT = 5000
const DELIVERED_AT = 7500

function payoutStatusAt(elapsed: number): PayoutStatus {
  if (elapsed < SPLIT_AT) return 'awaiting_distribution'
  if (elapsed < PROCESSING_AT) return 'submitted'
  if (elapsed < DELIVERED_AT) return 'processing'
  return 'delivered'
}

export function createMockBackend(): {
  api: RecipientApi
  publicApi: PublicApi
  hasInvoice: (invoiceId: string) => boolean
} {
  let state = load()
  const commit = () => save(state)
  // Re-read before every call so tabs in the same browser stay in sync.
  const sync = () => {
    state = load()
  }

  const requireSession = (): Session => {
    if (!state.session) throw fail(401, 'UNAUTHORIZED', 'Sign in first')
    return state.session
  }

  const findInvoice = (invoiceId: string, handle?: string): StoredInvoice => {
    const stored = state.invoices.find(
      (item) => item.invoice.id === invoiceId && (handle === undefined || item.handle === handle),
    )
    if (!stored) throw fail(404, 'NOT_FOUND', 'Invoice not found')
    return stored
  }

  const api: RecipientApi = {
    simulated: true,

    async getSession() {
      await wait(40)
      sync()
      return state.session
    },

    async startDemo() {
      await wait(250)
      sync()
      if (!state.session) {
        state = {
          ...emptyState(),
          session: {
            mode: 'demo',
            recipient: { id: crypto.randomUUID(), wallet: fakeBase58(), handle: null },
          },
        }
        commit()
      }
      return state.session!
    },

    async adoptLogin(result) {
      // The live adapter keeps result.token in memory for the Authorization header.
      // The demo store deliberately drops it: no auth tokens are stored in this phase.
      state = { ...emptyState(), session: { mode: 'live', recipient: result.recipient } }
      commit()
      return state.session!
    },

    async signOut() {
      state = emptyState()
      commit()
    },

    async setHandle(handle) {
      await wait(300)
      sync()
      const session = requireSession()
      if (!/^[a-z0-9_]{3,24}$/.test(handle)) {
        throw fail(400, 'BAD_REQUEST', 'Use 3 to 24 lowercase letters, numbers or underscores')
      }
      if (TAKEN_HANDLES.has(handle)) throw fail(409, 'HANDLE_TAKEN', 'That handle is already taken')
      session.recipient = { ...session.recipient, handle }
      commit()
      return session.recipient
    },

    async listDestinations() {
      await wait(40)
      sync()
      requireSession()
      return state.destinations
    },

    async createDestination(request) {
      await wait(300)
      sync()
      const session = requireSession()
      // Same rules as POST /destinations: mobile money needs a phone number and settles to the
      // recipient's own wallet; savings and shared destinations need their own wallet address.
      if (request.kind === 'mobile_money') {
        if (!request.payoutMsisdn) {
          throw fail(400, 'MSISDN_REQUIRED', 'Mobile money destinations need a phone number')
        }
      } else if (!request.walletAddress) {
        throw fail(400, 'WALLET_REQUIRED', 'Savings and shared destinations need a wallet address')
      }
      if (state.destinations.length >= 10) {
        throw fail(400, 'TOO_MANY_DESTINATIONS', 'Limit is 10 destinations')
      }
      const destination: Destination = {
        id: crypto.randomUUID(),
        kind: request.kind,
        label: request.label,
        walletAddress: request.walletAddress ?? session.recipient.wallet,
        tokenAccount: fakeBase58(), // the backend derives the USDC token account (ATA)
        verified: false,
        // Only the masked hint is kept, mirroring the API which never returns the number.
        ...(request.payoutMsisdn ? { payoutHint: maskPhone(request.payoutMsisdn) } : {}),
      }
      state.destinations = [...state.destinations, destination]
      commit()
      return destination
    },

    async getCurrentRule() {
      await wait(40)
      sync()
      requireSession()
      return state.rule
    },

    async prepareRule({ shares }) {
      await wait(300)
      sync()
      requireSession()
      if (shares.length < 1 || shares.length > MAX_SHARES) {
        throw fail(400, 'BAD_REQUEST', `A rule needs 1 to ${MAX_SHARES} shares`)
      }
      const total = totalBps(shares)
      if (total !== BPS_TOTAL) {
        throw fail(400, 'BPS_TOTAL', `Shares must total 10000 basis points, got ${total}`)
      }
      if (shares.filter((share) => share.isResidual).length !== 1) {
        throw fail(400, 'RESIDUAL', 'Exactly one share must be the residual')
      }
      const ids = shares.map((share) => share.destinationId)
      if (new Set(ids).size !== ids.length) {
        throw fail(400, 'DUPLICATE_DESTINATION', 'A destination appears twice')
      }
      const named = shares.map((share): NamedShare => {
        const destination = state.destinations.find((item) => item.id === share.destinationId)
        if (!destination) throw fail(400, 'UNKNOWN_DESTINATION', 'A destination is not yours')
        return { ...share, label: destination.label, kind: destination.kind }
      })
      const version = (state.rule?.version ?? 0) + 1
      state.pendingRule = { version, shares: named }
      commit()
      const unsignedTx = btoa(`demo-unsigned-rule-v${version}`)
      // Demo shape of the PER prepare response: no private-rule transaction, no salt.
      return {
        ruleVersion: version,
        unsignedTx,
        baseUnsignedTx: unsignedTx,
        perUnsignedTx: null,
        teeValidator: null,
        saltHex: null,
        commitmentHex: '0'.repeat(64),
      }
    },

    async confirmRule({ ruleVersion }) {
      await wait(300)
      sync()
      requireSession()
      const pending = state.pendingRule
      if (!pending || pending.version !== ruleVersion) {
        throw fail(404, 'NO_PENDING_RULE', 'No pending rule for that version. Prepare again.')
      }
      state.rule = { version: pending.version, onchainPda: fakeBase58(), shares: pending.shares }
      state.pendingRule = null
      commit()
      return { ok: true }
    },

    async createInvoice(request) {
      await wait(300)
      sync()
      const session = requireSession()
      const { handle } = session.recipient
      if (!handle) throw fail(400, 'NO_HANDLE', 'Set a handle first')
      if (!state.rule) throw fail(400, 'NO_RULE', 'Approve a split rule first')
      if (!/^\d+$/.test(request.amountBase) || !isPositive(request.amountBase)) {
        throw fail(400, 'BAD_REQUEST', 'Amount must be more than zero')
      }
      const id = crypto.randomUUID()
      const invoice: InvoiceResponse = {
        id,
        link: `${window.location.origin}/pay/@${handle}/${id}`,
        status: 'open',
        onchainStatus: 'lazy',
        amountBase: request.amountBase,
        mint: fakeBase58(),
        onchainPda: fakeBase58(),
        vaultAta: fakeBase58(),
        ruleVersion: state.rule.version,
        expiresAt: new Date(Date.now() + request.expiresInSeconds * 1000).toISOString(),
      }
      state.invoices = [
        {
          invoice,
          recipientId: session.recipient.id,
          handle,
          memo: request.memo ?? null,
          shares: state.rule.shares, // snapshot: later rule changes do not touch this invoice
          paidAt: null,
          signature: null,
        },
        ...state.invoices,
      ]
      commit()
      return invoice
    },

    async listInvoices() {
      await wait(40)
      sync()
      requireSession()
      return state.invoices.map((stored) => ({
        ...stored.invoice,
        status: statusOf(stored),
        memo: stored.memo,
      }))
    },

    async getInvoiceReceipt(invoiceId) {
      await wait(120)
      sync()
      const session = requireSession()
      const stored = findInvoice(invoiceId)
      // Only the owner may see allocations and payouts.
      if (stored.recipientId !== session.recipient.id) throw fail(404, 'NOT_FOUND', 'Invoice not found')

      const receipt: OwnerReceipt = {
        invoiceId,
        invoiceStatus: statusOf(stored),
        amountBase: stored.invoice.amountBase,
        distribution: null,
        payouts: [],
      }
      if (stored.paidAt === null || stored.signature === null) return receipt

      const elapsed = Date.now() - stored.paidAt
      const payoutStatus = payoutStatusAt(elapsed)
      const mobile = stored.shares.filter((share) => share.kind === 'mobile_money')
      receipt.payouts = mobile.map((share) => ({
        destinationId: share.destinationId,
        status: payoutStatus,
        simulated: true,
        providerRef:
          payoutStatus === 'awaiting_distribution'
            ? null
            : `SIM-${share.destinationId.slice(0, 8).toUpperCase()}`,
      }))
      if (elapsed >= SPLIT_AT) {
        const amounts = splitAmount(stored.invoice.amountBase, stored.shares)
        receipt.distribution = {
          signature: stored.signature,
          amounts: stored.shares.map((share, i) => ({
            destinationId: share.destinationId,
            label: share.label,
            kind: share.kind,
            amountBase: amounts[i],
          })),
        }
      }
      return receipt
    },
  }

  // Public side. Each response is assembled field by field from the public shape,
  // never by spreading a stored record, so private fields cannot leak.
  const publicApi: PublicApi = {
    simulated: true,

    async getCheckout(handle, invoiceId) {
      await wait(200)
      sync()
      const stored = findInvoice(invoiceId, handle.replace(/^@/, '').toLowerCase())
      const checkout: PublicCheckout = {
        invoiceId: stored.invoice.id,
        handle: stored.handle,
        amountBase: stored.invoice.amountBase,
        invoiceStatus: statusOf(stored),
      }
      return checkout
    },

    async payDemo(handle, invoiceId) {
      await wait(700)
      sync()
      const stored = findInvoice(invoiceId, handle.replace(/^@/, '').toLowerCase())
      if (stored.paidAt !== null) {
        throw fail(409, 'ALREADY_PAID', 'A payment for this invoice is already in progress')
      }
      const status = statusOf(stored)
      if (status === 'expired') throw fail(410, 'INVOICE_EXPIRED', 'Invoice has expired')
      if (status !== 'open') throw fail(409, 'INVOICE_NOT_OPEN', `Invoice is ${status}`)
      stored.paidAt = Date.now()
      stored.signature = fakeBase58(88)
      commit()
      return { invoiceId }
    },

    async getReceipt(invoiceId) {
      await wait(120)
      sync()
      const stored = findInvoice(invoiceId)
      const settled = stored.paidAt !== null && Date.now() - stored.paidAt >= SPLIT_AT
      const receipt: PublicReceipt = {
        invoiceId: stored.invoice.id,
        invoiceStatus: statusOf(stored),
        amountBase: stored.invoice.amountBase,
        signature: settled ? stored.signature : null,
      }
      return receipt
    },
  }

  /** True when this browser's demo store holds the invoice (otherwise it lives on the backend). */
  const hasInvoice = (invoiceId: string): boolean => {
    sync()
    return state.invoices.some((item) => item.invoice.id === invoiceId)
  }

  return { api, publicApi, hasInvoice }
}

export const mockBackend = createMockBackend()
