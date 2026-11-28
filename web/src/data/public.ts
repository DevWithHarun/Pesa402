import { mockBackend } from './mockApi.ts'
import type { PublicApi } from './publicTypes.ts'

// The only data source for payer-facing screens (checkout and the public receipt).
// It returns the public shapes in ./publicTypes.ts and nothing from the recipient side.
export const publicApi: PublicApi = mockBackend.publicApi
