import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import bs58 from 'bs58';
import {
  address,
  appendTransactionMessageInstructions,
  createClient,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  partiallySignTransactionMessageWithSigners,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type KeyPairSigner,
} from '@solana/kit';
import { surfpool } from '@solana/surfpool/kit';
import { createKeychainSigner } from '@solana/keychain';
import {
  TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  getTransferCheckedInstruction,
} from '@solana-program/token';
import { getTransferSolInstruction } from '@solana-program/system';

import { config } from '../src/config.js';
import { SolanaChain, deriveEventAuthorityPda } from '../src/chain/solana.js';
import { KoraX402Facilitator } from '../src/x402/facilitator.js';
import { setRoleSignerForTests, type RoleSigner } from '../src/chain/signers.js';
import {
  PESA402_PROGRAM_ADDRESS,
  findGlobalConfigPda,
  getAdminInitGlobalInstructionAsync,
  getPayerPayInvoiceInstructionAsync,
  getRefundOfframpClaimInstructionAsync,
  getRefundStrayVaultFundsInstructionAsync,
} from '../src/generated/pesa402/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SO_PATH = path.resolve(__dirname, '../../target/deploy/pesa402.so');
const USDC_MINT = address(config.USDC_MINT);

function makeSplMintData(authority: Address, decimals: number): Uint8Array {
  const buf = Buffer.alloc(82);
  buf.writeUInt32LE(1, 0); // COption::Some
  Buffer.from(getAddressEncoder().encode(authority)).copy(buf, 4);
  buf.writeBigUInt64LE(1_000_000_000_000n, 36);
  buf[44] = decimals;
  buf[45] = 1; // is_initialized
  return new Uint8Array(buf);
}

async function readClockUnixTimestamp(rpc: ReturnType<typeof createSolanaRpc>): Promise<number> {
  const info = await rpc
    .getAccountInfo(address('SysvarC1ock11111111111111111111111111111111'), { encoding: 'base64' })
    .send();
  if (!info.value?.data) throw new Error('Clock sysvar missing');
  const raw = Buffer.from(info.value.data[0], 'base64');
  return Number(raw.readBigInt64LE(32));
}

async function sendSignedTx(
  rpc: ReturnType<typeof createSolanaRpc>,
  wireBase64: string,
): Promise<string> {
  const sig = await rpc
    .sendTransaction(wireBase64 as any, { encoding: 'base64', preflightCommitment: 'confirmed' })
    .send();
  for (let i = 0; i < 40; i++) {
    const st = await rpc.getSignatureStatuses([sig as any], { searchTransactionHistory: true }).send();
    const s = st.value[0];
    if (s?.err) throw new Error(`Tx ${sig} failed: ${JSON.stringify(s.err)}`);
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return sig;
    await new Promise(r => setTimeout(r, 150));
  }
  return sig;
}

let client: any;
let rpc: ReturnType<typeof createSolanaRpc>;
let solanaChain: SolanaChain;
let koraFacilitator: KoraX402Facilitator;
let admin: KeyPairSigner;
let creatorKp: KeyPairSigner;
let crankerKp: KeyPairSigner;
let operatorKp: KeyPairSigner;
let treasuryOwner: KeyPairSigner;
let treasuryAta: Address;

before(async () => {
  client = await createClient().use(surfpool({ surfnet: { offline: true } }));
  rpc = createSolanaRpc(client.rpcUrl);

  client.surfnet.deploy({
    programId: PESA402_PROGRAM_ADDRESS,
    soPath: SO_PATH,
  });

  admin = await generateKeyPairSigner();
  creatorKp = await generateKeyPairSigner();
  crankerKp = await generateKeyPairSigner();
  operatorKp = await generateKeyPairSigner();
  treasuryOwner = await generateKeyPairSigner();

  for (const kp of [admin, creatorKp, crankerKp, operatorKp, treasuryOwner]) {
    client.surfnet.fundSol(kp.address, 10_000_000_000);
  }

  // Seed USDC_MINT and treasury ATA
  client.surfnet.setAccount(USDC_MINT, 2_000_000, Array.from(makeSplMintData(admin.address, 6)), TOKEN_PROGRAM_ADDRESS);
  client.surfnet.fundToken(treasuryOwner.address, USDC_MINT, 0);
  [treasuryAta] = await findAssociatedTokenPda({
    owner: treasuryOwner.address,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    mint: USDC_MINT,
  });

  const creatorSigner = (await createKeychainSigner({
    backend: 'memory',
    keyPair: creatorKp.keyPair,
  })) as RoleSigner;
  const crankerSigner = (await createKeychainSigner({
    backend: 'memory',
    keyPair: crankerKp.keyPair,
  })) as RoleSigner;
  const operatorSigner = (await createKeychainSigner({
    backend: 'memory',
    keyPair: operatorKp.keyPair,
  })) as RoleSigner;

  setRoleSignerForTests('invoice_creator', creatorSigner);
  setRoleSignerForTests('cranker', crankerSigner);
  setRoleSignerForTests('offramp_operator', operatorSigner);

  // Initialize GlobalConfig on Surfnet
  const [globalConfig] = await findGlobalConfigPda({ programAddress: PESA402_PROGRAM_ADDRESS });
  const initGlobalIx = await getAdminInitGlobalInstructionAsync({
    admin,
    globalConfig,
    usdcMint: USDC_MINT,
    invoiceCreator: creatorKp.address,
    crankAuthority: crankerKp.address,
    offrampOperator: operatorKp.address,
    rentSponsor: creatorKp.address,
    protocolTreasuryAta: treasuryAta,
    teeValidator: address(config.MAGICBLOCK_TEE_VALIDATOR),
    platformFeeBps: 0,
    offrampSlaSeconds: 86_400n,
  });

  const { value: bh } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayerSigner(admin, m),
    m => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    m => appendTransactionMessageInstructions([initGlobalIx], m),
  );
  const signed = await signTransactionMessageWithSigners(msg);
  await sendSignedTx(rpc, getBase64EncodedWireTransaction(signed));

  solanaChain = new SolanaChain({ rpcUrl: client.rpcUrl, skipPerRelay: true });
  koraFacilitator = new KoraX402Facilitator({
    rpcUrl: client.rpcUrl,
    feePayerSigner: creatorSigner,
    useLocalFeePayer: true,
  });
});

after(() => {
  setRoleSignerForTests('invoice_creator', null);
  setRoleSignerForTests('cranker', null);
  setRoleSignerForTests('offramp_operator', null);
  client?.surfnet?.stop();
});

test('0-SOL authority gasless rule creation, Kora x402 security, overpayment split, SLA refund, and rent close on Surfnet', async () => {
  // 1. 0-SOL freelancer authority builds + signs Rule v1 gaslessly
  const freelancer = await generateKeyPairSigner();
  const balBefore = (await rpc.getBalance(freelancer.address).send()).value;
  assert.equal(balBefore, 0n);

  const shares = [
    {
      destinationId: randomUUID(),
      kind: 'mobile_money' as const,
      walletAddress: freelancer.address,
      tokenAccount: await solanaChain.deriveUsdcAta(freelancer.address),
      bps: 10000,
      isResidual: true,
      isShieldedResidual: false,
    },
  ];
  const prep = await solanaChain.buildRegisterRuleTx({
    owner: freelancer.address,
    version: 1,
    shares,
  });
  assert.equal(prep.ruleVersion, 1);
  assert.equal(prep.perUnsignedTx, null);

  // Freelancer co-signs as authority on the already-sponsored wire tx
  const { getBase64Encoder, getTransactionDecoder } = await import('@solana/kit');
  const wireBytes = getBase64Encoder().encode(prep.baseUnsignedTx);
  const partialTx = getTransactionDecoder().decode(wireBytes);
  const [authSigMap] = await freelancer.signTransactions([partialTx as any]);
  const fullTx = {
    ...partialTx,
    signatures: { ...partialTx.signatures, ...authSigMap },
  };
  const ruleSig = await sendSignedTx(rpc, getBase64EncodedWireTransaction(fullTx));

  await solanaChain.confirmRegisterRule({
    owner: freelancer.address,
    version: 1,
    rulePda: prep.rulePda,
    privateRulePda: null,
    signature: ruleSig,
    expectedCommitmentHex: prep.commitmentHex,
    shares,
  });

  // 0-SOL authority stayed 0 lamports; version collision skips v1 -> v2
  assert.equal((await rpc.getBalance(freelancer.address).send()).value, 0n);
  const prepV2 = await solanaChain.buildRegisterRuleTx({
    owner: freelancer.address,
    version: 1,
    shares,
  });
  assert.equal(prepV2.ruleVersion, 2);

  // 2. Idempotent creator_ensure_invoice
  const nowSec = await readClockUnixTimestamp(rpc);
  const expiresAt = new Date((nowSec + 3600) * 1000);
  const inv1IdHex = randomUUID().replace(/-/g, '');
  const ens1a = await solanaChain.createInvoice({
    owner: freelancer.address,
    ruleVersion: 1,
    rulePda: prep.rulePda,
    invoiceIdHex: inv1IdHex,
    amountBase: 10_000_000n,
    expiresAt,
    memo: 'Invoice 1',
  });
  const ens1b = await solanaChain.createInvoice({
    owner: freelancer.address,
    ruleVersion: 1,
    rulePda: prep.rulePda,
    invoiceIdHex: inv1IdHex,
    amountBase: 10_000_000n,
    expiresAt,
    memo: 'Invoice 1',
  });
  assert.equal(ens1a.invoicePda, ens1b.invoicePda);

  // Fund a payer with USDC (and 0 SOL, using Kora fee sponsorship)
  const payer = await generateKeyPairSigner();
  client.surfnet.fundToken(payer.address, USDC_MINT, 100_000_000);
  const [payerAta] = await findAssociatedTokenPda({
    owner: payer.address,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    mint: USDC_MINT,
  });

  const feePayerAddr = address(await koraFacilitator.getFeePayerAddress());
  const req1 = {
    scheme: 'exact' as const,
    network: config.SOLANA_CLUSTER_CAIP2,
    maxAmountRequired: '10000000',
    resource: 'http://localhost/pay/@user/1',
    description: 'Invoice 1',
    mimeType: 'application/json',
    payTo: ens1a.invoicePda,
    maxTimeoutSeconds: 60,
    asset: USDC_MINT,
    extra: { feePayer: feePayerAddr, vaultAta: ens1a.vaultAta },
  };

  // 3A. Malicious feePayer-drain tx MUST be rejected
  const { value: bhEvil } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const evilMsg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayer(feePayerAddr, m),
    m => setTransactionMessageLifetimeUsingBlockhash(bhEvil, m),
    m =>
      appendTransactionMessageInstructions(
        [
          getTransferSolInstruction({
            source: createNoopSigner(feePayerAddr),
            destination: payer.address,
            amount: 1_000_000_000n,
          }),
          getTransferCheckedInstruction({
            source: payerAta,
            mint: USDC_MINT,
            destination: address(ens1a.vaultAta),
            authority: payer,
            amount: 10_000_000n,
            decimals: 6,
          }),
        ],
        m,
      ),
  );
  const evilPartial = await partiallySignTransactionMessageWithSigners(evilMsg);
  const evilHeader = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: { network: req1.network },
      payload: { transaction: getBase64EncodedWireTransaction(evilPartial) },
    }),
  ).toString('base64');
  const evilVerify = await koraFacilitator.verify(req1, evilHeader);
  assert.equal(evilVerify.isValid, false);
  assert.equal(evilVerify.reason, 'fee_payer_in_instruction_accounts');

  // 3B. Stock TransferChecked through Kora settles Invoice 1 cleanly
  const { value: bh1 } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const stockMsg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayer(feePayerAddr, m),
    m => setTransactionMessageLifetimeUsingBlockhash(bh1, m),
    m =>
      appendTransactionMessageInstructions(
        [
          getTransferCheckedInstruction({
            source: payerAta,
            mint: USDC_MINT,
            destination: address(ens1a.vaultAta),
            authority: payer,
            amount: 10_000_000n,
            decimals: 6,
          }),
        ],
        m,
      ),
  );
  const stockPartial = await partiallySignTransactionMessageWithSigners(stockMsg);
  const stockHeader = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: { network: req1.network },
      payload: { transaction: getBase64EncodedWireTransaction(stockPartial) },
    }),
  ).toString('base64');
  const settled1 = await koraFacilitator.settle(req1, stockHeader);
  assert.equal(settled1.success, true);

  await solanaChain.distribute({
    invoiceId: randomUUID(),
    invoicePda: ens1a.invoicePda,
    rulePda: prep.rulePda,
    privateRulePda: null,
    vaultAta: ens1a.vaultAta,
    amountBase: 10_000_000n,
    offrampBps: 10000,
    shieldedBps: 0,
    offrampIsResidual: true,
    shares,
  });
  await solanaChain.settleOffRampClaim({ invoicePda: ens1a.invoicePda });
  assert.equal(await solanaChain.getVaultBalance(treasuryAta), 10_000_000n);
  await solanaChain.closeInvoice({ rulePda: prep.rulePda, invoicePda: ens1a.invoicePda });

  // 4. Invoice 2: payer_pay_invoice CPI with 12 USDC overpayment -> full split + AlreadyDistributed recovery + 24h SLA refund
  const inv2IdHex = randomUUID().replace(/-/g, '');
  const ens2 = await solanaChain.createInvoice({
    owner: freelancer.address,
    ruleVersion: 1,
    rulePda: prep.rulePda,
    invoiceIdHex: inv2IdHex,
    amountBase: 10_000_000n,
    expiresAt,
    memo: 'Overpay',
  });
  const req2 = {
    ...req1,
    payTo: ens2.invoicePda,
    extra: { feePayer: feePayerAddr, vaultAta: ens2.vaultAta },
  };
  const [globalConfig] = await findGlobalConfigPda({ programAddress: PESA402_PROGRAM_ADDRESS });
  const eventAuthority = await deriveEventAuthorityPda(PESA402_PROGRAM_ADDRESS);
  const cpiIx = await getPayerPayInvoiceInstructionAsync({
    payerAuthority: payer,
    globalConfig,
    invoice: address(ens2.invoicePda),
    usdcMint: USDC_MINT,
    payerAta,
    invoiceVault: address(ens2.vaultAta),
    eventAuthority,
    program: PESA402_PROGRAM_ADDRESS,
    amount: 12_000_000n,
  });
  const { value: bh2 } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const cpiMsg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayer(feePayerAddr, m),
    m => setTransactionMessageLifetimeUsingBlockhash(bh2, m),
    m => appendTransactionMessageInstructions([cpiIx], m),
  );
  const cpiPartial = await partiallySignTransactionMessageWithSigners(cpiMsg);
  const cpiHeader = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: { network: req2.network },
      payload: { transaction: getBase64EncodedWireTransaction(cpiPartial) },
    }),
  ).toString('base64');
  const settled2 = await koraFacilitator.settle(req2, cpiHeader);
  assert.equal(settled2.success, true);

  const dist2a = await solanaChain.distribute({
    invoiceId: randomUUID(),
    invoicePda: ens2.invoicePda,
    rulePda: prep.rulePda,
    privateRulePda: null,
    vaultAta: ens2.vaultAta,
    amountBase: 10_000_000n,
    offrampBps: 10000,
    shieldedBps: 0,
    offrampIsResidual: true,
    shares,
  });
  assert.deepEqual(dist2a.amounts, [12_000_000n]);

  // Idempotent second distribute call recovers from AlreadyDistributed
  const dist2b = await solanaChain.distribute({
    invoiceId: randomUUID(),
    invoicePda: ens2.invoicePda,
    rulePda: prep.rulePda,
    privateRulePda: null,
    vaultAta: ens2.vaultAta,
    amountBase: 10_000_000n,
    offrampBps: 10000,
    shieldedBps: 0,
    offrampIsResidual: true,
    shares,
  });
  assert.deepEqual(dist2b.amounts, [12_000_000n]);

  // Recipient cannot refund before 24h SLA expires, but CAN permissionlessly after +24h
  client.surfnet.fundSol(freelancer.address, 500_000_000);
  const refundIxEarly = await getRefundOfframpClaimInstructionAsync({
    caller: freelancer,
    globalConfig,
    rentSponsor: creatorKp.address,
    offrampClaim: address((await solanaChain.deriveInvoiceAddresses({ rulePda: prep.rulePda, invoiceIdHex: inv2IdHex })).offrampClaimPda),
    recipientAuthority: freelancer.address,
    usdcMint: USDC_MINT,
    offrampConfigVault: (await findAssociatedTokenPda({ owner: globalConfig, tokenProgram: TOKEN_PROGRAM_ADDRESS, mint: USDC_MINT }))[0],
    recipientAta: address(await solanaChain.deriveUsdcAta(freelancer.address)),
    eventAuthority,
    program: PESA402_PROGRAM_ADDRESS,
  });
  const { value: bh3 } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const earlyMsg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayerSigner(freelancer, m),
    m => setTransactionMessageLifetimeUsingBlockhash(bh3, m),
    m => appendTransactionMessageInstructions([refundIxEarly], m),
  );
  const earlySigned = await signTransactionMessageWithSigners(earlyMsg);
  await assert.rejects(
    sendSignedTx(rpc, getBase64EncodedWireTransaction(earlySigned)),
    (err: any) => {
      const code = err?.context?.code ?? err?.cause?.context?.code;
      const text = [
        String(err?.message ?? ''),
        String(err?.cause?.message ?? ''),
        Array.isArray(err?.context?.logs) ? err.context.logs.join('\n') : '',
      ].join('\n');
      return code === 6026 || /OffRampSlaNotExpired|6026|0x178a/i.test(text);
    },
  );

  // Advance Surfnet clock +86_405 seconds
  const curTs = await readClockUnixTimestamp(rpc);
  client.surfnet.timeTravelToTimestamp((curTs + 86_405) * 1000);
  const afterTs = await readClockUnixTimestamp(rpc);
  assert.ok(afterTs >= curTs + 86_400, `Expected Clock >= ${curTs + 86_400}, got ${afterTs}`);

  const { value: bh4 } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const lateMsg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayerSigner(freelancer, m),
    m => setTransactionMessageLifetimeUsingBlockhash(bh4, m),
    m => appendTransactionMessageInstructions([refundIxEarly], m),
  );
  const lateSigned = await signTransactionMessageWithSigners(lateMsg);
  await sendSignedTx(rpc, getBase64EncodedWireTransaction(lateSigned));
  assert.equal(await solanaChain.getVaultBalance(await solanaChain.deriveUsdcAta(freelancer.address)), 12_000_000n);

  // 5. Partial underpayment on expired Invoice 3 recovered via refund_stray_vault_funds
  const ts3 = await readClockUnixTimestamp(rpc);
  const inv3IdHex = randomUUID().replace(/-/g, '');
  const ens3 = await solanaChain.createInvoice({
    owner: freelancer.address,
    ruleVersion: 1,
    rulePda: prep.rulePda,
    invoiceIdHex: inv3IdHex,
    amountBase: 10_000_000n,
    expiresAt: new Date((ts3 + 120) * 1000),
    memo: 'Underpaid',
  });
  // Direct partial transfer of 3 USDC
  const { value: bh5 } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const partialMsg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayerSigner(admin, m),
    m => setTransactionMessageLifetimeUsingBlockhash(bh5, m),
    m =>
      appendTransactionMessageInstructions(
        [
          getTransferCheckedInstruction({
            source: payerAta,
            mint: USDC_MINT,
            destination: address(ens3.vaultAta),
            authority: payer,
            amount: 3_000_000n,
            decimals: 6,
          }),
        ],
        m,
      ),
  );
  const partialSigned = await signTransactionMessageWithSigners(partialMsg);
  await sendSignedTx(rpc, getBase64EncodedWireTransaction(partialSigned));

  // Advance clock past invoice expiry
  client.surfnet.timeTravelToTimestamp((ts3 + 300) * 1000);
  const strayIx = await getRefundStrayVaultFundsInstructionAsync({
    payer: admin,
    globalConfig,
    invoice: address(ens3.invoicePda),
    usdcMint: USDC_MINT,
    invoiceVault: address(ens3.vaultAta),
    refundAuthority: freelancer.address,
    refundAta: address(await solanaChain.deriveUsdcAta(freelancer.address)),
  });
  const { value: bh6 } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const strayMsg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayerSigner(admin, m),
    m => setTransactionMessageLifetimeUsingBlockhash(bh6, m),
    m => appendTransactionMessageInstructions([strayIx], m),
  );
  const straySigned = await signTransactionMessageWithSigners(strayMsg);
  await sendSignedTx(rpc, getBase64EncodedWireTransaction(straySigned));
  assert.equal(await solanaChain.getVaultBalance(await solanaChain.deriveUsdcAta(freelancer.address)), 15_000_000n);

  await solanaChain.closeInvoice({ rulePda: prep.rulePda, invoicePda: ens3.invoicePda });
  assert.equal(bs58.decode(prep.rulePda).length, 32);
});
