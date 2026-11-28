import { createHash, randomBytes } from 'node:crypto';
import {
  AccountRole,
  type Address,
  type Instruction,
  type Rpc,
  type Signature,
  type SolanaRpcApi,
  address,
  appendTransactionMessageInstructions,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  getU32Encoder,
  partiallySignTransactionMessageWithSigners,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';
import {
  TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
} from '@solana-program/token';
import { config } from '../config.js';
import { computeRuleCommitment, splitTwoTier } from '../split.js';
import { getRoleSigner } from './signers.js';
import {
  ESPL_TOKEN_PROGRAM_ADDRESS,
  buildEnsureMagicAtaIx,
  checkDelegationRouting,
  deriveDlpBuffer,
  deriveDlpMetadata,
  deriveDlpRecord,
  deriveEphemeralAta,
  deriveEsplGlobalVault,
  deriveMagicFeeVault,
  derivePermissionPda,
  getTeeAuthToken,
  getTeeValidatorIdentity,
} from './per.js';
import {
  InvoiceState,
  PESA402_ERROR__ALREADY_DISTRIBUTED,
  PESA402_PROGRAM_ADDRESS,
  fetchGlobalConfig,
  fetchMaybeInvoice,
  fetchMaybeRuleHeader,
  findGlobalConfigPda,
  findOfframpClaimPda,
  findPrivateRulePda,
  findShieldTicketPda,
  getCloseInvoiceInstructionAsync,
  getCloseShieldTicketInstructionAsync,
  getCreatorEnsureInvoiceInstructionAsync,
  getOperatorSettleOfframpClaimInstructionAsync,
  getPerDistributeShieldedInstructionAsync,
  getPublicDistributeL1InstructionAsync,
  getRefundOfframpClaimInstructionAsync,
  getUserConfigurePrivateRuleInstructionAsync,
  getUserInitRuleHeaderAndDelegateInstructionAsync,
} from '../generated/pesa402/index.js';
import type {
  ChainService,
  DerivedInvoiceAddresses,
  OnchainInvoiceSummary,
  RuleShareInput,
} from './types.js';

const addressEncoder = getAddressEncoder();
const u32Encoder = getU32Encoder();

export interface SolanaChainOptions {
  rpcUrl?: string;
  skipPerRelay?: boolean;
}

export async function deriveRuleHeaderPda(
  owner: string | Address,
  version: number,
  programAddress: Address = address(config.PESA402_PROGRAM_ID),
): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress,
    seeds: [
      new TextEncoder().encode('rule:'),
      addressEncoder.encode(address(owner)),
      u32Encoder.encode(version),
    ],
  });
  return pda;
}

export async function deriveInvoicePda(
  rulePda: string | Address,
  invoiceIdHex: string,
  programAddress: Address = address(config.PESA402_PROGRAM_ID),
): Promise<Address> {
  const uuidBytes = Buffer.from(invoiceIdHex, 'hex');
  if (uuidBytes.length !== 16) {
    throw new Error('invoiceIdHex must decode to 16 bytes');
  }
  const [pda] = await getProgramDerivedAddress({
    programAddress,
    seeds: [
      new TextEncoder().encode('invoice:'),
      addressEncoder.encode(address(rulePda)),
      uuidBytes,
    ],
  });
  return pda;
}

export async function deriveEventAuthorityPda(
  programAddress: Address = address(config.PESA402_PROGRAM_ID),
): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress,
    seeds: [new TextEncoder().encode('__event_authority')],
  });
  return pda;
}

function isAlreadyDistributedError(err: unknown): boolean {
  const e = err as any;
  const code = e?.context?.code ?? e?.cause?.context?.code;
  if (code === PESA402_ERROR__ALREADY_DISTRIBUTED || code === Number(PESA402_ERROR__ALREADY_DISTRIBUTED)) {
    return true;
  }
  const haystack = [
    String(e?.message ?? err ?? ''),
    String(e?.cause?.message ?? ''),
    Array.isArray(e?.context?.logs) ? e.context.logs.join('\n') : '',
  ].join('\n');
  return (
    haystack.includes('AlreadyDistributed') ||
    haystack.includes('0x177a') ||
    haystack.includes(`#${PESA402_ERROR__ALREADY_DISTRIBUTED}`) ||
    haystack.includes(`Error Number: ${PESA402_ERROR__ALREADY_DISTRIBUTED}`)
  );
}

export class SolanaChain implements ChainService {
  mode = 'devnet' as const;
  readonly rpc: Rpc<SolanaRpcApi>;
  readonly programId: Address;
  readonly mint: Address;
  readonly skipPerRelay: boolean;

  constructor(opts: SolanaChainOptions = {}) {
    this.rpc = createSolanaRpc(opts.rpcUrl ?? config.SOLANA_RPC_URL);
    this.programId = address(config.PESA402_PROGRAM_ID);
    this.mint = address(config.USDC_MINT);
    this.skipPerRelay = opts.skipPerRelay ?? false;
  }

  async deriveUsdcAta(walletAddress: string): Promise<string> {
    const [ata] = await findAssociatedTokenPda({
      owner: address(walletAddress),
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      mint: this.mint,
    });
    return ata;
  }

  async deriveInvoiceAddresses({
    rulePda,
    invoiceIdHex,
  }: {
    rulePda: string;
    invoiceIdHex: string;
  }): Promise<DerivedInvoiceAddresses> {
    const invoicePda = await deriveInvoicePda(rulePda, invoiceIdHex, this.programId);
    const [vaultAta] = await findAssociatedTokenPda({
      owner: invoicePda,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      mint: this.mint,
    });
    const [offrampClaimPda] = await findOfframpClaimPda(
      { invoice: invoicePda },
      { programAddress: this.programId },
    );
    const [shieldTicketPda] = await findShieldTicketPda(
      { invoice: invoicePda },
      { programAddress: this.programId },
    );
    return {
      invoicePda,
      vaultAta,
      offrampClaimPda,
      shieldTicketPda,
      mint: this.mint,
    };
  }

  private async sendAndConfirm(
    rpc: Rpc<SolanaRpcApi>,
    feePayer: Awaited<ReturnType<typeof getRoleSigner>>,
    instructions: Instruction[],
    targetCommitment: 'confirmed' | 'finalized' = 'confirmed',
  ): Promise<{ signature: string; commitmentLevel: 'confirmed' | 'finalized' }> {
    const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const txMsg = pipe(
      createTransactionMessage({ version: 0 }),
      m => setTransactionMessageFeePayerSigner(feePayer, m),
      m => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
      m => appendTransactionMessageInstructions(instructions, m),
    );
    const signedTx = await signTransactionMessageWithSigners(txMsg);
    const wireTx = getBase64EncodedWireTransaction(signedTx);
    const signature = await rpc
      .sendTransaction(wireTx, { encoding: 'base64', preflightCommitment: 'confirmed' })
      .send();

    const deadline = Date.now() + 30_000;
    let level: 'confirmed' | 'finalized' = 'confirmed';
    while (Date.now() < deadline) {
      const res = await rpc.getSignatureStatuses([signature as Signature], { searchTransactionHistory: true }).send();
      const status = res.value[0];
      if (status?.err) {
        throw new Error(`Transaction ${signature} failed: ${JSON.stringify(status.err)}`);
      }
      if (status?.confirmationStatus === 'finalized') {
        return { signature, commitmentLevel: 'finalized' };
      }
      if (status?.confirmationStatus === 'confirmed') {
        level = 'confirmed';
        if (targetCommitment === 'confirmed') {
          return { signature, commitmentLevel: level };
        }
      }
      await new Promise(r => setTimeout(r, 400));
    }
    return { signature, commitmentLevel: level };
  }

  async buildRegisterRuleTx({
    owner,
    version,
    shares,
  }: {
    owner: string;
    version: number;
    shares: RuleShareInput[];
  }) {
    const sponsor = await getRoleSigner('invoice_creator');
    const ownerAddr = address(owner);

    // Avoid version collisions with existing on-chain RuleHeader PDAs (R)
    let candidateVersion = version;
    let rulePda = await deriveRuleHeaderPda(ownerAddr, candidateVersion, this.programId);
    for (let i = 0; i < 20; i++) {
      const info = await this.rpc.getAccountInfo(rulePda, { encoding: 'base64' }).send();
      if (!info.value) break;
      candidateVersion += 1;
      rulePda = await deriveRuleHeaderPda(ownerAddr, candidateVersion, this.programId);
    }

    const offrampShares = shares.filter(s => s.kind === 'mobile_money');
    const privateShares = shares.filter(s => s.kind !== 'mobile_money');
    const offrampBps = offrampShares.reduce((s, x) => s + x.bps, 0);
    const shieldedBps = privateShares.reduce((s, x) => s + x.bps, 0);
    const offrampIsResidual = offrampShares.some(s => s.isResidual);

    const salt = randomBytes(32);
    const commitment =
      shieldedBps > 0
        ? computeRuleCommitment(
            salt,
            privateShares.map(s => ({
              wallet: s.walletAddress ?? s.tokenAccount,
              bps: s.bps,
              isShieldedResidual: s.isShieldedResidual,
            })),
          )
        : new Uint8Array(32);

    const [globalConfig] = await findGlobalConfigPda({ programAddress: this.programId });
    const [privateRulePda] = await findPrivateRulePda(
      { ruleHeader: rulePda },
      { programAddress: this.programId },
    );
    const eventAuthority = await deriveEventAuthorityPda(this.programId);
    const bufferPrivateRule = await deriveDlpBuffer(privateRulePda, this.programId);
    const delegationRecordPrivateRule = await deriveDlpRecord(privateRulePda);
    const delegationMetadataPrivateRule = await deriveDlpMetadata(privateRulePda);

    const initIx = await getUserInitRuleHeaderAndDelegateInstructionAsync(
      {
        payer: sponsor,
        authority: createNoopSigner(ownerAddr),
        globalConfig,
        ruleHeader: rulePda,
        bufferPrivateRule,
        delegationRecordPrivateRule,
        delegationMetadataPrivateRule,
        privateRule: privateRulePda,
        eventAuthority,
        program: this.programId,
        version: candidateVersion,
        offrampBps,
        shieldedBps,
        offrampIsResidual,
        expectedCommitment: commitment,
      },
      { programAddress: this.programId },
    );

    const { value: latestBlockhash } = await this.rpc
      .getLatestBlockhash({ commitment: 'confirmed' })
      .send();

    const baseMsg = pipe(
      createTransactionMessage({ version: 0 }),
      m => setTransactionMessageFeePayerSigner(sponsor, m),
      m => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
      m => appendTransactionMessageInstructions([initIx], m),
    );
    const partiallySigned = await partiallySignTransactionMessageWithSigners(baseMsg);
    const baseUnsignedTx = getBase64EncodedWireTransaction(partiallySigned);

    let perUnsignedTx: string | null = null;
    if (shieldedBps > 0) {
      const permission = await derivePermissionPda(privateRulePda);
      const perIx = await getUserConfigurePrivateRuleInstructionAsync(
        {
          authority: createNoopSigner(ownerAddr),
          privateRule: privateRulePda,
          permission,
          eventAuthority,
          program: this.programId,
          salt: new Uint8Array(salt),
          shares: privateShares.map(s => ({
            wallet: address(s.walletAddress ?? s.tokenAccount),
            bps: s.bps,
            isShieldedResidual: s.isShieldedResidual,
          })),
        },
        { programAddress: this.programId },
      );

      let perBlockhash = latestBlockhash;
      try {
        const teeRpc = createSolanaRpc(config.MAGICBLOCK_TEE_URL);
        perBlockhash = (await teeRpc.getLatestBlockhash().send()).value;
      } catch {
        // Fallback to L1 blockhash when TEE RPC is unreachable in offline environments
      }

      const perMsg = pipe(
        createTransactionMessage({ version: 0 }),
        m => setTransactionMessageFeePayer(ownerAddr, m),
        m => setTransactionMessageLifetimeUsingBlockhash(perBlockhash, m),
        m => appendTransactionMessageInstructions([perIx], m),
      );
      const compiledPer = await partiallySignTransactionMessageWithSigners(perMsg);
      perUnsignedTx = getBase64EncodedWireTransaction(compiledPer);
    }

    return {
      ruleVersion: candidateVersion,
      rulePda,
      privateRulePda: shieldedBps > 0 ? privateRulePda : null,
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

  async confirmRegisterRule({
    owner,
    version,
    rulePda,
    privateRulePda,
    signature,
    perSignature,
    expectedCommitmentHex,
  }: {
    owner: string;
    version: number;
    rulePda: string;
    privateRulePda: string | null;
    signature: string;
    perSignature?: string;
    expectedCommitmentHex: string;
    shares: RuleShareInput[];
  }) {
    const statusRes = await this.rpc
      .getSignatureStatuses([signature as Signature], { searchTransactionHistory: true })
      .send();
    const st = statusRes.value[0];
    if (st?.err) {
      throw new Error(`Rule registration tx failed: ${JSON.stringify(st.err)}`);
    }

    const header = await fetchMaybeRuleHeader(this.rpc, address(rulePda));
    if (!header.exists) {
      throw new Error('RuleHeader account not found on-chain yet');
    }
    if (header.data.authority !== owner) {
      throw new Error('RuleHeader authority does not match user wallet');
    }
    if (header.data.version !== version) {
      throw new Error('RuleHeader version mismatch');
    }
    const onchainHex = Buffer.from(header.data.expectedCommitment).toString('hex');
    if (onchainHex !== expectedCommitmentHex) {
      throw new Error('RuleHeader commitment mismatch');
    }

    let perConfigured = false;
    if (privateRulePda && perSignature) {
      perConfigured = true;
    }
    return { perConfigured };
  }

  async createInvoice({
    owner,
    ruleVersion,
    rulePda,
    invoiceIdHex,
    amountBase,
    expiresAt,
    memo,
  }: {
    owner: string;
    ruleVersion: number;
    rulePda: string;
    invoiceIdHex: string;
    amountBase: bigint;
    expiresAt: Date;
    memo?: string | null;
  }) {
    const sponsor = await getRoleSigner('invoice_creator');
    const derivedRulePda = rulePda || (await deriveRuleHeaderPda(owner, ruleVersion, this.programId));
    const addrs = await this.deriveInvoiceAddresses({ rulePda: derivedRulePda, invoiceIdHex });

    const [globalConfig] = await findGlobalConfigPda({ programAddress: this.programId });
    const eventAuthority = await deriveEventAuthorityPda(this.programId);
    const uuidBytes = new Uint8Array(Buffer.from(invoiceIdHex, 'hex'));
    const memoHash = memo
      ? new Uint8Array(createHash('sha256').update(memo, 'utf8').digest())
      : new Uint8Array(32);

    const ix = await getCreatorEnsureInvoiceInstructionAsync(
      {
        payer: sponsor,
        globalConfig,
        ruleHeader: address(derivedRulePda),
        invoice: address(addrs.invoicePda),
        usdcMint: this.mint,
        invoiceVault: address(addrs.vaultAta),
        eventAuthority,
        program: this.programId,
        invoiceUuid: uuidBytes,
        amountBase,
        expiresAt: BigInt(Math.floor(expiresAt.getTime() / 1000)),
        memoHash,
      },
      { programAddress: this.programId },
    );

    const { signature } = await this.sendAndConfirm(this.rpc, sponsor, [ix], 'confirmed');
    return {
      invoicePda: addrs.invoicePda,
      vaultAta: addrs.vaultAta,
      mint: addrs.mint,
      signature,
    };
  }

  async getVaultBalance(vaultAta: string): Promise<bigint> {
    const info = await this.rpc.getAccountInfo(address(vaultAta), { encoding: 'base64' }).send();
    if (!info.value?.data) return 0n;
    const raw = Buffer.from(info.value.data[0], 'base64');
    if (raw.length < 72) return 0n;
    return raw.readBigUInt64LE(64);
  }

  async getInvoiceState(invoicePda: string, vaultAta: string): Promise<OnchainInvoiceSummary> {
    const [maybeInv, vaultBalance] = await Promise.all([
      fetchMaybeInvoice(this.rpc, address(invoicePda)),
      this.getVaultBalance(vaultAta),
    ]);
    if (!maybeInv.exists) {
      return {
        exists: false,
        state: null,
        vaultBalance,
        grossDistributed: 0n,
        feeDistributed: 0n,
        offrampDistributed: 0n,
        shieldedDistributed: 0n,
        payer: null,
      };
    }
    const st =
      maybeInv.data.state === InvoiceState.Open
        ? 'open'
        : maybeInv.data.state === InvoiceState.DistributedL1
          ? 'distributed_l1'
          : maybeInv.data.state === InvoiceState.Completed
            ? 'completed'
            : 'cancelled';
    const defaultAddr = '11111111111111111111111111111111';
    return {
      exists: true,
      state: st,
      vaultBalance,
      grossDistributed: maybeInv.data.grossDistributed,
      feeDistributed: maybeInv.data.feeDistributed,
      offrampDistributed: maybeInv.data.offrampDistributed,
      shieldedDistributed: maybeInv.data.shieldedDistributed,
      payer: maybeInv.data.payer === defaultAddr ? null : maybeInv.data.payer,
    };
  }

  async distribute({
    invoicePda,
    rulePda,
    privateRulePda,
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
    const cranker = await getRoleSigner('cranker');
    const [globalConfig] = await findGlobalConfigPda({ programAddress: this.programId });
    const cfg = await fetchGlobalConfig(this.rpc, globalConfig);

    const [offrampConfigVault] = await findAssociatedTokenPda({
      owner: globalConfig,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      mint: this.mint,
    });
    const invAddr = address(invoicePda);
    const [offrampClaimPda] = await findOfframpClaimPda(
      { invoice: invAddr },
      { programAddress: this.programId },
    );
    const [shieldTicketPda] = await findShieldTicketPda(
      { invoice: invAddr },
      { programAddress: this.programId },
    );

    const ticketEata = await deriveEphemeralAta(shieldTicketPda, this.mint);
    const esplGlobalVault = await deriveEsplGlobalVault(this.mint);
    const [esplVaultTokenAcc] = await findAssociatedTokenPda({
      owner: esplGlobalVault,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      mint: this.mint,
    });
    const ticketEataBuffer = await deriveDlpBuffer(ticketEata, ESPL_TOKEN_PROGRAM_ADDRESS);
    const ticketEataDelegationRecord = await deriveDlpRecord(ticketEata);
    const ticketEataDelegationMetadata = await deriveDlpMetadata(ticketEata);

    const ticketBuf = await deriveDlpBuffer(shieldTicketPda, this.programId);
    const ticketRec = await deriveDlpRecord(shieldTicketPda);
    const ticketMeta = await deriveDlpMetadata(shieldTicketPda);

    const eventAuthority = await deriveEventAuthorityPda(this.programId);

    const distL1Ix = await getPublicDistributeL1InstructionAsync(
      {
        payer: cranker,
        globalConfig,
        ruleHeader: address(rulePda),
        invoice: invAddr,
        usdcMint: this.mint,
        invoiceVault: address(vaultAta),
        protocolTreasuryAta: cfg.data.protocolTreasuryAta,
        offrampConfigVault,
        offrampClaim: offrampClaimPda,
        bufferShieldTicket: ticketBuf,
        delegationRecordShieldTicket: ticketRec,
        delegationMetadataShieldTicket: ticketMeta,
        shieldTicket: shieldTicketPda,
        ticketEata,
        esplGlobalVault,
        esplVaultTokenAcc,
        ticketEataBuffer,
        ticketEataDelegationRecord,
        ticketEataDelegationMetadata,
        eventAuthority,
        program: this.programId,
      },
      { programAddress: this.programId },
    );

    let l1Sig = 'already_distributed';
    let commitmentLevel: 'confirmed' | 'finalized' = 'confirmed';
    try {
      const sent = await this.sendAndConfirm(this.rpc, cranker, [distL1Ix], 'confirmed');
      l1Sig = sent.signature;
      commitmentLevel = sent.commitmentLevel;
    } catch (err) {
      if (!isAlreadyDistributedError(err)) throw err;
      const sigs = await this.rpc.getSignaturesForAddress(invAddr, { limit: 5 }).send();
      l1Sig = sigs[0]?.signature ?? 'already_distributed';
      commitmentLevel = sigs[0]?.confirmationStatus === 'finalized' ? 'finalized' : 'confirmed';
    }

    const invAfter = await fetchMaybeInvoice(this.rpc, invAddr);
    if (!invAfter.exists) {
      throw new Error('Invoice account missing after public_distribute_l1');
    }

    const gross = invAfter.data.grossDistributed;
    const privateShares = shares.filter(s => s.kind !== 'mobile_money');
    const { tier1, privateAmounts } = splitTwoTier({
      grossAmount: gross,
      platformFeeBps: cfg.data.platformFeeBps,
      offrampBps,
      shieldedBps,
      offrampIsResidual,
      privateShares: privateShares.map(s => ({
        bps: s.bps,
        isShieldedResidual: s.isShieldedResidual,
      })),
    });

    let pIdx = 0;
    const amounts = shares.map(s => {
      if (s.kind === 'mobile_money') return tier1.offrampAmount;
      return privateAmounts[pIdx++] ?? 0n;
    });

    let perSignature: string | null = null;
    let shieldedStatus: 'none' | 'pending_per' | 'completed' =
      tier1.shieldedAmount > 0n ? 'pending_per' : 'none';

    if (tier1.shieldedAmount > 0n && privateRulePda && !this.skipPerRelay) {
      try {
        const routing = await checkDelegationRouting(config.MAGICBLOCK_ROUTER_URL, [
          privateRulePda,
          shieldTicketPda,
          ticketEata,
        ]);
        if (routing.allDelegated && routing.fqdn) {
          const teeToken = await getTeeAuthToken(routing.fqdn, cranker);
          const teeRpc = createSolanaRpc(
            `${routing.fqdn.replace(/\/$/, '')}?token=${encodeURIComponent(teeToken)}`,
          );
          const validatorIdentity = address(await getTeeValidatorIdentity(routing.fqdn));
          const magicFeeVault = await deriveMagicFeeVault(validatorIdentity);
          const [ticketAta] = await findAssociatedTokenPda({
            owner: shieldTicketPda,
            tokenProgram: TOKEN_PROGRAM_ADDRESS,
            mint: this.mint,
          });

          const ensureIxs: Instruction[] = [];
          const destMetas: { address: Address; role: AccountRole.WRITABLE }[] = [];
          for (const s of privateShares) {
            const ownerWallet = address(s.walletAddress ?? s.tokenAccount);
            ensureIxs.push(await buildEnsureMagicAtaIx(cranker.address, ownerWallet, this.mint));
            const [destAta] = await findAssociatedTokenPda({
              owner: ownerWallet,
              tokenProgram: TOKEN_PROGRAM_ADDRESS,
              mint: this.mint,
            });
            destMetas.push({ address: destAta, role: AccountRole.WRITABLE });
          }

          const basePerIx = await getPerDistributeShieldedInstructionAsync(
            {
              payer: cranker,
              privateRule: address(privateRulePda),
              shieldTicket: shieldTicketPda,
              usdcMint: this.mint,
              ticketAta,
              ticketEata,
              magicFeeVault,
              eventAuthority,
              program: this.programId,
            },
            { programAddress: this.programId },
          );
          const perIx = {
            ...basePerIx,
            accounts: [...basePerIx.accounts, ...destMetas],
          } as unknown as Instruction;

          const sentPer = await this.sendAndConfirm(
            teeRpc,
            cranker,
            [...ensureIxs, perIx],
            'confirmed',
          );
          perSignature = sentPer.signature;
          shieldedStatus = 'completed';
        }
      } catch (e) {
        console.warn('PER distribution deferred to worker retry:', (e as Error)?.message ?? e);
      }
    }

    return {
      signature: l1Sig,
      perSignature,
      shieldedStatus,
      commitmentLevel,
      amounts,
      offrampClaimPda: tier1.offrampAmount > 0n ? offrampClaimPda : null,
      shieldTicketPda: tier1.shieldedAmount > 0n ? shieldTicketPda : null,
    };
  }

  async settleOffRampClaim({ invoicePda }: { invoicePda: string }) {
    const operator = await getRoleSigner('offramp_operator');
    const [globalConfig] = await findGlobalConfigPda({ programAddress: this.programId });
    const cfg = await fetchGlobalConfig(this.rpc, globalConfig);
    const invAddr = address(invoicePda);
    const [offrampClaim] = await findOfframpClaimPda(
      { invoice: invAddr },
      { programAddress: this.programId },
    );
    const inv = await fetchMaybeInvoice(this.rpc, invAddr);
    const rentSponsor = inv.exists ? inv.data.rentSponsor : cfg.data.rentSponsor;

    const [offrampConfigVault] = await findAssociatedTokenPda({
      owner: globalConfig,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      mint: this.mint,
    });

    const eventAuthority = await deriveEventAuthorityPda(this.programId);

    const ix = await getOperatorSettleOfframpClaimInstructionAsync(
      {
        offrampOperator: operator,
        globalConfig,
        rentSponsor,
        offrampClaim,
        usdcMint: this.mint,
        offrampConfigVault,
        protocolTreasuryAta: cfg.data.protocolTreasuryAta,
        eventAuthority,
        program: this.programId,
      },
      { programAddress: this.programId },
    );
    const { signature } = await this.sendAndConfirm(this.rpc, operator, [ix], 'confirmed');
    return { signature };
  }

  async refundOffRampClaim({
    invoicePda,
    recipientWallet,
  }: {
    invoicePda: string;
    recipientWallet: string;
  }) {
    const operator = await getRoleSigner('offramp_operator');
    const [globalConfig] = await findGlobalConfigPda({ programAddress: this.programId });
    const cfg = await fetchGlobalConfig(this.rpc, globalConfig);
    const invAddr = address(invoicePda);
    const [offrampClaim] = await findOfframpClaimPda(
      { invoice: invAddr },
      { programAddress: this.programId },
    );
    const inv = await fetchMaybeInvoice(this.rpc, invAddr);
    const rentSponsor = inv.exists ? inv.data.rentSponsor : cfg.data.rentSponsor;

    const [offrampConfigVault] = await findAssociatedTokenPda({
      owner: globalConfig,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      mint: this.mint,
    });
    const recipientAuth = address(recipientWallet);
    const [recipientAta] = await findAssociatedTokenPda({
      owner: recipientAuth,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
      mint: this.mint,
    });

    const eventAuthority = await deriveEventAuthorityPda(this.programId);

    const ix = await getRefundOfframpClaimInstructionAsync(
      {
        caller: operator,
        globalConfig,
        rentSponsor,
        offrampClaim,
        recipientAuthority: recipientAuth,
        usdcMint: this.mint,
        offrampConfigVault,
        recipientAta,
        eventAuthority,
        program: this.programId,
      },
      { programAddress: this.programId },
    );
    const { signature } = await this.sendAndConfirm(this.rpc, operator, [ix], 'confirmed');
    return { signature };
  }

  async closeShieldTicket({ invoicePda }: { invoicePda: string }) {
    const cranker = await getRoleSigner('cranker');
    const invAddr = address(invoicePda);
    const inv = await fetchMaybeInvoice(this.rpc, invAddr);
    if (!inv.exists) throw new Error('Invoice not found for closeShieldTicket');
    const [shieldTicket] = await findShieldTicketPda(
      { invoice: invAddr },
      { programAddress: this.programId },
    );
    const ticketEata = await deriveEphemeralAta(shieldTicket, this.mint);
    const ix = await getCloseShieldTicketInstructionAsync(
      {
        rentSponsor: inv.data.rentSponsor,
        invoice: invAddr,
        shieldTicket,
        ticketEata,
      },
      { programAddress: this.programId },
    );
    const { signature } = await this.sendAndConfirm(this.rpc, cranker, [ix], 'confirmed');
    return { signature };
  }

  async closeInvoice({ rulePda, invoicePda }: { rulePda: string; invoicePda: string }) {
    const invAddr = address(invoicePda);
    const inv = await fetchMaybeInvoice(this.rpc, invAddr);
    if (!inv.exists) throw new Error('Invoice already closed');

    // Use the exact rent_sponsor signer if it matches invoice_creator, else cranker
    const creator = await getRoleSigner('invoice_creator');
    const feePayer = inv.data.rentSponsor === creator.address ? creator : await getRoleSigner('cranker');

    const [globalConfig] = await findGlobalConfigPda({ programAddress: this.programId });
    const [offrampClaim] = await findOfframpClaimPda(
      { invoice: invAddr },
      { programAddress: this.programId },
    );
    const [shieldTicket] = await findShieldTicketPda(
      { invoice: invAddr },
      { programAddress: this.programId },
    );

    const eventAuthority = await deriveEventAuthorityPda(this.programId);

    const ix = await getCloseInvoiceInstructionAsync(
      {
        globalConfig,
        ruleHeader: address(rulePda),
        rentSponsor: inv.data.rentSponsor,
        invoice: invAddr,
        invoiceVault: inv.data.vaultAta,
        offrampClaim,
        shieldTicket,
        eventAuthority,
        program: this.programId,
      },
      { programAddress: this.programId },
    );
    const { signature } = await this.sendAndConfirm(this.rpc, feePayer, [ix], 'confirmed');
    return { signature };
  }
}

export { getSignatureFromTransaction };
