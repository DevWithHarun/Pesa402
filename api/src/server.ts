import express from 'express';
import cors from 'cors';
import { ZodError } from 'zod';
import type { Request, Response, NextFunction } from 'express';
import { config } from './config.js';
import { db } from './db.js';
import { authRouter } from './auth.js';
import { meRouter } from './routes/me.js';
import { rulesRouter } from './routes/rules.js';
import { payRouter } from './routes/pay.js';
import { invoicesRouter, receiptRouter } from './routes/invoices.js';
import { requireAuth } from './middleware/requireAuth.js';

const app = express();
app.use(cors());
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'pesa402-api', provider: config.PAYOUT_PROVIDER });
});

app.get('/health/db', async (_req, res) => {
  const { error } = await db.from('recipients').select('id').limit(1);
  if (error) return res.status(500).json({ ok: false, error: error.message });
  res.json({ ok: true });
});

app.use(authRouter);
app.use(meRouter);
app.use(rulesRouter);
app.use(payRouter);
app.use(receiptRouter);
app.use(invoicesRouter);

app.get('/me', requireAuth, async (_req, res, next) => {
  try {
    const { data, error } = await db.from('recipients')
      .select('id, wallet_pubkey, handle').eq('id', res.locals.recipientId).single();
    if (error) throw error;
    res.json({ id: data.id, wallet: data.wallet_pubkey, handle: data.handle });
  } catch (e) { next(e); }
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

app.listen(config.PORT, () => console.log('API running on http://localhost:' + config.PORT));




