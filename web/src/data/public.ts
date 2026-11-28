import { createLivePublicApi } from './livePublicApi.ts'
import { mockBackend } from './mockApi.ts'
import type { PublicApi } from './publicTypes.ts'

const live = createLivePublicApi()

/**
 * The only data source for payer-facing screens (checkout and the public receipt).
 * Invoices created in this browser's demo resolve to the demo store; any other invoice ID is
 * looked up on the deployed backend. Both return only the public shapes in ./publicTypes.ts.
 */
export function publicApiFor(invoiceId: string): PublicApi {
  return mockBackend.hasInvoice(invoiceId) ? mockBackend.publicApi : live
}
