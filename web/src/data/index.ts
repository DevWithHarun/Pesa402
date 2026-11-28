import { createMockApi } from './mockApi.ts'
import type { PesaApi } from './types.ts'

// The single place screens get their data from.
// To go live, implement PesaApi with apiFetch() (see ../lib/api.ts) and swap it in here.
export const api: PesaApi = createMockApi()
