// Mobile money networks offered on the Destinations screen.
//
// Users can set up a mobile money destination with any of these networks today. The backend has
// no per-network payout integration yet: payouts go through PAYOUT_PROVIDER, and the only
// implemented provider is 'simulated' (api/src/payouts/service.ts). The API contract has no
// network field either, so the choice here only prefills the destination name.
//
// Set `payoutLive: true` for a network only after the backend team confirms its real payout
// integration end to end. Until then the card says payouts are not live, so a simulated payout
// is never presented as real.

export type MobileMoneyProviderId = 'mpesa' | 'mtn_momo' | 'airtel_money'

export interface MobileMoneyProvider {
  id: MobileMoneyProviderId
  name: string
  /** Prefilled, editable destination name. */
  defaultLabel: string
  /** True only once a real payout integration for this network is verified. */
  payoutLive: boolean
  /** Brand colour for the badge. */
  color: string
}

export const MOBILE_MONEY_PROVIDERS: readonly MobileMoneyProvider[] = [
  { id: 'mpesa', name: 'M-PESA', defaultLabel: 'M-PESA', payoutLive: false, color: '#00A651' },
  { id: 'mtn_momo', name: 'MTN MoMo', defaultLabel: 'MTN MoMo', payoutLive: false, color: '#FFCC00' },
  { id: 'airtel_money', name: 'Airtel Money', defaultLabel: 'Airtel Money', payoutLive: false, color: '#E40000' },
]
