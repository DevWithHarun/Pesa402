export interface RuleShareInput {
  destinationId: string;
  kind: 'mobile_money' | 'savings' | 'shared';
  walletAddress: string | null;
  tokenAccount: string;
  bps: number;
  isResidual: boolean;
  isShieldedResidual: boolean;
}

export interface DerivedInvoiceAddresses {
  invoicePda: string;
  vaultAta: string;
  offrampClaimPda: string;
  shieldTicketPda: string;
  mint: string;
}

export interface OnchainInvoiceSummary {
  exists: boolean;
  state: 'open' | 'distributed_l1' | 'completed' | 'cancelled' | null;
  vaultBalance: bigint;
  grossDistributed: bigint;
  feeDistributed: bigint;
  offrampDistributed: bigint;
  shieldedDistributed: bigint;
  payer: string | null;
}

export interface ChainService {
  mode: 'mock' | 'devnet';

  deriveUsdcAta(walletAddress: string): Promise<string>;

  deriveInvoiceAddresses(i: {
    rulePda: string;
    invoiceIdHex: string;
  }): Promise<DerivedInvoiceAddresses>;

  buildRegisterRuleTx(i: {
    owner: string;
    version: number;
    shares: RuleShareInput[];
  }): Promise<{
    ruleVersion: number;
    rulePda: string;
    privateRulePda: string | null;
    teeValidator: string | null;
    offrampBps: number;
    shieldedBps: number;
    offrampIsResidual: boolean;
    saltHex: string | null;
    commitmentHex: string;
    baseUnsignedTx: string;
    perUnsignedTx: string | null;
  }>;

  confirmRegisterRule(i: {
    owner: string;
    version: number;
    rulePda: string;
    privateRulePda: string | null;
    signature: string;
    perSignature?: string;
    expectedCommitmentHex: string;
    shares: RuleShareInput[];
  }): Promise<{ perConfigured: boolean }>;

  createInvoice(i: {
    owner: string;
    ruleVersion: number;
    rulePda: string;
    invoiceIdHex: string;
    amountBase: bigint;
    expiresAt: Date;
    memo?: string | null;
  }): Promise<{
    invoicePda: string;
    vaultAta: string;
    mint: string;
    signature: string;
  }>;

  getVaultBalance(vaultAta: string): Promise<bigint>;

  getInvoiceState(invoicePda: string, vaultAta: string): Promise<OnchainInvoiceSummary>;

  distribute(i: {
    invoiceId: string;
    invoicePda: string;
    rulePda: string;
    privateRulePda: string | null;
    vaultAta: string;
    amountBase: bigint;
    offrampBps: number;
    shieldedBps: number;
    offrampIsResidual: boolean;
    shares: RuleShareInput[];
  }): Promise<{
    signature: string;
    perSignature: string | null;
    shieldedStatus: 'none' | 'pending_per' | 'completed';
    commitmentLevel: 'confirmed' | 'finalized';
    amounts: bigint[];
    offrampClaimPda: string | null;
    shieldTicketPda: string | null;
  }>;

  settleOffRampClaim(i: { invoicePda: string }): Promise<{ signature: string }>;

  refundOffRampClaim(i: { invoicePda: string; recipientWallet: string }): Promise<{ signature: string }>;

  closeShieldTicket(i: { invoicePda: string }): Promise<{ signature: string }>;

  closeInvoice(i: { rulePda: string; invoicePda: string }): Promise<{ signature: string }>;
}
