import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { SignJWT } from 'jose';
import { verifyAccessToken } from '@privy-io/node';

import { setDbForTests } from '../src/db.js';
import { setChainForTests } from '../src/chain/index.js';
import { MockChain } from '../src/chain/mock.js';
import { setFacilitatorForTests, type Facilitator, type PaymentRequirements } from '../src/x402/facilitator.js';
import { setPrivyTokenVerifierForTests } from '../src/auth.js';
import { splitTwoTier, computeRuleCommitment } from '../src/split.js';
import { reconcileTick } from '../src/payments/reconciler.js';
import { distributeTick } from '../src/payments/distributor.js';
import { tick as payoutTick } from '../src/payouts/service.js';
import { app } from '../src/server.js';

type Row = Record<string, any>;

function createMemoryDb() {
  const tables: Record<string, Row[]> = {
    recipients: [],
    auth_nonces: [],
    destinations: [],
    pending_rules: [],
    rules: [],
    rule_shares: [],
    invoices: [],
    payments: [],
    distributions: [],
    payouts: [],
    mock_chain_balances: [],
  };

  function enrichRow(table: string, row: Row): Row {
    const out = { ...row };
    if (table === 'rules') {
      out.rule_shares = tables.rule_shares
        .filter(s => s.rule_id === row.id)
        .map(s => enrichRow('rule_shares', s));
    } else if (table === 'rule_shares') {
      out.destinations = tables.destinations.find(d => d.id === row.destination_id) ?? null;
    } else if (table === 'invoices') {
      out.rules = tables.rules.find(r => r.id === row.rule_id) ?? null;
      out.recipients = tables.recipients.find(r => r.id === row.recipient_id) ?? null;
    } else if (table === 'payments') {
      const inv = tables.invoices.find(i => i.id === row.invoice_id);
      out.invoices = inv ? enrichRow('invoices', inv) : null;
    }
    return out;
  }

  function matchSingleExpr(row: Row, expr: string): boolean {
    const trimmed = expr.trim();
    if (trimmed.startsWith('and(') && trimmed.endsWith(')')) {
      const inner = trimmed.slice(4, -1);
      // Simple top-level split respecting parentheses
      const parts: string[] = [];
      let depth = 0;
      let start = 0;
      for (let i = 0; i < inner.length; i++) {
        if (inner[i] === '(') depth++;
        else if (inner[i] === ')') depth--;
        else if (inner[i] === ',' && depth === 0) {
          parts.push(inner.slice(start, i));
          start = i + 1;
        }
      }
      parts.push(inner.slice(start));
      return parts.every(p => matchSingleExpr(row, p));
    }
    if (trimmed.includes('.not.in.(')) {
      const [col, rest] = trimmed.split('.not.in.(');
      const vals = rest.slice(0, -1).split(',');
      return !vals.includes(String(row[col]));
    }
    if (trimmed.includes('.in.(')) {
      const [col, rest] = trimmed.split('.in.(');
      const vals = rest.slice(0, -1).split(',');
      return vals.includes(String(row[col]));
    }
    if (trimmed.endsWith('.is.null')) {
      const col = trimmed.slice(0, -'.is.null'.length);
      return row[col] === null || row[col] === undefined;
    }
    if (trimmed.includes('.eq.')) {
      const [col, val] = trimmed.split('.eq.');
      return String(row[col]) === val;
    }
    if (trimmed.includes('.lte.')) {
      const [col, val] = trimmed.split('.lte.');
      return row[col] != null && String(row[col]) <= val;
    }
    if (trimmed.includes('.lt.')) {
      const [col, val] = trimmed.split('.lt.');
      return row[col] != null && String(row[col]) < val;
    }
    return true;
  }

  function matchOrExpr(row: Row, orStr: string): boolean {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < orStr.length; i++) {
      if (orStr[i] === '(') depth++;
      else if (orStr[i] === ')') depth--;
      else if (orStr[i] === ',' && depth === 0) {
        parts.push(orStr.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(orStr.slice(start));
    return parts.some(p => matchSingleExpr(row, p));
  }

  function makeBuilder(table: string) {
    let op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
    let payload: any = null;
    let upsertConflict: string | null = null;
    let selectOpts: any = {};
    const filters: ((r: Row) => boolean)[] = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitN: number | null = null;

    const execute = (): { data: any; count?: number | null; error: any } => {
      const rows = tables[table];
      const matching = () => rows.filter(r => filters.every(fn => fn(r)));

      if (op === 'insert' || op === 'upsert') {
        const items = Array.isArray(payload) ? payload : [payload];
        const out: Row[] = [];
        for (const item of items) {
          const rec: Row = {
            id: item.id ?? randomUUID(),
            created_at: item.created_at ?? new Date().toISOString(),
            updated_at: item.updated_at ?? new Date().toISOString(),
            ...item,
          };
          if (table === 'invoices' && !rec.status) rec.status = 'open';

          // Check unique constraints & handle upsert
          let existingIdx = -1;
          if (upsertConflict) {
            existingIdx = rows.findIndex(r => r[upsertConflict!] === rec[upsertConflict!]);
          } else {
            const dup = rows.some(r => {
              if (table === 'recipients' && rec.wallet_pubkey && r.wallet_pubkey === rec.wallet_pubkey) return true;
              if (table === 'recipients' && rec.privy_did && r.privy_did === rec.privy_did) return true;
              if (table === 'recipients' && rec.handle && r.handle === rec.handle) return true;
              if (table === 'rules' && r.recipient_id === rec.recipient_id && r.version === rec.version) return true;
              if (table === 'payments' && r.invoice_id === rec.invoice_id) return true;
              if (table === 'payouts' && r.idempotency_key === rec.idempotency_key) return true;
              if (table === 'distributions' && r.invoice_id === rec.invoice_id) return true;
              return false;
            });
            if (dup) {
              return { data: null, error: { code: '23505', message: `duplicate key in ${table}` } };
            }
          }

          if (existingIdx >= 0) {
            rows[existingIdx] = { ...rows[existingIdx], ...rec };
            out.push(enrichRow(table, rows[existingIdx]));
          } else {
            rows.push(rec);
            out.push(enrichRow(table, rec));
          }
        }
        return { data: Array.isArray(payload) ? out : out[0], error: null };
      }

      if (op === 'update') {
        const matched = matching();
        const dup = rows.some(r => {
          if (matched.includes(r)) return false;
          if (table === 'recipients' && payload.handle && r.handle === payload.handle) return true;
          return false;
        });
        if (dup) return { data: null, error: { code: '23505', message: 'duplicate key' } };

        const updated: Row[] = [];
        for (const r of matched) {
          Object.assign(r, payload);
          updated.push(enrichRow(table, r));
        }
        return { data: updated, error: null };
      }

      if (op === 'delete') {
        const toKeep: Row[] = [];
        const deleted: Row[] = [];
        for (const r of rows) {
          if (filters.every(fn => fn(r))) deleted.push(r);
          else toKeep.push(r);
        }
        tables[table] = toKeep;
        return { data: deleted, error: null };
      }

      let list = matching().map(r => enrichRow(table, r));
      if (orderCol) {
        list.sort((a, b) => {
          const av = a[orderCol!];
          const bv = b[orderCol!];
          if (av === bv) return 0;
          const cmp = av < bv ? -1 : 1;
          return orderAsc ? cmp : -cmp;
        });
      }
      if (limitN !== null) list = list.slice(0, limitN);
      if (selectOpts?.head) {
        return { data: null, count: list.length, error: null };
      }
      return { data: list, count: selectOpts?.count ? list.length : null, error: null };
    };

    const builder: any = {
      select(_cols?: string, opts?: any) {
        if (opts) selectOpts = opts;
        return builder;
      },
      insert(val: any) {
        op = 'insert';
        payload = val;
        return builder;
      },
      update(val: any) {
        op = 'update';
        payload = val;
        return builder;
      },
      upsert(val: any, opts?: { onConflict?: string }) {
        op = 'upsert';
        payload = val;
        upsertConflict = opts?.onConflict ?? null;
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      eq(col: string, val: any) {
        filters.push(r => r[col] === val);
        return builder;
      },
      in(col: string, vals: any[]) {
        filters.push(r => vals.includes(r[col]));
        return builder;
      },
      is(col: string, val: any) {
        filters.push(r => (val === null ? r[col] == null : r[col] === val));
        return builder;
      },
      or(expr: string) {
        filters.push(r => matchOrExpr(r, expr));
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = opts?.ascending ?? true;
        return builder;
      },
      limit(n: number) {
        limitN = n;
        return builder;
      },
      async single() {
        const res = execute();
        if (res.error) return res;
        const row = Array.isArray(res.data) ? res.data[0] : res.data;
        if (!row) return { data: null, error: { code: 'PGRST116', message: 'Not found' } };
        return { data: row, error: null };
      },
      async maybeSingle() {
        const res = execute();
        if (res.error) return res;
        const row = Array.isArray(res.data) ? res.data[0] ?? null : res.data;
        return { data: row, error: null };
      },
      then(resolve: (val: any) => any, reject?: (err: any) => any) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };
    return builder;
  }

  return {
    tables,
    from: (table: string) => makeBuilder(table),
    rpc: async () => ({ data: null, error: { message: 'rpc not mocked in memory' } }),
  };
}

let server: ReturnType<typeof app.listen>;
let baseUrl = '';
let memDb: ReturnType<typeof createMemoryDb>;

async function api(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
  headers: Record<string, string> = {},
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...headers,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: text ? JSON.parse(text) : null,
  };
}

before(async () => {
  server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

beforeEach(() => {
  memDb = createMemoryDb();
  setDbForTests(memDb);
  setChainForTests(new MockChain());
  setFacilitatorForTests(null);
  setPrivyTokenVerifierForTests(null);
});

after(async () => {
  setDbForTests(null);
  setChainForTests(null);
  setFacilitatorForTests(null);
  setPrivyTokenVerifierForTests(null);
  await new Promise<void>(resolve => server.close(() => resolve()));
});

test('math and commitment edge cases match on-chain Rust logic', () => {
  // 1 micro-USDC split with residual
  const one = splitTwoTier({
    grossAmount: 1n,
    platformFeeBps: 0,
    offrampBps: 5000,
    shieldedBps: 5000,
    offrampIsResidual: false,
    privateShares: [
      { bps: 3000, isShieldedResidual: false },
      { bps: 2000, isShieldedResidual: true },
    ],
  });
  assert.equal(one.tier1.offrampAmount + one.tier1.shieldedAmount, 1n);

  // Prime gross amount with max fee (250 bps = 2.5%) and 3 private shares
  const prime = 9_999_991n;
  const two = splitTwoTier({
    grossAmount: prime,
    platformFeeBps: 250,
    offrampBps: 4000,
    shieldedBps: 6000,
    offrampIsResidual: true,
    privateShares: [
      { bps: 2500, isShieldedResidual: false },
      { bps: 2000, isShieldedResidual: false },
      { bps: 1500, isShieldedResidual: true },
    ],
  });
  const sumPrivate = two.privateAmounts.reduce((a, b) => a + b, 0n);
  assert.equal(two.tier1.feeAmount + two.tier1.offrampAmount + sumPrivate, prime);
  assert.equal(sumPrivate, two.tier1.shieldedAmount);

  // Deterministic 32-byte commitment
  const salt = new Uint8Array(32).fill(9);
  const w1 = bs58.encode(nacl.sign.keyPair().publicKey);
  const c1 = computeRuleCommitment(salt, [{ wallet: w1, bps: 5000, isShieldedResidual: true }]);
  const c2 = computeRuleCommitment(salt, [{ wallet: w1, bps: 5000, isShieldedResidual: true }]);
  assert.equal(c1.length, 32);
  assert.deepEqual(c1, c2);
});

test('Privy ES256 token verification and wallet_pubkey pinning prevent identity drift', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spkiPem = publicKey.export({ type: 'spki', format: 'pem' }) as string;
  const appId = 'cm_test_app_123';

  const privyJwt = await new SignJWT({ sid: 'sess_1' })
    .setProtectedHeader({ alg: 'ES256', typ: 'JWT' })
    .setIssuer('privy.io')
    .setAudience(appId)
    .setSubject('did:privy:freelancer_1')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);

  const verifiedClaims = await verifyAccessToken({
    access_token: privyJwt,
    app_id: appId,
    verification_key: spkiPem,
  });
  assert.equal(verifiedClaims.user_id, 'did:privy:freelancer_1');

  const walletA = bs58.encode(nacl.sign.keyPair().publicKey);
  const walletB = bs58.encode(nacl.sign.keyPair().publicKey);
  let activeWallet = walletA;

  setPrivyTokenVerifierForTests({
    async verify(token: string) {
      const claims = await verifyAccessToken({
        access_token: token,
        app_id: appId,
        verification_key: spkiPem,
      });
      return { privyDid: claims.user_id, walletPubkey: activeWallet };
    },
  });

  // First login creates recipient with walletA
  const me1 = await api('GET', '/me', undefined, privyJwt);
  assert.equal(me1.status, 200);
  assert.equal(me1.body.wallet, walletA);
  assert.equal(me1.body.privyDid, 'did:privy:freelancer_1');

  // Linking another wallet in Privy must keep walletA pinned on Pesa402
  activeWallet = walletB;
  const me2 = await api('GET', '/me', undefined, privyJwt);
  assert.equal(me2.status, 200);
  assert.equal(me2.body.id, me1.body.id);
  assert.equal(me2.body.wallet, walletA);
});

test('SIWS auth flow, single-use nonce replay guard, and private receipt redaction (R13)', async () => {
  const kp1 = nacl.sign.keyPair();
  const w1 = bs58.encode(kp1.publicKey);
  const nonceRes = await api('POST', '/auth/nonce', { wallet: w1 });
  assert.equal(nonceRes.status, 200);

  const sig = bs58.encode(nacl.sign.detached(new TextEncoder().encode(nonceRes.body.message), kp1.secretKey));
  const vRes = await api('POST', '/auth/verify', { wallet: w1, nonce: nonceRes.body.nonce, signature: sig });
  assert.equal(vRes.status, 200);
  const token = vRes.body.token as string;

  // Replay of same nonce must fail with 401
  const replay = await api('POST', '/auth/verify', { wallet: w1, nonce: nonceRes.body.nonce, signature: sig });
  assert.equal(replay.status, 401);

  await api('PUT', '/me/handle', { handle: 'amina_ke' }, token);

  const mmRes = await api('POST', '/destinations', {
    kind: 'mobile_money',
    label: 'M-Pesa Main',
    payoutMsisdn: '+254712345678',
  }, token);
  assert.equal(mmRes.status, 201);

  const svRes = await api('POST', '/destinations', {
    kind: 'savings',
    label: 'Secret Treasury Vault',
    walletAddress: bs58.encode(nacl.sign.keyPair().publicKey),
  }, token);
  assert.equal(svRes.status, 201);

  const famRes = await api('POST', '/destinations', {
    kind: 'shared',
    label: 'Parents Support',
    walletAddress: bs58.encode(nacl.sign.keyPair().publicKey),
  }, token);
  assert.equal(famRes.status, 201);

  const prep = await api('POST', '/rules/prepare', {
    shares: [
      { destinationId: mmRes.body.id, bps: 5000, isResidual: true },
      { destinationId: svRes.body.id, bps: 3000, isResidual: false },
      { destinationId: famRes.body.id, bps: 2000, isResidual: false },
    ],
  }, token);
  assert.equal(prep.status, 200);
  assert.ok(prep.body.perUnsignedTx);
  assert.equal(memDb.tables.pending_rules[0].shares[1].isShieldedResidual, true);

  const conf = await api('POST', '/rules/confirm', {
    ruleVersion: prep.body.ruleVersion,
    signature: 'mock_sig_1',
    perSignature: 'mock_per_1',
  }, token);
  assert.equal(conf.status, 200);
  assert.equal(conf.body.perConfigured, true);

  const invRes = await api('POST', '/invoices', { amountBase: '10000000', memo: 'Audit milestone' }, token);
  assert.equal(invRes.status, 201);
  assert.equal(invRes.body.onchainStatus, 'lazy');

  const payPath = new URL(invRes.body.link).pathname;
  const challenge = await api('GET', payPath);
  assert.equal(challenge.status, 402);
  assert.ok(challenge.headers.get('payment-required'));
  const req = challenge.body.accepts[0];

  const x402Header = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      scheme: 'exact',
      accepted: { network: req.network },
      payload: {
        mock: true,
        payer: bs58.encode(nacl.sign.keyPair().publicKey),
        payTo: req.payTo,
        amountBase: req.maxAmountRequired,
      },
    }),
  ).toString('base64');

  const paid = await api('GET', payPath, undefined, undefined, { 'PAYMENT-SIGNATURE': x402Header });
  assert.equal(paid.status, 200);
  assert.ok(paid.headers.get('payment-response'));

  await distributeTick('test-worker');
  await payoutTick();

  // Public receipt MUST redact private destination labels/wallets
  const pubReceipt = await api('GET', `/invoices/${invRes.body.id}/receipt`);
  assert.equal(pubReceipt.status, 200);
  assert.equal(pubReceipt.body.distribution.offrampAmountBase, '5000000');
  assert.deepEqual(pubReceipt.body.distribution.shielded, {
    totalAmountBase: '5000000',
    status: 'completed',
  });
  const pubText = JSON.stringify(pubReceipt.body);
  assert.equal(pubText.includes('Secret Treasury Vault'), false);
  assert.equal(pubText.includes('Parents Support'), false);

  // Authenticated owner receipt includes full destination breakdown
  const privReceipt = await api('GET', `/invoices/${invRes.body.id}/private-receipt`, undefined, token);
  assert.equal(privReceipt.status, 200);
  assert.equal(privReceipt.body.distribution.amounts.length, 3);
  assert.equal(privReceipt.body.distribution.amounts[1].label, 'Secret Treasury Vault');

  // Stranger token cannot read /private-receipt
  const strangerKp = nacl.sign.keyPair();
  const sWallet = bs58.encode(strangerKp.publicKey);
  const sn = (await api('POST', '/auth/nonce', { wallet: sWallet })).body;
  const sSig = bs58.encode(nacl.sign.detached(new TextEncoder().encode(sn.message), strangerKp.secretKey));
  const sToken = (await api('POST', '/auth/verify', { wallet: sWallet, nonce: sn.nonce, signature: sSig })).body.token;
  const forbidden = await api('GET', `/invoices/${invRes.body.id}/private-receipt`, undefined, sToken);
  assert.equal(forbidden.status, 404);
});

test('ambiguous facilitator settle failure preserves settle_unknown lock and reconciler resolves it (R4)', async () => {
  const kp = nacl.sign.keyPair();
  const wallet = bs58.encode(kp.publicKey);
  const n = (await api('POST', '/auth/nonce', { wallet })).body;
  const sig = bs58.encode(nacl.sign.detached(new TextEncoder().encode(n.message), kp.secretKey));
  const token = (await api('POST', '/auth/verify', { wallet, nonce: n.nonce, signature: sig })).body.token;
  await api('PUT', '/me/handle', { handle: 'bob_ke' }, token);

  const mm = await api('POST', '/destinations', {
    kind: 'mobile_money',
    label: 'M-Pesa',
    payoutMsisdn: '+254712345678',
  }, token);
  const prep = await api('POST', '/rules/prepare', {
    shares: [{ destinationId: mm.body.id, bps: 10000, isResidual: true }],
  }, token);
  await api('POST', '/rules/confirm', { ruleVersion: prep.body.ruleVersion, signature: 'sig' }, token);

  const inv = (await api('POST', '/invoices', { amountBase: '5000000' }, token)).body;
  const payPath = new URL(inv.link).pathname;
  const req = (await api('GET', payPath)).body.accepts[0] as PaymentRequirements;

  let vaultCreditedOnRpcBehindTimeout = false;
  const flakyFacilitator: Facilitator = {
    name: 'flaky',
    getFeePayerAddress: async () => 'FlakyFeePayer11111111111111111111111111111',
    verify: async () => ({ isValid: true, payer: wallet }),
    settle: async () => {
      vaultCreditedOnRpcBehindTimeout = true;
      memDb.tables.mock_chain_balances.push({
        vault_ata: String(req.extra?.vaultAta),
        amount_base: '5000000',
      });
      throw new Error('RPC gateway timeout after broadcast');
    },
  };
  setFacilitatorForTests(flakyFacilitator);

  const res = await api('GET', payPath, undefined, undefined, { 'PAYMENT-SIGNATURE': 'dummy' });
  assert.equal(res.status, 500);
  assert.equal(vaultCreditedOnRpcBehindTimeout, true);
  assert.equal(memDb.tables.payments.length, 1);
  assert.equal(memDb.tables.payments[0].settle_status, 'settle_unknown');

  // Second payer cannot double-settle while first tx is settle_unknown
  const dup = await api('GET', payPath, undefined, undefined, { 'PAYMENT-SIGNATURE': 'dummy' });
  assert.equal(dup.status, 409);

  // Reconciler sees funded vault and promotes claim to settled
  const resolved = await reconcileTick();
  assert.equal(resolved, 1);
  assert.equal(memDb.tables.payments[0].settle_status, 'settled');
});
