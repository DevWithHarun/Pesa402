export type PayoutStatus =
  | 'awaiting_distribution' | 'quoted' | 'submitted' | 'processing' | 'delivered' | 'failed' | 'expired';

export interface Quote {
  quoteId: string;
  currency: 'KES' | 'UGX';
  amountUsdcBase: string;
  feeUsdcBase: string;
  localAmount: number;
  rate: number;
  expiresAt: string;
}

export interface PayoutProvider {
  name: string;
  simulated: boolean;
  quote(i: { amountUsdcBase: bigint; msisdn: string }): Promise<Quote>;
  send(i: { reference: string; quote: Quote; msisdn: string }): Promise<{ providerRef: string; status: PayoutStatus }>;
  status(reference: string): Promise<{ status: PayoutStatus; failureReason?: string }>;
}
