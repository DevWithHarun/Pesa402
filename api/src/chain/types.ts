export interface RuleShareInput {
  tokenAccount: string; // the destination's USDC token account
  bps: number;          // basis points, all shares total 10000
  isResidual: boolean;  // exactly one share receives rounding dust
}

// The blockchain teammate implements this. Everything else in the backend depends only on this shape.
export interface ChainService {
  mode: 'mock' | 'devnet';

  // Build an unsigned register_rule transaction for the recipient's wallet to sign.
  buildRegisterRuleTx(i: { owner: string; version: number; shares: RuleShareInput[] }): Promise<{ unsignedTx: string; rulePda: string }>;

  // Confirm the signed transaction is finalized on chain. Throw if it is not valid.
  confirmRegisterRule(i: { signature: string; rulePda: string }): Promise<void>;

  // Create the invoice account and its vault. Called by the backend as invoice authority.
  createInvoice(i: {
    owner: string; ruleVersion: number; rulePda: string;
    invoiceIdHex: string; amountBase: bigint; expiresAt: Date;
  }): Promise<{ invoicePda: string; vaultAta: string; mint: string; signature: string }>;
}
