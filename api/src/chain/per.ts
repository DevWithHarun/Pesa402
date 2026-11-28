import {
  AccountRole,
  type Address,
  type Instruction,
  getAddressEncoder,
  getProgramDerivedAddress,
} from '@solana/kit';
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
} from '@solana-program/token';
import { SYSTEM_PROGRAM_ADDRESS } from '@solana-program/system';
import bs58 from 'bs58';
import { config } from '../config.js';
import type { RoleSigner } from './signers.js';

export const ESPL_TOKEN_PROGRAM_ADDRESS =
  'SPLxh1LVZzEkX99H6rqYizhytLWPZVV296zyYDPagv2' as Address<'SPLxh1LVZzEkX99H6rqYizhytLWPZVV296zyYDPagv2'>;
export const MAGIC_PROGRAM_ADDRESS =
  'Magic11111111111111111111111111111111111111' as Address<'Magic11111111111111111111111111111111111111'>;
export const MAGIC_CONTEXT_ADDRESS =
  'MagicContext1111111111111111111111111111111' as Address<'MagicContext1111111111111111111111111111111'>;
export const DELEGATION_PROGRAM_ADDRESS =
  'DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh' as Address<'DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh'>;
export const PERMISSION_PROGRAM_ADDRESS =
  'ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1' as Address<'ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1'>;

const addressEncoder = getAddressEncoder();

export async function deriveMagicFeeVault(validator: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: DELEGATION_PROGRAM_ADDRESS,
    seeds: [new TextEncoder().encode('magic-fee-vault'), addressEncoder.encode(validator)],
  });
  return pda;
}

export async function deriveEphemeralAta(owner: Address, mint: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: ESPL_TOKEN_PROGRAM_ADDRESS,
    seeds: [addressEncoder.encode(owner), addressEncoder.encode(mint)],
  });
  return pda;
}

export async function deriveEsplGlobalVault(mint: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: ESPL_TOKEN_PROGRAM_ADDRESS,
    seeds: [addressEncoder.encode(mint)],
  });
  return pda;
}

export async function deriveDlpBuffer(pda: Address, ownerProgram: Address): Promise<Address> {
  const [buf] = await getProgramDerivedAddress({
    programAddress: ownerProgram,
    seeds: [new TextEncoder().encode('buffer'), addressEncoder.encode(pda)],
  });
  return buf;
}

export async function deriveDlpRecord(pda: Address): Promise<Address> {
  const [rec] = await getProgramDerivedAddress({
    programAddress: DELEGATION_PROGRAM_ADDRESS,
    seeds: [new TextEncoder().encode('delegation'), addressEncoder.encode(pda)],
  });
  return rec;
}

export async function deriveDlpMetadata(pda: Address): Promise<Address> {
  const [meta] = await getProgramDerivedAddress({
    programAddress: DELEGATION_PROGRAM_ADDRESS,
    seeds: [new TextEncoder().encode('delegation-metadata'), addressEncoder.encode(pda)],
  });
  return meta;
}

export async function derivePermissionPda(target: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: PERMISSION_PROGRAM_ADDRESS,
    seeds: [new TextEncoder().encode('permission:'), addressEncoder.encode(target)],
  });
  return pda;
}

/**
 * Builds eSPL instruction 36 (`EnsureMagicAtaDestination`) so a destination ATA on PER
 * exists as a Magic ATA inside the same private-split transaction.
 */
export async function buildEnsureMagicAtaIx(
  payer: Address,
  owner: Address,
  mint: Address,
): Promise<Instruction> {
  const eata = await deriveEphemeralAta(owner, mint);
  const [magicAta] = await findAssociatedTokenPda({
    owner,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    mint,
  });

  return {
    programAddress: ESPL_TOKEN_PROGRAM_ADDRESS,
    accounts: [
      { address: payer, role: AccountRole.WRITABLE_SIGNER },
      { address: MAGIC_CONTEXT_ADDRESS, role: AccountRole.WRITABLE },
      { address: MAGIC_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: magicAta, role: AccountRole.WRITABLE },
      { address: eata, role: AccountRole.READONLY },
      { address: owner, role: AccountRole.READONLY },
      { address: mint, role: AccountRole.READONLY },
      { address: TOKEN_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: ASSOCIATED_TOKEN_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ],
    data: new Uint8Array([36]),
  };
}

export async function jsonRpcCall<T = unknown>(
  url: string,
  method: string,
  params: unknown[] = [],
  headers: Record<string, string> = {},
): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) {
    throw new Error(`RPC ${method} failed with HTTP ${res.status}`);
  }
  const body = (await res.json()) as { result?: T; error?: { message?: string; code?: number } };
  if (body.error) {
    throw new Error(`RPC ${method} error ${body.error.code ?? ''}: ${body.error.message ?? 'unknown'}`);
  }
  return body.result as T;
}

export interface DelegationCheckResult {
  allDelegated: boolean;
  fqdn: string | null;
}

export async function checkDelegationRouting(
  routerUrl: string,
  accounts: string[],
): Promise<DelegationCheckResult> {
  const fqdns = new Set<string>();
  for (const acc of accounts) {
    const status = await jsonRpcCall<{ isDelegated?: boolean; fqdn?: string }>(
      routerUrl,
      'getDelegationStatus',
      [acc],
    );
    if (!status?.isDelegated) {
      return { allDelegated: false, fqdn: null };
    }
    if (status.fqdn) fqdns.add(status.fqdn);
  }
  const fqdn = fqdns.size === 1 ? [...fqdns][0]! : config.MAGICBLOCK_TEE_URL;
  return { allDelegated: true, fqdn };
}

export async function getTeeValidatorIdentity(endpointUrl: string): Promise<string> {
  try {
    const res = await jsonRpcCall<{ identity?: string }>(endpointUrl, 'getIdentity', []);
    return res?.identity ?? config.MAGICBLOCK_TEE_VALIDATOR;
  } catch {
    return config.MAGICBLOCK_TEE_VALIDATOR;
  }
}

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

export async function getTeeAuthToken(
  teeBaseUrl: string,
  signer: RoleSigner,
): Promise<string> {
  const normalizedBase = teeBaseUrl.replace(/\/$/, '');
  const cacheKey = `${normalizedBase}:${signer.address}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.token;
  }

  const challengeRes = await fetch(
    `${normalizedBase}/auth/challenge?pubkey=${encodeURIComponent(signer.address)}`,
  );
  if (!challengeRes.ok) {
    throw new Error(`TEE challenge failed (${challengeRes.status})`);
  }
  const { challenge } = (await challengeRes.json()) as { challenge: string };
  const challengeBytes = new TextEncoder().encode(challenge);
  const [signed] = await signer.signMessages([
    { content: challengeBytes, signatures: {} },
  ]);
  const sigBytes = signed[signer.address];
  if (!sigBytes) {
    throw new Error('TEE challenge signature missing from RoleSigner');
  }

  const loginRes = await fetch(`${normalizedBase}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pubkey: signer.address,
      challenge,
      signature: bs58.encode(sigBytes),
    }),
  });
  if (!loginRes.ok) {
    throw new Error(`TEE login failed (${loginRes.status})`);
  }
  const { token, expiresAt } = (await loginRes.json()) as {
    token: string;
    expiresAt?: number;
  };
  tokenCache.set(cacheKey, {
    token,
    expiresAt: expiresAt ?? Date.now() + 4 * 60_000,
  });
  return token;
}

export function clearTeeTokenCache() {
  tokenCache.clear();
}
