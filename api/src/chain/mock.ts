import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import type { ChainService } from './types.js';

// MOCK: fake addresses, nothing touches Solana. Replace with the real devnet service.
const fake = (...parts: string[]) => bs58.encode(createHash('sha256').update(parts.join(':')).digest());

export class MockChain implements ChainService {
  mode = 'mock' as const;

  async buildRegisterRuleTx({ owner, version, shares }: { owner: string; version: number; shares: { tokenAccount: string; bps: number }[] }) {
    const rulePda = fake('rule', owner, String(version));
    const unsignedTx = Buffer.from(JSON.stringify({ mock: true, owner, version, shares })).toString('base64');
    return { unsignedTx, rulePda };
  }

  async confirmRegisterRule({ signature }: { signature: string; rulePda: string }) {
    if (!signature) throw new Error('Missing signature');
  }

  async createInvoice({ rulePda, invoiceIdHex }: { rulePda: string; invoiceIdHex: string }) {
    const invoicePda = fake('invoice', rulePda, invoiceIdHex);
    return {
      invoicePda,
      vaultAta: fake('vault', invoicePda),
      mint: fake('mock-usdc-mint'),
      signature: 'mock_sig_' + invoiceIdHex.slice(0, 12),
    };
  }
}
