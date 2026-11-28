import { createHash } from 'node:crypto';
import {
  type Address,
  type SignatureBytes,
  address,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  createSolanaRpc,
  type Rpc,
  type SolanaRpcApi,
} from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { LEGACY_MEMO_PROGRAM_ADDRESS_V1, MEMO_PROGRAM_ADDRESS } from '@solana-program/memo';
import bs58 from 'bs58';
import { config } from '../config.js';
import { mockCredit } from '../chain/mock.js';
import { getRoleSigner, type RoleSigner } from '../chain/signers.js';

export interface PaymentRequirements {
  scheme: 'exact';
  network: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: string;
  maxTimeoutSeconds: number;
  asset: string;
  extra?: Record<string, unknown>;
}

export interface Facilitator {
  name: string;
  getFeePayerAddress(): Promise<string>;
  extractRawTx?(header: string): string | null;
  verify(req: PaymentRequirements, header: string): Promise<{ isValid: boolean; payer?: string; reason?: string }>;
  settle(
    req: PaymentRequirements,
    header: string,
  ): Promise<{ success: boolean; transaction?: string; payer?: string; error?: string; uncertain?: boolean }>;
}

function parseHeaderJson(header: string): any | null {
  try {
    return JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

class MockFacilitator implements Facilitator {
  name = 'mock';

  async getFeePayerAddress() {
    return config.KORA_FEE_PAYER ?? 'MockFeePayer1111111111111111111111111111111';
  }

  extractRawTx(header: string): string | null {
    const p = parseHeaderJson(header);
    return typeof p?.payload?.transaction === 'string' ? p.payload.transaction : null;
  }

  async verify(req: PaymentRequirements, header: string) {
    const p = parseHeaderJson(header);
    const network = p?.accepted?.network ?? p?.network;
    if (!p?.payload?.mock) return { isValid: false, reason: 'Unreadable payment header' };
    if (network !== req.network) return { isValid: false, reason: 'Wrong network' };
    if (p.payload.payTo !== req.payTo) return { isValid: false, reason: 'Wrong pay-to account' };
    if (!/^\d+$/.test(String(p.payload.amountBase))) return { isValid: false, reason: 'Bad amount' };
    if (BigInt(p.payload.amountBase) < BigInt(req.maxAmountRequired)) {
      return { isValid: false, reason: 'Amount too low' };
    }
    return { isValid: true, payer: String(p.payload.payer ?? '') };
  }

  async settle(req: PaymentRequirements, header: string) {
    const p = parseHeaderJson(header);
    await mockCredit(String(req.extra?.vaultAta), BigInt(p.payload.amountBase));
    return {
      success: true,
      payer: String(p.payload.payer ?? ''),
      transaction: 'mock_pay_' + createHash('sha256').update(header).digest('hex').slice(0, 16),
    };
  }
}

const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
const PAYER_PAY_INVOICE_DISC = new Uint8Array([148, 74, 162, 91, 254, 218, 112, 85]);

function bytesEqualPrefix(a: ArrayLike<number>, prefix: ArrayLike<number>): boolean {
  if (a.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (a[i] !== prefix[i]) return false;
  }
  return true;
}

function isNonZeroSig(sig: SignatureBytes | undefined): boolean {
  if (!sig || sig.length !== 64) return false;
  for (let i = 0; i < 64; i++) {
    if (sig[i] !== 0) return true;
  }
  return false;
}

export interface KoraFacilitatorOptions {
  rpcUrl?: string;
  feePayerSigner?: RoleSigner;
  useLocalFeePayer?: boolean;
}

/**
 * Self-hosted Kora + Solana Kit x402 v2 SVM `exact` facilitator.
 * Enforces strict feePayer isolation so a malicious client cannot drain the paymaster.
 */
export class KoraX402Facilitator implements Facilitator {
  name = 'kora';
  private readonly rpc: Rpc<SolanaRpcApi>;
  private readonly feePayerSigner?: RoleSigner;
  private readonly useLocalFeePayer: boolean;

  constructor(opts: KoraFacilitatorOptions = {}) {
    this.rpc = createSolanaRpc(opts.rpcUrl ?? config.SOLANA_RPC_URL);
    this.feePayerSigner = opts.feePayerSigner;
    this.useLocalFeePayer = opts.useLocalFeePayer ?? false;
  }

  async getFeePayerAddress(): Promise<string> {
    if (this.feePayerSigner) return this.feePayerSigner.address;
    if (config.KORA_FEE_PAYER) return config.KORA_FEE_PAYER;
    if (!this.useLocalFeePayer && config.KORA_RPC_URL) {
      try {
        const res = await fetch(config.KORA_RPC_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': config.KORA_API_KEY,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getPayerSigner', params: [] }),
        });
        if (res.ok) {
          const json = (await res.json()) as { result?: { signer_address?: string; pubkey?: string } };
          const addr = json?.result?.signer_address ?? json?.result?.pubkey;
          if (addr) return addr;
        }
      } catch {
        // Fallback to Keychain invoice_creator signer if Kora HTTP is offline
      }
    }
    const fallback = await getRoleSigner('invoice_creator');
    return fallback.address;
  }

  extractRawTx(header: string): string | null {
    const p = parseHeaderJson(header);
    return typeof p?.payload?.transaction === 'string' ? p.payload.transaction : null;
  }

  async verify(req: PaymentRequirements, header: string) {
    const parsed = parseHeaderJson(header);
    const rawTx = parsed?.payload?.transaction;
    if (typeof rawTx !== 'string' || !rawTx.length) {
      return { isValid: false, reason: 'Missing payload.transaction' };
    }
    const network = parsed?.accepted?.network ?? parsed?.network;
    if (network && network !== req.network) {
      return { isValid: false, reason: `Wrong network: expected ${req.network}, got ${network}` };
    }

    let decodedTx: ReturnType<ReturnType<typeof getTransactionDecoder>['decode']>;
    let cmsg: ReturnType<ReturnType<typeof getCompiledTransactionMessageDecoder>['decode']>;
    try {
      const txBytes = getBase64Encoder().encode(rawTx);
      decodedTx = getTransactionDecoder().decode(txBytes);
      cmsg = getCompiledTransactionMessageDecoder().decode(decodedTx.messageBytes);
    } catch {
      return { isValid: false, reason: 'Unreadable serialized transaction' };
    }

    if (
      cmsg.version === 1 ||
      !('instructions' in cmsg) ||
      ('addressTableLookups' in cmsg && cmsg.addressTableLookups && cmsg.addressTableLookups.length > 0)
    ) {
      return { isValid: false, reason: 'Only v0/legacy static-account transactions are allowed in x402 exact' };
    }

    const expectedFeePayer = String(req.extra?.feePayer ?? (await this.getFeePayerAddress()));
    const staticAccounts = cmsg.staticAccounts;
    if (!staticAccounts.length || staticAccounts[0] !== expectedFeePayer) {
      return { isValid: false, reason: 'Transaction fee payer does not match Kora paymaster' };
    }

    const expectedVaultAta = String(req.extra?.vaultAta ?? '');
    if (!expectedVaultAta) {
      return { isValid: false, reason: 'Missing vaultAta requirement' };
    }

    let paymentCount = 0;
    let payerAddress: Address | undefined;

    for (const ix of cmsg.instructions) {
      const acctIndices = ix.accountIndices ?? [];
      if (acctIndices.includes(0)) {
        return { isValid: false, reason: 'fee_payer_in_instruction_accounts' };
      }

      const programId = staticAccounts[ix.programAddressIndex];
      if (!programId) {
        return { isValid: false, reason: 'Invalid instruction program index' };
      }

      if (
        programId === COMPUTE_BUDGET_PROGRAM ||
        programId === MEMO_PROGRAM_ADDRESS ||
        programId === LEGACY_MEMO_PROGRAM_ADDRESS_V1
      ) {
        continue;
      }

      const data = ix.data ?? new Uint8Array();
      if (programId === TOKEN_PROGRAM_ADDRESS) {
        if (data.length !== 10 || data[0] !== 12 || acctIndices.length < 4) {
          return { isValid: false, reason: 'Only SPL Token TransferChecked is allowed' };
        }
        const mint = staticAccounts[acctIndices[1]];
        const dest = staticAccounts[acctIndices[2]];
        const authority = staticAccounts[acctIndices[3]];
        const amount = Buffer.from(data).readBigUInt64LE(1);
        const decimals = data[9];
        if (mint !== req.asset) {
          return { isValid: false, reason: 'TransferChecked mint mismatch' };
        }
        if (dest !== expectedVaultAta) {
          return { isValid: false, reason: 'TransferChecked destination mismatch' };
        }
        if (decimals !== 6) {
          return { isValid: false, reason: 'TransferChecked decimals must be 6' };
        }
        if (amount < BigInt(req.maxAmountRequired)) {
          return { isValid: false, reason: 'TransferChecked amount below invoice amount' };
        }
        paymentCount += 1;
        payerAddress = authority;
        continue;
      }

      if (programId === config.PESA402_PROGRAM_ID) {
        if (data.length !== 16 || !bytesEqualPrefix(data, PAYER_PAY_INVOICE_DISC) || acctIndices.length < 7) {
          return { isValid: false, reason: 'Only pesa402 payer_pay_invoice is allowed' };
        }
        const authority = staticAccounts[acctIndices[0]];
        const invoiceAcc = staticAccounts[acctIndices[2]];
        const mint = staticAccounts[acctIndices[3]];
        const vault = staticAccounts[acctIndices[5]];
        const amount = Buffer.from(data).readBigUInt64LE(8);
        if (invoiceAcc !== req.payTo) {
          return { isValid: false, reason: 'payer_pay_invoice account mismatch' };
        }
        if (mint !== req.asset || vault !== expectedVaultAta) {
          return { isValid: false, reason: 'payer_pay_invoice mint or vault mismatch' };
        }
        if (amount < BigInt(req.maxAmountRequired)) {
          return { isValid: false, reason: 'payer_pay_invoice amount below invoice amount' };
        }
        paymentCount += 1;
        payerAddress = authority;
        continue;
      }

      return { isValid: false, reason: `Disallowed program in x402 tx: ${programId}` };
    }

    if (paymentCount !== 1 || !payerAddress) {
      return { isValid: false, reason: 'Expected exactly one invoice payment instruction' };
    }

    const payerSig = decodedTx.signatures[address(payerAddress)] ?? undefined;
    if (!isNonZeroSig(payerSig)) {
      return { isValid: false, reason: 'Payer signature missing or empty' };
    }

    try {
      const sim = await this.rpc
        .simulateTransaction(rawTx as any, {
          encoding: 'base64',
          sigVerify: false,
          replaceRecentBlockhash: false,
          commitment: 'confirmed',
        })
        .send();
      if (sim.value.err) {
        return { isValid: false, reason: `Simulation failed: ${JSON.stringify(sim.value.err)}` };
      }
    } catch (err) {
      return { isValid: false, reason: `Simulation RPC failed: ${(err as Error)?.message ?? err}` };
    }

    return { isValid: true, payer: payerAddress };
  }

  async settle(req: PaymentRequirements, header: string) {
    const v = await this.verify(req, header);
    if (!v.isValid) {
      return { success: false, error: v.reason };
    }

    const parsed = parseHeaderJson(header);
    const rawTx = String(parsed.payload.transaction);

    if (!this.useLocalFeePayer && !this.feePayerSigner && config.KORA_FEE_PAYER) {
      const res = await fetch(config.KORA_RPC_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': config.KORA_API_KEY,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'signAndSendTransaction',
          params: { transaction: rawTx },
        }),
      });
      if (!res.ok) {
        throw new Error(`Kora signAndSendTransaction HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        result?: { signature?: string };
        error?: { message?: string };
      };
      if (json.error || !json.result?.signature) {
        throw new Error(json.error?.message ?? 'Kora settle missing signature');
      }
      return { success: true, transaction: json.result.signature, payer: v.payer };
    }

    const feePayer = this.feePayerSigner ?? (await getRoleSigner('invoice_creator'));
    const txBytes = getBase64Encoder().encode(rawTx);
    const tx = getTransactionDecoder().decode(txBytes);
    const [feePayerSigMap] = await feePayer.signTransactions([tx as any]);
    const feePayerSig = feePayerSigMap[address(feePayer.address)];
    if (!feePayerSig) {
      throw new Error('Local feePayer failed to co-sign transaction');
    }

    const coSignedTx = {
      ...tx,
      signatures: {
        ...tx.signatures,
        [address(feePayer.address)]: feePayerSig,
      },
    };
    const wire = getBase64EncodedWireTransaction(coSignedTx);
    const sig = await this.rpc
      .sendTransaction(wire, { encoding: 'base64', preflightCommitment: 'confirmed' })
      .send();

    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const st = await this.rpc
        .getSignatureStatuses([sig as any], { searchTransactionHistory: true })
        .send();
      const s = st.value[0];
      if (s?.err) {
        throw new Error(`Settled transaction failed on-chain: ${JSON.stringify(s.err)}`);
      }
      if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') {
        return { success: true, transaction: sig, payer: v.payer };
      }
      await new Promise(r => setTimeout(r, 300));
    }

    return { success: true, transaction: sig, payer: v.payer };
  }
}

let activeFacilitator: Facilitator =
  config.CHAIN_MODE === 'devnet' ? new KoraX402Facilitator() : new MockFacilitator();

export function setFacilitatorForTests(custom: Facilitator | null) {
  activeFacilitator =
    custom ?? (config.CHAIN_MODE === 'devnet' ? new KoraX402Facilitator() : new MockFacilitator());
}

export const facilitator: Facilitator = new Proxy({} as Facilitator, {
  get(_target, prop) {
    const value = Reflect.get(activeFacilitator, prop, activeFacilitator);
    return typeof value === 'function' ? value.bind(activeFacilitator) : value;
  },
});

export { bs58 };
