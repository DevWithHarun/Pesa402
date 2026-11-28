import { z } from 'zod';

export const Base58 = z.string().min(32).max(44);
export const Handle = z.string().regex(/^[a-z0-9_]{3,24}$/);
export const BaseUnits = z.string().regex(/^\d+$/); // whole number as text, USDC has 6 decimals

export const DestinationKind = z.enum(['mobile_money', 'savings', 'shared']);
export const InvoiceStatus = z.enum(['open', 'paid', 'cancelled', 'expired']);
export const OnchainInvoiceStatus = z.enum(['lazy', 'created', 'distributed_l1', 'completed', 'closed']);
export const PayoutStatus = z.enum([
  'awaiting_distribution', 'quoted', 'submitted', 'processing', 'delivered', 'failed', 'expired',
]);

// Login with wallet (SIWS / headless) or Privy token
export const NonceRequest = z.object({ wallet: Base58 });
export const NonceResponse = z.object({ nonce: z.string(), message: z.string() });
export const VerifyRequest = z.object({ wallet: Base58, nonce: z.string(), signature: z.string() });
export const VerifyResponse = z.object({
  token: z.string(),
  recipient: z.object({
    id: z.string().uuid(),
    wallet: Base58,
    handle: Handle.nullable(),
    privyDid: z.string().nullable().optional(),
  }),
});

// Destinations (wallet-based for savings/shared; mobile_money routes to OffRampEscrow)
export const CreateDestinationRequest = z.object({
  kind: DestinationKind,
  label: z.string().min(1).max(60),
  walletAddress: Base58.optional(),
  payoutMsisdn: z.string().regex(/^\+\d{9,15}$/).optional(),
});
export const DestinationResponse = z.object({
  id: z.string().uuid(),
  kind: DestinationKind,
  label: z.string(),
  walletAddress: Base58.nullable(),
  tokenAccount: Base58,
  verified: z.boolean(),
});

// Rules (L1 header + PER private shares)
export const RuleShare = z.object({
  destinationId: z.string().uuid(),
  bps: z.number().int().min(1).max(10000),
  isResidual: z.boolean(),
});
export const PrepareRuleRequest = z.object({ shares: z.array(RuleShare).min(1).max(5) });
export const PrepareRuleResponse = z.object({
  ruleVersion: z.number().int(),
  unsignedTx: z.string(), // alias of baseUnsignedTx for convenience
  baseUnsignedTx: z.string(),
  perUnsignedTx: z.string().nullable(),
  teeValidator: Base58.nullable(),
  saltHex: z.string().nullable(),
  commitmentHex: z.string(),
});
export const ConfirmRuleRequest = z.object({
  ruleVersion: z.number().int(),
  signature: z.string(),
  perSignature: z.string().optional(),
});

// Invoices
export const CreateInvoiceRequest = z.object({
  amountBase: BaseUnits,
  memo: z.string().max(140).optional(),
  expiresInSeconds: z.number().int().min(60).max(604800).default(3600),
});
export const InvoiceResponse = z.object({
  id: z.string().uuid(),
  link: z.string(),
  status: InvoiceStatus,
  onchainStatus: OnchainInvoiceStatus,
  amountBase: BaseUnits,
  mint: Base58,
  onchainPda: Base58,
  vaultAta: Base58,
  ruleVersion: z.number().int(),
  expiresAt: z.string().nullable(),
});

// Public receipt: redacts private destination labels/wallets into a single shielded summary
export const ReceiptResponse = z.object({
  invoiceId: z.string().uuid(),
  invoiceStatus: InvoiceStatus,
  onchainStatus: OnchainInvoiceStatus,
  amountBase: BaseUnits,
  distribution: z.object({
    signature: z.string(),
    offrampAmountBase: BaseUnits,
    shielded: z.object({
      totalAmountBase: BaseUnits,
      status: z.enum(['none', 'pending_per', 'completed']),
    }),
  }).nullable(),
  payouts: z.array(z.object({
    destinationId: z.string().uuid(),
    status: PayoutStatus,
    simulated: z.boolean(),
    providerRef: z.string().nullable(),
  })),
});

// Authenticated owner receipt: full per-destination breakdown
export const PrivateReceiptResponse = z.object({
  invoiceId: z.string().uuid(),
  invoiceStatus: InvoiceStatus,
  onchainStatus: OnchainInvoiceStatus,
  amountBase: BaseUnits,
  distribution: z.object({
    signature: z.string(),
    perSignature: z.string().nullable(),
    shieldedStatus: z.enum(['none', 'pending_per', 'completed']),
    amounts: z.array(z.object({
      destinationId: z.string().uuid(),
      label: z.string(),
      kind: DestinationKind,
      amountBase: BaseUnits,
    })),
  }).nullable(),
  payouts: z.array(z.object({
    destinationId: z.string().uuid(),
    status: PayoutStatus,
    simulated: z.boolean(),
    providerRef: z.string().nullable(),
    onchainSettledSig: z.string().nullable(),
    onchainRefundSig: z.string().nullable(),
  })),
});

export const ApiError = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

export type VerifyResponse = z.infer<typeof VerifyResponse>;
export type CreateDestinationRequest = z.infer<typeof CreateDestinationRequest>;
export type DestinationResponse = z.infer<typeof DestinationResponse>;
export type PrepareRuleRequest = z.infer<typeof PrepareRuleRequest>;
export type PrepareRuleResponse = z.infer<typeof PrepareRuleResponse>;
export type CreateInvoiceRequest = z.infer<typeof CreateInvoiceRequest>;
export type InvoiceResponse = z.infer<typeof InvoiceResponse>;
export type ReceiptResponse = z.infer<typeof ReceiptResponse>;
export type PrivateReceiptResponse = z.infer<typeof PrivateReceiptResponse>;
export type ApiError = z.infer<typeof ApiError>;

export const SetHandleRequest = z.object({ handle: Handle });

export const PublicReceiptResponse = z.object({
  invoiceId: z.string().uuid(),
  invoiceStatus: InvoiceStatus,
  amountBase: BaseUnits,
  signature: z.string().nullable(),
});
export type PublicReceiptResponse = z.infer<typeof PublicReceiptResponse>;
