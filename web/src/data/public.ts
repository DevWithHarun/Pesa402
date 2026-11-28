import { createLivePublicApi } from './livePublicApi.ts'
import type { PublicApi } from './publicTypes.ts'

/**
 * The only data source for payer-facing screens (checkout and the public receipt): the deployed
 * API, reduced to the public shapes in ./publicTypes.ts.
 */
export const publicApi: PublicApi = createLivePublicApi()
