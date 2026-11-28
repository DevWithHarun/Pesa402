import { createKeychainSigner, type SolanaMessageSigner, type SolanaTransactionSigner } from '@solana/keychain';
import { generateKeyPairSigner } from '@solana/kit';
import { config } from '../config.js';

export type RoleSigner = SolanaMessageSigner<string> & SolanaTransactionSigner<string>;

export type SignerRole = 'invoice_creator' | 'cranker' | 'offramp_operator';

const roleCache = new Map<SignerRole, Promise<RoleSigner>>();

async function buildRoleSigner(role: SignerRole): Promise<RoleSigner> {
  if (config.KEYCHAIN_BACKEND === 'privy') {
    const appId = config.PRIVY_APP_ID;
    const appSecret = config.PRIVY_APP_SECRET;
    const walletId =
      role === 'invoice_creator'
        ? config.KEYCHAIN_INVOICE_CREATOR_WALLET_ID
        : role === 'cranker'
          ? config.KEYCHAIN_CRANKER_WALLET_ID
          : config.KEYCHAIN_OFFRAMP_OPERATOR_WALLET_ID;
    if (!appId || !appSecret || !walletId) {
      throw new Error(`Missing Privy Keychain config for role ${role}`);
    }
    return createKeychainSigner({
      backend: 'privy',
      appId,
      appSecret,
      walletId,
    }) as Promise<RoleSigner>;
  }

  const secret =
    role === 'invoice_creator'
      ? config.KEYCHAIN_INVOICE_CREATOR_KEY
      : role === 'cranker'
        ? config.KEYCHAIN_CRANKER_KEY
        : config.KEYCHAIN_OFFRAMP_OPERATOR_KEY;

  if (secret) {
    return createKeychainSigner({
      backend: 'memory',
      privateKeyString: secret,
    }) as Promise<RoleSigner>;
  }

  if (config.CHAIN_MODE === 'devnet') {
    throw new Error(
      `Missing persistent KEYCHAIN_${role === 'invoice_creator' ? 'INVOICE_CREATOR' : role === 'cranker' ? 'CRANKER' : 'OFFRAMP_OPERATOR'}_KEY or matching Privy wallet ID for ${role} in devnet mode`,
    );
  }

  // Ephemeral dev fallback when no key env var is provided (never used for real funds)
  const kp = await generateKeyPairSigner();
  return createKeychainSigner({
    backend: 'memory',
    keyPair: kp.keyPair,
  }) as Promise<RoleSigner>;
}

export function getRoleSigner(role: SignerRole): Promise<RoleSigner> {
  let cached = roleCache.get(role);
  if (!cached) {
    cached = buildRoleSigner(role);
    roleCache.set(role, cached);
  }
  return cached;
}

export function setRoleSignerForTests(role: SignerRole, signer: RoleSigner | null) {
  if (signer) roleCache.set(role, Promise.resolve(signer));
  else roleCache.delete(role);
}
