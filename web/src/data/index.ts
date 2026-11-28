import { mockBackend } from './mockApi.ts'
import type { RecipientApi } from './types.ts'

// The single place recipient screens get their data from.
// To go live, implement RecipientApi with apiFetch() (see ../lib/api.ts) and swap it in here.
export const api: RecipientApi = mockBackend.api
