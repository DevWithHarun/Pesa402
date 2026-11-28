import { createLiveRecipientApi } from './liveRecipientApi.ts'
import type { RecipientApi } from './types.ts'

// The single place recipient screens get their data from: the deployed API at
// VITE_API_BASE_URL, signed in with a Privy access token (see auth/PrivyAuth.tsx).
// There is no demo or mock fallback: a failed request is shown to the user.
export const api: RecipientApi = createLiveRecipientApi()
