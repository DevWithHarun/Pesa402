// Mobile money networks offered on the Destinations screen.
//
// The backend has no per-network payout integration: payouts go through PAYOUT_PROVIDER, and the
// only implemented provider is 'simulated' (api/src/payouts/service.ts). flutterwave, paystack
// and eversend exist in the config enum but throw "Provider not implemented yet". The API
// contract has no network field either, so the choice here only prefills the destination name.
//
// Set `status: 'live'` for a network only after its real payout integration is verified
// end to end on the backend.

export type MobileMoneyProviderId = 'mpesa' | 'mtn_momo' | 'airtel_money'

export interface MobileMoneyProvider {
  id: MobileMoneyProviderId
  name: string
  /** Prefilled, editable destination name. */
  defaultLabel: string
  status: 'demo' | 'live'
  /** Brand colour for the badge. */
  color: string
}

export const MOBILE_MONEY_PROVIDERS: readonly MobileMoneyProvider[] = [
  { id: 'mpesa', name: 'M-PESA', defaultLabel: 'M-PESA', status: 'demo', color: '#00A651' },
  { id: 'mtn_momo', name: 'MTN MoMo', defaultLabel: 'MTN MoMo', status: 'demo', color: '#FFCC00' },
  { id: 'airtel_money', name: 'Airtel Money', defaultLabel: 'Airtel Money', status: 'demo', color: '#E40000' },
]
