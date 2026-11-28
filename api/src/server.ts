import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { db } from './db.js';

const app = express();
app.use(cors());
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'pesa402-api', provider: config.PAYOUT_PROVIDER });
});

app.get('/health/db', async (_req, res) => {
  const { error } = await db.from('recipients').select('id', { head: true, count: 'exact' });
  if (error) return res.status(500).json({ ok: false, error: error.message });
  res.json({ ok: true });
});

app.listen(config.PORT, () => console.log('API running on http://localhost:' + config.PORT));
