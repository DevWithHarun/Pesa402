import { createHash, randomBytes } from 'node:crypto';
import bs58 from 'bs58';
import { db } from '../db.js';
import { config } from '../config.js';
import { computeRuleCommitment, splitTwoTier } from '../split.js';
import type { ChainService, DerivedInvoiceAddresses, OnchainInvoiceSummary, RuleShareInput } from './types.js';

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

  async deriveUsdcAta(walletAddress: string): Promise<string> {
    return fake('mock-ata', walletAddress, config.USDC_MINT);
  }

  async deriveInvoiceAddresses({ rulePda, invoiceIdHex }: { rulePda: string; invoiceIdHex: string }): Promise<DerivedInvoiceAddresses> {
    const invoicePda = fake('invoice', rulePda, invoiceIdHex);
    return {
      invoicePda,
      vaultAta: fake('vault', invoicePda),
      offrampClaimPda: fake('offramp_claim', invoicePda),
      shieldTicketPda: fake('shield_ticket', invoicePda),
      mint: config.USDC_MINT,
    };
  }

  async buildRegisterRuleTx({ owner, version, shares }: { owner: string; version: number; shares: RuleShareInput[] }) {
    const rulePda = fake('rule', owner, String(version));
    const offrampShares = shares.filter(s => s.kind === 'mobile_money');
    const privateShares = shares.filter(s => s.kind !== 'mobile_money');
    const offrampBps = offrampShares.reduce((s, x) => s + x.bps, 0);
    const shieldedBps = privateShares.reduce((s, x) => s + x.bps, 0);
    const offrampIsResidual = offrampShares.some(s => s.isResidual);

    const salt = randomBytes(32);
    const commitment = shieldedBps > 0
      ? computeRuleCommitment(
          salt,
          privateShares.map(s => ({
            wallet: s.walletAddress ?? s.tokenAccount,
            bps: s.bps,
            isShieldedResidual: s.isShieldedResidual,
          })),
        )
      : new Uint8Array(32);

    const privateRulePda = shieldedBps > 0 ? fake('private_rule', rulePda) : null;
    const baseUnsignedTx = Buffer.from(JSON.stringify({ mock: true, owner, version, offrampBps, shieldedBps })).toString('base64');
    const perUnsignedTx = shieldedBps > 0
      ? Buffer.from(JSON.stringify({ mockPer: true, privateRulePda, shareCount: privateShares.length })).toString('base64')
      : null;

    return {
      ruleVersion: version,
      rulePda,
      privateRulePda,
      teeValidator: shieldedBps > 0 ? config.MAGICBLOCK_TEE_VALIDATOR : null,
      offrampBps,
      shieldedBps,
      offrampIsResidual,
      saltHex: shieldedBps > 0 ? salt.toString('hex') : null,
      commitmentHex: Buffer.from(commitment).toString('hex'),
      baseUnsignedTx,
      perUnsignedTx,
    };
  }

  async confirmRegisterRule({ signature, perSignature, privateRulePda }: {
    owner: string;
    version: number;
    rulePda: string;
    privateRulePda: string | null;
    signature: string;
    perSignature?: string;
    expectedCommitmentHex: string;
    shares: RuleShareInput[];
  }) {
    if (!signature) throw new Error('Missing signature');
    return { perConfigured: privateRulePda ? !!perSignature : false };
  }

  async createInvoice({ rulePda, invoiceIdHex }: {
    owner: string;
    ruleVersion: number;
    rulePda: string;
    invoiceIdHex: string;
    amountBase: bigint;
    expiresAt: Date;
    memo?: string | null;
  }) {
    const derived = await this.deriveInvoiceAddresses({ rulePda, invoiceIdHex });
    return {
      invoicePda: derived.invoicePda,
      vaultAta: derived.vaultAta,
      mint: derived.mint,
      signature: 'mock_sig_' + invoiceIdHex.slice(0, 12),
    };
  }

  async getVaultBalance(vaultAta: string) {
    const { data, error } = await db.from('mock_chain_balances').select('amount_base').eq('vault_ata', vaultAta).maybeSingle();
    if (error) throw error;
    return BigInt(data?.amount_base ?? 0);
  }

  async getInvoiceState(_invoicePda: string, vaultAta: string): Promise<OnchainInvoiceSummary> {
    const vaultBalance = await this.getVaultBalance(vaultAta);
    return {
      exists: true,
      state: 'open',
      vaultBalance,
      grossDistributed: 0n,
      feeDistributed: 0n,
      offrampDistributed: 0n,
      shieldedDistributed: 0n,
      payer: null,
    };
  }

  async distribute({
    invoicePda,
    vaultAta,
    offrampBps,
    shieldedBps,
    offrampIsResidual,
    shares,
  }: {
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
  }) {
    const balance = await this.getVaultBalance(vaultAta);
    const privateShares = shares.filter(s => s.kind !== 'mobile_money');
    const { tier1, privateAmounts } = splitTwoTier({
      grossAmount: balance,
      platformFeeBps: config.PLATFORM_FEE_BPS,
      offrampBps,
      shieldedBps,
      offrampIsResidual,
      privateShares: privateShares.map(s => ({ bps: s.bps, isShieldedResidual: s.isShieldedResidual })),
    });

    let pIdx = 0;
    const amounts = shares.map(s => {
      if (s.kind === 'mobile_money') return tier1.offrampAmount;
      return privateAmounts[pIdx++] ?? 0n;
    });

    return {
      signature: 'mock_dist_' + createHash('sha256').update(invoicePda).digest('hex').slice(0, 16),
      perSignature: tier1.shieldedAmount > 0n
        ? 'mock_per_' + createHash('sha256').update(invoicePda + ':per').digest('hex').slice(0, 16)
        : null,
      shieldedStatus: (tier1.shieldedAmount > 0n ? 'completed' : 'none') as 'none' | 'pending_per' | 'completed',
      commitmentLevel: 'finalized' as const,
      amounts,
      offrampClaimPda: tier1.offrampAmount > 0n ? fake('offramp_claim', invoicePda) : null,
      shieldTicketPda: tier1.shieldedAmount > 0n ? fake('shield_ticket', invoicePda) : null,
    };
  }

  async settleOffRampClaim({ invoicePda }: { invoicePda: string }) {
    return { signature: 'mock_settle_' + createHash('sha256').update(invoicePda).digest('hex').slice(0, 16) };
  }

  async refundOffRampClaim({ invoicePda }: { invoicePda: string; recipientWallet: string }) {
    return { signature: 'mock_refund_' + createHash('sha256').update(invoicePda).digest('hex').slice(0, 16) };
  }

  async closeShieldTicket({ invoicePda }: { invoicePda: string }) {
    return { signature: 'mock_close_ticket_' + createHash('sha256').update(invoicePda).digest('hex').slice(0, 16) };
  }

  async closeInvoice({ invoicePda }: { rulePda: string; invoicePda: string }) {
    return { signature: 'mock_close_inv_' + createHash('sha256').update(invoicePda).digest('hex').slice(0, 16) };
  }
}
