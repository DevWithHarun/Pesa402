import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { db } from '../db.js';
import { splitAmount } from '../split.js';
import type { ChainService, RuleShareInput } from './types.js';

// MOCK: fake addresses and a fake vault balance kept in the mock_chain_balances table.
const fake = (...parts: string[]) => bs58.encode(createHash('sha256').update(parts.join(':')).digest());

export async function mockCredit(vaultAta: string, amount: bigint) {
  const { data, error } = await db.from('mock_chain_balances').select('amount_base').eq('vault_ata', vaultAta).maybeSingle();
  if (error) throw error;
  const next = BigInt(data?.amount_base ?? 0) + amount;
  const { error: e2 } = await db.from('mock_chain_balances').upsert({ vault_ata: vaultAta, amount_base: next.toString() });
  if (e2) throw e2;
}

export class MockChain implements ChainService {
  mode = 'mock' as const;

  async buildRegisterRuleTx({ owner, version, shares }: { owner: string; version: number; shares: RuleShareInput[] }) {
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

  async getVaultBalance(vaultAta: string) {
    const { data, error } = await db.from('mock_chain_balances').select('amount_base').eq('vault_ata', vaultAta).maybeSingle();
    if (error) throw error;
    return BigInt(data?.amount_base ?? 0);
  }

  // The mock does not drain the vault, so calling it twice gives the same answer.
  async distribute({ invoicePda, vaultAta, shares }: { invoicePda: string; rulePda: string; vaultAta: string; shares: RuleShareInput[] }) {
    const balance = await this.getVaultBalance(vaultAta);
    return {
      signature: 'mock_dist_' + createHash('sha256').update(invoicePda).digest('hex').slice(0, 16),
      amounts: splitAmount(balance, shares),
    };
  }
}
