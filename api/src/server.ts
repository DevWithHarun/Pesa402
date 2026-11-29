import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { ZodError } from 'zod';
import type { Request, Response, NextFunction } from 'express';
import { config } from './config.js';
import { db } from './db.js';
import { authRouter } from './auth.js';
import { meRouter } from './routes/me.js';
import { rulesRouter } from './routes/rules.js';
import { agentRouter } from './routes/agent.js';
import { payRouter } from './routes/pay.js';
import { invoicesRouter } from './routes/invoices.js';
import { receiptRouter } from './routes/receipts.js';
import { requireAuth } from './middleware/requireAuth.js';
import { startWorker } from './workerLoop.js';
import { runWorkerTick } from './workerTick.js';

export const app = express();
app.set('trust proxy', 1);
app.use(helmet());
app.use(
  cors({
    origin:
      config.CORS_ORIGINS === '*'
        ? true
        : config.CORS_ORIGINS.split(',').map(s => s.trim()),
    exposedHeaders: ['PAYMENT-REQUIRED', 'PAYMENT-RESPONSE', 'X-PAYMENT-RESPONSE'],
  }),
);
app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));
app.use('/auth', rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false }));
app.use(express.json({ limit: '100kb' }));

// Worker trigger for serverless hosting (Vercel cron or a scheduler). Requires CRON_SECRET;
// Vercel cron sends it as "Authorization: Bearer <CRON_SECRET>". Disabled when unset.
app.get('/internal/worker-tick', async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.header('authorization') !== `Bearer ${secret}`) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  }
  await runWorkerTick();
  res.json({ ok: true });
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'pesa402-api', provider: config.PAYOUT_PROVIDER });
});

app.get('/health/db', async (_req, res) => {
  const { error } = await db.from('recipients').select('id').limit(1);
  if (error) return res.status(500).json({ ok: false });
  res.json({ ok: true });
});

app.use(authRouter);
app.use(meRouter);
app.use(rulesRouter);
app.use(agentRouter);
app.use(payRouter);
app.use(receiptRouter);
app.use(invoicesRouter);

app.get('/me', requireAuth, async (_req, res, next) => {
  try {
    const { data, error } = await db
      .from('recipients')
      .select('id, wallet_pubkey, handle, privy_did')
      .eq('id', res.locals.recipientId)
      .single();
    if (error) throw error;
    res.json({
      id: data.id,
      wallet: data.wallet_pubkey,
      handle: data.handle,
      privyDid: data.privy_did ?? null,
    });
  } catch (e) {
    next(e);
  }
});

app.use((_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ZodError) {
    const message = err.issues.map(i => i.path.join('.') + ': ' + i.message).join('; ');
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message } });
  }
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
});

// On Vercel the app is served by api/index.ts as a serverless function: no listener and no
// in-process interval worker (see the cron route for the worker trigger).
if (process.env.PESA402_TEST !== '1' && !process.env.VERCEL) {
  const server = app.listen(config.PORT, () => console.log('API running on port ' + config.PORT));
  const stopWorker = config.RUN_WORKER === 'true' ? startWorker() : null;

  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      stopWorker?.();
      server.close(() => process.exit(0));
    });
  }
}
