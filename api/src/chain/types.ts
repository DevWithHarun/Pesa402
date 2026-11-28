export interface RuleShareInput {
  tokenAccount: string;
  bps: number;
  isResidual: boolean;
}

export interface ChainService {
  mode: 'mock' | 'devnet';

  buildRegisterRuleTx(i: { owner: string; version: number; shares: RuleShareInput[] }): Promise<{ unsignedTx: string; rulePda: string }>;
  confirmRegisterRule(i: { signature: string; rulePda: string }): Promise<void>;

  createInvoice(i: {
    owner: string; ruleVersion: number; rulePda: string;
    invoiceIdHex: string; amountBase: bigint; expiresAt: Date;
  }): Promise<{ invoicePda: string; vaultAta: string; mint: string; signature: string }>;

  // Token balance of the invoice vault, in base units.
  getVaultBalance(vaultAta: string): Promise<bigint>;

  // Call the program's distribute instruction. Must be safe to call twice for the same invoice.
  // amounts must be in the same order as the shares passed in.
  distribute(i: { invoicePda: string; rulePda: string; vaultAta: string; shares: RuleShareInput[] }):
    Promise<{ signature: string; amounts: bigint[] }>;
}
