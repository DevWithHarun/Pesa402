import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().default(3001),
  CORS_ORIGINS: z.string().default('*'),
  RUN_WORKER: z.enum(['true','false']).default('false'),
  PUBLIC_URL: z.string().url().default('http://localhost:3001'),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_KEY: z.string().min(20),
  JWT_SECRET: z.string().min(32),
  ENCRYPTION_KEY: z.string().length(64),
  SOLANA_RPC_URL: z.string().url().default('https://api.devnet.solana.com'),
  PAYOUT_PROVIDER: z.enum(['simulated', 'flutterwave', 'paystack', 'eversend']).default('simulated'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const config = parsed.data;



