import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bs58 from 'bs58';
import dotenv from 'dotenv';
import nacl from 'tweetnacl';
import { address } from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from '@solana-program/token';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apiDir = path.resolve(__dirname, '..');
const envPath = path.join(apiDir, '.env');
const envExamplePath = path.join(apiDir, '.env.example');

function expandHome(filePath: string): string {
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/')) return path.join(os.homedir(), filePath.slice(2));
  return filePath;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function isPlaceholder(value: string | undefined, markers: string[]): boolean {
  const v = nonEmpty(value);
  if (!v) return true;
  return markers.some(marker => v.includes(marker));
}

function ensureKeypair(existingSecret: string | undefined): { secret: string; pubkey: string } {
  const cleaned = nonEmpty(existingSecret);
  if (cleaned) {
    try {
      const decoded = bs58.decode(cleaned);
      if (decoded.length === 64) {
        const kp = nacl.sign.keyPair.fromSecretKey(decoded);
        return { secret: cleaned, pubkey: bs58.encode(kp.publicKey) };
      }
    } catch {
      // Fall through and regenerate an invalid key
    }
  }
  const kp = nacl.sign.keyPair();
  return {
    secret: bs58.encode(kp.secretKey),
    pubkey: bs58.encode(kp.publicKey),
  };
}

function loadSolanaKeypair(keypairPath: string): { secret: string; pubkey: string } {
  const resolved = path.resolve(expandHome(keypairPath));
  if (!fs.existsSync(resolved)) {
    throw new Error(
      `Solana keypair file not found at ${resolved}. Run: solana-keygen new --no-bip39-passphrase -o ${resolved}`,
    );
  }
  const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8')) as unknown;
  if (!Array.isArray(parsed) || parsed.length !== 64) {
    throw new Error(`Invalid Solana keypair JSON in ${resolved}: expected 64-byte array`);
  }
  const secretBytes = Uint8Array.from(parsed);
  return {
    secret: bs58.encode(secretBytes),
    pubkey: bs58.encode(secretBytes.slice(32, 64)),
  };
}

function parseEnvContent(raw: string): Map<string, string> {
  const parsed = dotenv.parse(raw);
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(parsed)) {
    map.set(k, v);
  }
  return map;
}

function applyEnvUpdates(template: string, updates: Record<string, string>): string {
  const lines = template.split(/\r?\n/);
  const remaining = new Map(Object.entries(updates));
  const out = lines.map(line => {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!match) return line;
    const key = match[1]!;
    if (!remaining.has(key)) return line;
    const val = remaining.get(key)!;
    remaining.delete(key);
    return `${key}=${val}`;
  });
  for (const [key, val] of remaining.entries()) {
    out.push(`${key}=${val}`);
  }
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

const sourcePath = fs.existsSync(envPath) ? envPath : envExamplePath;
if (!fs.existsSync(sourcePath)) {
  throw new Error(`Neither ${envPath} nor ${envExamplePath} exists`);
}
const rawTemplate = fs.readFileSync(sourcePath, 'utf8');
const envMap = parseEnvContent(rawTemplate);

const solanaKeypairPath =
  nonEmpty(process.env.SOLANA_KEYPAIR_PATH) ??
  nonEmpty(envMap.get('SOLANA_KEYPAIR_PATH')) ??
  '~/.config/solana/id.json';

const admin = loadSolanaKeypair(solanaKeypairPath);
const creator = ensureKeypair(envMap.get('KEYCHAIN_INVOICE_CREATOR_KEY'));
const cranker = ensureKeypair(envMap.get('KEYCHAIN_CRANKER_KEY'));
const operator = ensureKeypair(envMap.get('KEYCHAIN_OFFRAMP_OPERATOR_KEY'));
const kora = ensureKeypair(envMap.get('KORA_PRIVATE_KEY'));

const programId =
  nonEmpty(envMap.get('PESA402_PROGRAM_ID')) ?? '44ZBxX51WD2hqdXnWBHna7QGJLQYEpUyvrb9mVdrAo1a';
const usdcMint =
  nonEmpty(envMap.get('USDC_MINT')) ?? '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const treasuryOwner =
  nonEmpty(envMap.get('BOOTSTRAP_PROTOCOL_TREASURY_OWNER')) ?? admin.pubkey;

const [treasuryAta] = await findAssociatedTokenPda({
  owner: address(treasuryOwner),
  tokenProgram: TOKEN_PROGRAM_ADDRESS,
  mint: address(usdcMint),
});

const updates: Record<string, string> = {
  CHAIN_MODE: 'devnet',
  SOLANA_KEYPAIR_PATH: solanaKeypairPath,
  SOLANA_BOOTSTRAP_ADMIN_KEY: admin.secret,
  KEYCHAIN_BACKEND: 'memory',
  KEYCHAIN_INVOICE_CREATOR_KEY: creator.secret,
  KEYCHAIN_CRANKER_KEY: cranker.secret,
  KEYCHAIN_OFFRAMP_OPERATOR_KEY: operator.secret,
  BOOTSTRAP_INVOICE_CREATOR_PUBKEY: creator.pubkey,
  BOOTSTRAP_CRANK_AUTHORITY_PUBKEY: cranker.pubkey,
  BOOTSTRAP_OFFRAMP_OPERATOR_PUBKEY: operator.pubkey,
  BOOTSTRAP_RENT_SPONSOR_PUBKEY: creator.pubkey,
  BOOTSTRAP_PROTOCOL_TREASURY_OWNER: treasuryOwner,
  BOOTSTRAP_PROTOCOL_TREASURY_ATA: treasuryAta,
  KORA_PRIVATE_KEY: kora.secret,
  KORA_FEE_PAYER: kora.pubkey,
};

if (isPlaceholder(envMap.get('JWT_SECRET'), ['replace-with', 'change-me'])) {
  updates.JWT_SECRET = randomBytes(32).toString('hex');
}
if (isPlaceholder(envMap.get('ENCRYPTION_KEY'), ['64_hex_characters'])) {
  updates.ENCRYPTION_KEY = randomBytes(32).toString('hex');
}
if (isPlaceholder(envMap.get('KORA_API_KEY'), ['replace-with', 'dev_kora_api_key'])) {
  updates.KORA_API_KEY = randomBytes(16).toString('hex');
}

const nextEnv = applyEnvUpdates(rawTemplate, updates);
fs.writeFileSync(envPath, nextEnv, { mode: 0o600 });
fs.chmodSync(envPath, 0o600);

console.log(
  JSON.stringify(
    {
      envFile: envPath,
      programId,
      usdcMint,
      adminPubkey: admin.pubkey,
      invoiceCreatorPubkey: creator.pubkey,
      crankAuthorityPubkey: cranker.pubkey,
      offrampOperatorPubkey: operator.pubkey,
      rentSponsorPubkey: creator.pubkey,
      koraFeePayerPubkey: kora.pubkey,
      protocolTreasuryOwner: treasuryOwner,
      protocolTreasuryAta: treasuryAta,
    },
    null,
    2,
  ),
);
