import { readFileSync, writeFileSync } from 'node:fs';

export function usdcToBase(s: string): bigint {
  const m = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(s.trim());
  if (!m) throw new Error('Invalid USDC amount');
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0'));
}

export const API = (process.env.PESA402_API_URL ?? 'https://pesa402.onrender.com').replace(/\/$/, '');
const KEY = process.env.PESA402_AGENT_KEY ?? '';
const MAX_PAYMENT = usdcToBase(process.env.AGENT_MAX_PER_PAYMENT_USDC ?? '5');
const MAX_DAY = usdcToBase(process.env.AGENT_MAX_PER_DAY_USDC ?? '20');
const SPEND_FILE = process.env.SPEND_FILE ?? '.spend.json';

export type Terms = {
  network: string;
  maxAmountRequired: string;
  payTo: string;
  asset: string;
  resource: string;
  extra?: Record<string, unknown>;
};

// Signs and returns the X-PAYMENT header for the given terms.
export interface Payer {
  pay(terms: Terms): Promise<string>;
}

// MOCK payer: only works against mock invoices. A real Solana payer replaces this later.
export class MockPayer implements Payer {
  async pay(terms: Terms) {
    if (terms.extra?.mock !== true) {
      throw new Error('Real payments are not implemented yet: this agent only pays mock invoices');
    }
    return Buffer.from(JSON.stringify({
      x402Version: 1, scheme: 'exact', network: terms.network,
      payload: { mock: true, payer: 'mock_agent', payTo: terms.payTo, amountBase: terms.maxAmountRequired },
    })).toString('base64');
  }
}

const today = () => new Date().toISOString().slice(0, 10);
function spentToday(): bigint {
  try {
    const s = JSON.parse(readFileSync(SPEND_FILE, 'utf8'));
    return s.day === today() ? BigInt(s.total) : 0n;
  } catch { return 0n; }
}
function addSpend(n: bigint) {
  writeFileSync(SPEND_FILE, JSON.stringify({ day: today(), total: (spentToday() + n).toString() }));
}

async function http(method: string, path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...init.headers },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(90_000), // the free server can take about a minute to wake up
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* no body */ }
  return { status: res.status, body };
}

export async function payHuman(i: { handle: string; amountUsdc: string; memo?: string }, payer: Payer = new MockPayer()) {
  if (!KEY) throw new Error('PESA402_AGENT_KEY is not set');
  const base = usdcToBase(i.amountUsdc);
  if (base <= 0n) throw new Error('Amount must be positive');
  if (base > MAX_PAYMENT) throw new Error(`Over the per-payment limit of ${MAX_PAYMENT} base units`);
  if (spentToday() + base > MAX_DAY) throw new Error('Over the daily spending limit');

  const handle = i.handle.replace(/^@/, '').toLowerCase();
  const created = await http('POST', '/agent/invoices', {
    headers: { 'x-agent-key': KEY },
    body: { handle, amountBase: base.toString(), memo: i.memo },
  });
  if (created.status !== 201) throw new Error('Could not create invoice: ' + (created.body?.error?.message ?? created.status));

  // Use only the path from the link, so a bad server cannot send us to another host.
  const path = new URL(created.body.link).pathname;
  const first = await http('GET', path);
  if (first.status !== 402) throw new Error('Expected payment terms, got status ' + first.status);

  const terms: Terms | undefined = first.body?.accepts?.[0];
  if (!terms || terms.maxAmountRequired !== base.toString() || !terms.payTo || !terms.asset) {
    throw new Error('Payment terms do not match what was requested; refusing to pay');
  }

  const header = await payer.pay(terms);
  const paid = await http('GET', path, { headers: { 'X-PAYMENT': header } });
  if (paid.status !== 200) throw new Error('Payment failed: ' + (paid.body?.error?.message ?? paid.body?.error ?? paid.status));

  addSpend(base);
  return {
    invoiceId: created.body.id as string,
    transaction: paid.body.transaction as string,
    receiptUrl: `${API}/invoices/${created.body.id}/receipt`,
  };
}

export async function getReceipt(invoiceId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) throw new Error('Invalid invoice id');
  const r = await http('GET', `/invoices/${invoiceId}/receipt`);
  if (r.status !== 200) throw new Error('Receipt not found');
  return r.body;
}
