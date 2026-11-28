import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().default(3001),
  CORS_ORIGINS: z.string().default('*'),
  RUN_WORKER: z.enum(['true', 'false']).default('false'),
  PUBLIC_URL: z.string().url().default('http://localhost:3001'),

  SUPABASE_URL: z.string().url().default('http://127.0.0.1:54321'),
  SUPABASE_SERVICE_KEY: z.string().min(20).default('local-dev-supabase-service-key-placeholder-0001'),
  JWT_SECRET: z.string().min(32).default('dev-jwt-secret-change-me-in-production-32bytes'),
  ENCRYPTION_KEY: z.string().length(64).default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),

  CHAIN_MODE: z.enum(['mock', 'devnet']).default('mock'),
  SOLANA_RPC_URL: z.string().url().default('https://rpc.magicblock.app/devnet'),
  SOLANA_CLUSTER_CAIP2: z.string().default('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'),
  PESA402_PROGRAM_ID: z.string().default('44ZBxX51WD2hqdXnWBHna7QGJLQYEpUyvrb9mVdrAo1a'),
  USDC_MINT: z.string().default('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'),

  MAGICBLOCK_ROUTER_URL: z.string().url().default('https://devnet-router.magicblock.app/'),
  MAGICBLOCK_TEE_URL: z.string().url().default('https://devnet-tee.magicblock.app'),
  MAGICBLOCK_TEE_VALIDATOR: z.string().default('MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo'),

  KORA_RPC_URL: z.string().url().default('http://127.0.0.1:8080'),
  KORA_API_KEY: z.string().default('dev_kora_api_key'),
  KORA_FEE_PAYER: z.string().optional(),

  KEYCHAIN_BACKEND: z.enum(['memory', 'privy']).default('memory'),
  KEYCHAIN_INVOICE_CREATOR_KEY: z.string().optional(),
  KEYCHAIN_CRANKER_KEY: z.string().optional(),
  KEYCHAIN_OFFRAMP_OPERATOR_KEY: z.string().optional(),
  KEYCHAIN_INVOICE_CREATOR_WALLET_ID: z.string().optional(),
  KEYCHAIN_CRANKER_WALLET_ID: z.string().optional(),
  KEYCHAIN_OFFRAMP_OPERATOR_WALLET_ID: z.string().optional(),

  PRIVY_APP_ID: z.string().optional(),
  PRIVY_APP_SECRET: z.string().optional(),
  PRIVY_VERIFICATION_KEY: z.string().optional(),
  SIWS_DOMAIN: z.string().default('localhost:3001'),
  SIWS_URI: z.string().default('http://localhost:3001'),

  PLATFORM_FEE_BPS: z.coerce.number().int().min(0).max(250).default(0),
  OFFRAMP_SLA_SECONDS: z.coerce.number().int().min(60).default(86_400),
  PAYOUT_PROVIDER: z.enum(['simulated', 'flutterwave', 'paystack', 'eversend']).default('simulated'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const config = parsed.data;
