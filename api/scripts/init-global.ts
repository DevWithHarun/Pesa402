import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bs58 from 'bs58';
import { createKeychainSigner, type SolanaTransactionSigner } from '@solana/keychain';
import {
  address,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
} from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';
import {
  TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstructionAsync,
} from '@solana-program/token';
import {
  fetchGlobalConfig,
  fetchMaybeGlobalConfig,
  findGlobalConfigPda,
  getAdminInitGlobalInstructionAsync,
} from '../src/generated/pesa402/index.js';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`Usage: npm run init-global

Uses api/.env (or ~/.config/solana/id.json fallback) to initialize GlobalConfig on-chain,
create BOOTSTRAP_PROTOCOL_TREASURY_ATA if missing, and top up backend role signers with SOL.

Required (explicit pubkey OR corresponding secret key / keypair file):
  SOLANA_BOOTSTRAP_ADMIN_KEY (or SOLANA_KEYPAIR_PATH / ~/.config/solana/id.json)
  BOOTSTRAP_INVOICE_CREATOR_PUBKEY (or KEYCHAIN_INVOICE_CREATOR_KEY)
  BOOTSTRAP_CRANK_AUTHORITY_PUBKEY (or KEYCHAIN_CRANKER_KEY)
  BOOTSTRAP_OFFRAMP_OPERATOR_PUBKEY (or KEYCHAIN_OFFRAMP_OPERATOR_KEY)

Optional:
  BOOTSTRAP_RENT_SPONSOR_PUBKEY (defaults to invoiceCreator)
  BOOTSTRAP_PROTOCOL_TREASURY_OWNER (defaults to admin signer)
  BOOTSTRAP_PROTOCOL_TREASURY_ATA (defaults to canonical USDC ATA of treasury owner)
  SOLANA_RPC_URL (defaults to https://rpc.magicblock.app/devnet)
  PESA402_PROGRAM_ID
  USDC_MINT
  BOOTSTRAP_TEE_VALIDATOR
  PLATFORM_FEE_BPS (0..250, default 0)
  OFFRAMP_SLA_SECONDS (>= 60, default 86400)
  FUND_ROLE_SIGNERS_LAMPORTS (default 50000000 = 0.05 SOL; set 0 to skip)`);
  process.exit(0);
}

function expandHome(filePath: string): string {
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/')) return path.join(os.homedir(), filePath.slice(2));
  return filePath;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseSecretString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== 64) {
      throw new Error('JSON secret key must be a 64-byte array');
    }
    return bs58.encode(Uint8Array.from(parsed));
  }
  return trimmed;
}

function resolveAdminSecret(): string {
  const envSecret = nonEmpty(process.env.SOLANA_BOOTSTRAP_ADMIN_KEY);
  if (envSecret) return parseSecretString(envSecret);

  const keypairPath = path.resolve(
    expandHome(nonEmpty(process.env.SOLANA_KEYPAIR_PATH) ?? '~/.config/solana/id.json'),
  );
  if (!fs.existsSync(keypairPath)) {
    throw new Error(
      `Missing SOLANA_BOOTSTRAP_ADMIN_KEY and keypair file not found at ${keypairPath}`,
    );
  }
  return parseSecretString(fs.readFileSync(keypairPath, 'utf8'));
}

function resolveRolePubkey(pubkeyEnvName: string, secretEnvName: string): Address {
  const explicit = nonEmpty(process.env[pubkeyEnvName]);
  if (explicit) return address(explicit);
  const secret = nonEmpty(process.env[secretEnvName]);
  if (secret) {
    const decoded = bs58.decode(parseSecretString(secret));
    if (decoded.length !== 64) {
      throw new Error(`${secretEnvName} must decode to 64 bytes`);
    }
    return address(bs58.encode(decoded.slice(32, 64)));
  }
  throw new Error(`Missing ${pubkeyEnvName} (or ${secretEnvName})`);
}

function jsonStringify(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, v) => {
      if (typeof v === 'bigint') return v.toString();
      if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
      return v;
    },
    2,
  );
}

const platformFeeBps = Number(process.env.PLATFORM_FEE_BPS ?? '0');
const offrampSlaSeconds = Number(process.env.OFFRAMP_SLA_SECONDS ?? '86400');
const fundRoleLamports = BigInt(process.env.FUND_ROLE_SIGNERS_LAMPORTS ?? '50000000');

if (!Number.isInteger(platformFeeBps) || platformFeeBps < 0 || platformFeeBps > 250) {
  throw new Error('PLATFORM_FEE_BPS must be an integer from 0 through 250');
}
if (!Number.isInteger(offrampSlaSeconds) || offrampSlaSeconds < 60) {
  throw new Error('OFFRAMP_SLA_SECONDS must be an integer >= 60');
}
if (fundRoleLamports < 0n) {
  throw new Error('FUND_ROLE_SIGNERS_LAMPORTS must be >= 0');
}

const rpcUrl = nonEmpty(process.env.SOLANA_RPC_URL) ?? 'https://rpc.magicblock.app/devnet';
const programId = address(
  nonEmpty(process.env.PESA402_PROGRAM_ID) ?? '44ZBxX51WD2hqdXnWBHna7QGJLQYEpUyvrb9mVdrAo1a',
);
const usdcMint = address(
  nonEmpty(process.env.USDC_MINT) ?? '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
);
const teeValidator = address(
  nonEmpty(process.env.BOOTSTRAP_TEE_VALIDATOR) ?? 'MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo',
);

const admin = (await createKeychainSigner({
  backend: 'memory',
  privateKeyString: resolveAdminSecret(),
})) as SolanaTransactionSigner<string>;

const rpc = createSolanaRpc(rpcUrl);
const programInfo = await rpc.getAccountInfo(programId, { encoding: 'base64' }).send();
if (!programInfo.value || !programInfo.value.executable) {
  throw new Error(
    `Program ${programId} is not deployed or not executable on ${rpcUrl}. Run anchor deploy first.`,
  );
}

const [globalConfig] = await findGlobalConfigPda({ programAddress: programId });
const existing = await fetchMaybeGlobalConfig(rpc, globalConfig);
if (existing.exists) {
  console.log(
    jsonStringify({
      alreadyInitialized: true,
      programId,
      globalConfig,
      config: existing.data,
    }),
  );
  process.exit(0);
}

const invoiceCreator = resolveRolePubkey('BOOTSTRAP_INVOICE_CREATOR_PUBKEY', 'KEYCHAIN_INVOICE_CREATOR_KEY');
const crankAuthority = resolveRolePubkey('BOOTSTRAP_CRANK_AUTHORITY_PUBKEY', 'KEYCHAIN_CRANKER_KEY');
const offrampOperator = resolveRolePubkey(
  'BOOTSTRAP_OFFRAMP_OPERATOR_PUBKEY',
  'KEYCHAIN_OFFRAMP_OPERATOR_KEY',
);
const rentSponsor = nonEmpty(process.env.BOOTSTRAP_RENT_SPONSOR_PUBKEY)
  ? address(process.env.BOOTSTRAP_RENT_SPONSOR_PUBKEY!)
  : invoiceCreator;

const treasuryOwner = address(
  nonEmpty(process.env.BOOTSTRAP_PROTOCOL_TREASURY_OWNER) ?? admin.address,
);
const [derivedTreasuryAta] = await findAssociatedTokenPda({
  owner: treasuryOwner,
  tokenProgram: TOKEN_PROGRAM_ADDRESS,
  mint: usdcMint,
});
const treasuryAta = nonEmpty(process.env.BOOTSTRAP_PROTOCOL_TREASURY_ATA)
  ? address(process.env.BOOTSTRAP_PROTOCOL_TREASURY_ATA!)
  : derivedTreasuryAta;

const [offrampConfigVault] = await findAssociatedTokenPda({
  owner: globalConfig,
  tokenProgram: TOKEN_PROGRAM_ADDRESS,
  mint: usdcMint,
});

const instructions: Instruction[] = [];
let createdTreasuryAta = false;

const treasuryAccount = await rpc.getAccountInfo(treasuryAta, { encoding: 'base64' }).send();
if (!treasuryAccount.value) {
  if (treasuryAta !== derivedTreasuryAta) {
    throw new Error(
      `BOOTSTRAP_PROTOCOL_TREASURY_ATA (${treasuryAta}) does not match derived ATA (${derivedTreasuryAta}) for owner ${treasuryOwner} and does not exist on-chain`,
    );
  }
  instructions.push(
    await getCreateAssociatedTokenIdempotentInstructionAsync({
      payer: admin,
      ata: treasuryAta,
      owner: treasuryOwner,
      mint: usdcMint,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    }),
  );
  createdTreasuryAta = true;
}

instructions.push(
  await getAdminInitGlobalInstructionAsync(
    {
      admin,
      globalConfig,
      usdcMint,
      offrampConfigVault,
      invoiceCreator,
      crankAuthority,
      offrampOperator,
      rentSponsor,
      protocolTreasuryAta: treasuryAta,
      teeValidator,
      platformFeeBps,
      offrampSlaSeconds: BigInt(offrampSlaSeconds),
    },
    { programAddress: programId },
  ),
);

const fundedRoles: Array<{ address: Address; lamports: bigint }> = [];
if (fundRoleLamports > 0n) {
  const roleCandidates = [
    invoiceCreator,
    crankAuthority,
    offrampOperator,
    rentSponsor,
    ...(nonEmpty(process.env.KORA_FEE_PAYER) ? [address(process.env.KORA_FEE_PAYER!)] : []),
  ];
  const uniqueRoles = [...new Set(roleCandidates)].filter(addr => addr !== admin.address);
  const { value: adminLamports } = await rpc.getBalance(admin.address).send();
  let remainingSpare = adminLamports - 200_000_000n; // keep 0.2 SOL buffer on admin

  for (const roleAddr of uniqueRoles) {
    if (remainingSpare < fundRoleLamports) break;
    const { value: roleBalance } = await rpc.getBalance(roleAddr).send();
    if (roleBalance < 20_000_000n) {
      instructions.push(
        getTransferSolInstruction({
          source: admin,
          destination: roleAddr,
          amount: fundRoleLamports,
        }),
      );
      fundedRoles.push({ address: roleAddr, lamports: fundRoleLamports });
      remainingSpare -= fundRoleLamports;
    }
  }
}

const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
const transaction = pipe(
  createTransactionMessage({ version: 0 }),
  message => setTransactionMessageFeePayerSigner(admin, message),
  message => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, message),
  message => appendTransactionMessageInstructions(instructions, message),
);
const signed = await signTransactionMessageWithSigners(transaction);
const wire = getBase64EncodedWireTransaction(signed);
const signature = await rpc
  .sendTransaction(wire, {
    encoding: 'base64',
    preflightCommitment: 'confirmed',
  })
  .send();

let confirmed = false;
for (let i = 0; i < 60; i++) {
  const st = await rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }).send();
  const status = st.value[0];
  if (status?.err) {
    throw new Error(`Transaction ${signature} failed: ${jsonStringify(status.err)}`);
  }
  if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') {
    confirmed = true;
    break;
  }
  await new Promise(resolve => setTimeout(resolve, 500));
}
if (!confirmed) {
  throw new Error(`Timed out waiting for transaction confirmation: ${signature}`);
}

const onchainConfig = await fetchGlobalConfig(rpc, globalConfig);

console.log(
  jsonStringify({
    alreadyInitialized: false,
    signature,
    programId,
    globalConfig,
    offrampConfigVault,
    usdcMint,
    treasuryAta,
    createdTreasuryAta,
    fundedRoles,
    config: onchainConfig.data,
  }),
);
