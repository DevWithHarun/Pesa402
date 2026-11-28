# Pesa402 — Agent Handoff & Pre-Deployment Walkthrough

> **Purpose:** This document gives any incoming engineer or AI agent full situational awareness of what has already been built and verified in **Pesa402**, what remains before live Solana Devnet / production deployment, exact build/test commands, hard-won technical gotchas, and the researched integration blueprint for **ElementPay**.

---

## 1. Current Project Status at a Glance

| Component | Path | Status | Notes |
| :--- | :--- | :--- | :--- |
| **Anchor + MagicBlock PER Program** | `programs/pesa402/` | **DEPLOYED & INITIALIZED ON DEVNET** | Program ID `44ZBxX51WD2hqdXnWBHna7QGJLQYEpUyvrb9mVdrAo1a` (ProgramData `CUYR5Q6U2VmKA39KrDRfKUcG8Cjh2ZkzLSVky1Ac1Lag`, slot `527218731`). `GlobalConfig` (`23GdZaw7d8YLBz5d6AkjMeyx7P1hQbMdm9V7SZWf8m5u`) initialized in tx `4x4xQpqafBamTzkZ32XQP4isebP8kW6a8a6pMRkEiGiKdFN99xbZKKa91daCNm6G9i1gikDByJe5Pm6S3xvvtbU2`. |
| **Codama `@solana/kit` 8 Client** | `clients/ts/pesa402/`, `api/src/generated/pesa402/` | **Complete & Generated** | Generated from Anchor IDL via `scripts/generate-clients.mjs` (`{ importExtension: 'js' }`). |
| **Backend API & Workers** | `api/` | **Configured for Devnet & Tested** | Express 5, Privy v1 ES256 + SIWS dual auth, Kora x402 v2 facilitator, `SolanaChain` + `MockChain`, `reconciler.ts`, `distributor.ts`, `payouts/service.ts`. Persistent role keys in `api/.env` funded with `0.05 SOL` each on Devnet. Needs live `SUPABASE_*` & `PRIVY_*` values. |
| **Database Schema** | `supabase/migrations/0001_pesa402_schema.sql` | **Complete** | Includes all core tables and `claim_payment_batch` RPC (`FOR UPDATE SKIP LOCKED`). Needs applying to target Supabase project. |
| **Kora Paymaster Infra** | `infra/kora/`, `docker-compose.kora.yml` | **Key Funded; Ready to Start** | `KORA_FEE_PAYER` (`8NYhiDmRVYptVpRwxuryFZ1DrLrtm7tMYo7j2xm33wDv`) generated in `api/.env` and funded with `0.05 SOL`. Needs `docker compose -f docker-compose.kora.yml up -d`. |
| **Fiat Off-Ramp Provider** | `api/src/payouts/` | **Simulated Active; ElementPay Researched** | Runs `SimulatedProvider` (`PAYOUT_PROVIDER=simulated`). ElementPay (`partners.elementpay.net`) API/OpenAPI is fully mapped below (decoupled from contract deploy). |
| **Web Frontend** | `web/` | **Not Started** | Untouched Vite + React 19 starter boilerplate (`web/src/App.tsx`). |

---

## 2. Architecture & Data Flow Overview

### Two-Tier Non-Custodial Split Model
1. **Solana L1 (`public_distribute_l1` in `programs/pesa402/src/instructions/distribute_l1.rs`):**
   - Consumes gross USDC from `invoice_vault` (`>= amount_base`, handling overpayments and late payments unless `Cancelled`).
   - Sends optional protocol fee (`<= 250` bps) to `protocol_treasury_ata`.
   - Locks the `mobile_money` off-ramp allocation into program-owned `offramp_config_vault` + `OffRampClaim` PDA (`offramp.rs`), enforcing an `offramp_sla_seconds` (`86400`s default) after which the freelancer can reclaim funds permissionlessly via `refund_offramp_claim`.
   - Deposits and delegates the combined `savings` + `shared` allocation as a single lump via MagicBlock eSPL (`InitializeEphemeralAta` -> `DepositSplTokens` -> `DelegateEphemeralAta`) into a delegated `ShieldedSplitTicket` PDA + `ticket_eata`.
2. **MagicBlock Private Ephemeral Rollup (`per_distribute_shielded` in `programs/pesa402/src/instructions/distribute_per.rs`):**
   - Runs inside the TEE validator (`MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo`).
   - Reads the ACL-gated `PrivateRuleConfig` (`AUTHORITY_FLAG | TX_LOGS_FLAG | TX_BALANCES_FLAG | TX_MESSAGE_FLAG | ACCOUNT_SIGNATURES_FLAG` restricted to `[authority, crank_authority]`).
   - Executes deterministic integer `split_tier2` (`math.rs` mirrored by `api/src/split.ts` + SHA-256 `compute_rule_commitment`), transfers USDC to each private destination wallet's canonical ATA, asserts `ticket_ata.amount == 0`, sets `ShieldTicketStatus::Completed`, undelegates `ticket_eata`, and commits/undelegates `shield_ticket` back to L1. Private destination wallets never appear on Solana L1 accounts or logs.
3. **Lazy Invoices & Rent Reclamation:**
   - `POST /invoices` derives UUID-seeded PDAs lazily off-chain (`onchain_status = 'lazy'`).
   - `GET /pay/:invoiceId` materializes them on demand via `creator_ensure_invoice`.
   - `close_shield_ticket`, `close_invoice`, and `refund_stray_vault_funds` reclaim rent and recover partial/expired or post-distribution stray balances.

### Key Directories & Files
- **Program:** `programs/pesa402/src/{lib.rs,math.rs,errors.rs,events.rs}`, `programs/pesa402/src/state/{global.rs,rule.rs,invoice.rs,offramp.rs,ticket.rs}`, `programs/pesa402/src/instructions/{admin.rs,rule.rs,invoice.rs,distribute_l1.rs,distribute_per.rs,offramp.rs,cleanup.rs,helpers.rs}`
- **PER Tests:** `tests-magicsvm/tests/per_lifecycle.rs`
- **Client Gen:** `scripts/generate-clients.mjs` -> `clients/ts/pesa402/src/generated/` & `api/src/generated/pesa402/`
- **Backend Core:**
  - `api/src/config.ts` (Zod env schema), `api/src/server.ts` (Express 5 + workers when `RUN_WORKER=true`), `api/src/worker.ts` (standalone worker entry), `api/src/workerLoop.ts`
  - `api/src/auth.ts` & `api/src/middleware/requireAuth.ts` (Privy v1 ES256 JWKS/PEM + SIWS nonces + HS256 JWT)
  - `api/src/x402/facilitator.ts` (x402 v2 `PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `X-PAYMENT`, ALT/feePayer abuse rejection, preflight sim)
  - `api/src/chain/{index.ts,types.ts,mock.ts,solana.ts,per.ts,signers.ts}`
  - `api/src/payments/{reconciler.ts,distributor.ts}` & `api/src/payouts/{types.ts,simulated.ts,service.ts}`
  - `api/src/routes/{me.ts,rules.ts,invoices.ts,pay.ts}`
  - `api/tests/{auth-and-api.test.ts,surfpool-contract.test.ts}`

---

## 3. What Is Left Before Deploy (Ordered Checklist)

### Item 1 — Add `admin_init_global` Bootstrap Script `[DONE]`
- Created `api/scripts/setup-deploy-env.ts` (`npm run setup:deploy-env`) and `api/scripts/init-global.ts` (`npm run init-global`), verified idempotently on both Surfpool and live Solana Devnet.
- `GlobalConfig` (`23GdZaw7d8YLBz5d6AkjMeyx7P1hQbMdm9V7SZWf8m5u`), `offrampConfigVault` (`4WdXbVf2basB2PMzbbMYMaH4dqbityjvXYu96nY8FAhm`), and `protocolTreasuryAta` (`GUm4PUwEbx1eXGkZJR6PLbyaQSwW1sTePBhTqkvLsQy7`) are initialized on Devnet (`tx`: `4x4xQpqafBamTzkZ32XQP4isebP8kW6a8a6pMRkEiGiKdFN99xbZKKa91daCNm6G9i1gikDByJe5Pm6S3xvvtbU2`), with `tee_validator = MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo`, `platform_fee_bps = 0`, and `offramp_sla_seconds = 86400`.

### Item 2 — Deploy `pesa402.so` to Solana Devnet `[DONE]`
- Deployed to Solana Devnet (`https://api.devnet.solana.com`) from admin/deployer `~/.config/solana/id.json` (`53vVvj86jrdTxyyEUWovYL76e9c28Rnsp4YKHJq5Kv9J`):
  - **Program ID:** `44ZBxX51WD2hqdXnWBHna7QGJLQYEpUyvrb9mVdrAo1a`
  - **ProgramData:** `CUYR5Q6U2VmKA39KrDRfKUcG8Cjh2ZkzLSVky1Ac1Lag` (slot `527218731`, `797952` bytes)
- *(Note for future contract upgrades: pass `--no-idl` — e.g. `anchor program deploy --no-idl --provider.cluster devnet` — because Anchor 1.1.2's optional background `npx` IDL upload can fail with `ECOMPROMISED` on WSL2 even after deployment succeeds. Re-run `NO_DNA=1 anchor build --ignore-keys` and `node scripts/generate-clients.mjs` whenever instructions/accounts change.)*

### Item 3 — Apply Supabase Migration `[REMAINING FOR API]`
- Apply `supabase/migrations/0001_pesa402_schema.sql` to your local or hosted Supabase project. This provisions all tables (`recipients`, `destinations`, `rules`, `rule_shares`, `invoices`, `payments`, `distributions`, `payouts`, `auth_nonces`, etc.) and the `claim_payment_batch` Postgres function.

### Item 4 — Configure External Secrets in `api/.env` `[ROLE KEYS DONE; EXTERNAL CREDS REMAINING]`
- `api/.env` (`0600`) and `api/.env.example` now exist, with persistent Devnet keys (`KEYCHAIN_BACKEND=memory`), `JWT_SECRET`, `ENCRYPTION_KEY`, `KORA_API_KEY`, and `KORA_PRIVATE_KEY` generated and role accounts funded (`0.05 SOL` each):
  - `admin` / `protocol_treasury_owner`: `53vVvj86jrdTxyyEUWovYL76e9c28Rnsp4YKHJq5Kv9J` (`protocolTreasuryAta`: `GUm4PUwEbx1eXGkZJR6PLbyaQSwW1sTePBhTqkvLsQy7`)
  - `invoiceCreator` / `rentSponsor`: `HU8MGyo1TD8BXZMSzcUs2k17rASVg7TfsgA5us59Ms3c`
  - `crankAuthority`: `ErJaScV76Nrrn3vCV3zbtpCRoFDQmXzccgWCXJVGfm3g`
  - `offrampOperator`: `TTCh4FWpBsTU24BccFQN6aJoGrFAVjCgpZLo1Tjf9vi`
  - `koraFeePayer`: `8NYhiDmRVYptVpRwxuryFZ1DrLrtm7tMYo7j2xm33wDv`
- **Still needed before running `api/` (`npm run dev`):** fill in live `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `PRIVY_APP_ID`, `PRIVY_APP_SECRET` (and `PRIVY_VERIFICATION_KEY` / production `SIWS_DOMAIN`, `SIWS_URI`, `PUBLIC_URL`, `CORS_ORIGINS` as needed).

### Item 5 — Start Kora x402 Paymaster Container `[REQUIRED FOR GASLESS x402 ON DEVNET]`
- `infra/kora/kora.toml`, `infra/kora/signers.toml`, and `docker-compose.kora.yml` are ready.
- Supply a Devnet-SOL-funded `KORA_PRIVATE_KEY`, set matching `KORA_API_KEY` and `KORA_FEE_PAYER` in `api/.env`, and run:
  ```bash
  docker compose -f docker-compose.kora.yml up -d
  ```
- Note: Kora `price.type = "free"` in `infra/kora/kora.toml` and `kora.toml` enforces `fee_payer_policy` restrictions so fee-payer drains are blocked at both Kora and `api/src/x402/facilitator.ts`.

### Item 6 — Build the Frontend (`web/`) `[REQUIRED FOR END-USER UI]`
- `web/` currently contains only the default Vite + React 19 counter template (`web/src/App.tsx`).
- Build UI screens wired to `api/`:
  - Privy React login (`@privy-io/react-auth` + Solana wallets) & SIWS wallet option -> `/auth/privy` / `/auth/nonce` + `/auth/verify`
  - Profile & destination CRUD (`GET/PATCH /me`, `/me/destinations`)
  - Split rule setup (`POST /rules` + signing gasless `user_init_rule_header_and_delegate` & `user_configure_private_rule`)
  - Invoice creator & public payment page (`POST /invoices`, `GET /pay/:invoiceId`, x402 v2 `PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` transaction signing & `POST /pay/:invoiceId/settle`)
  - Public & authenticated receipts (`GET /invoices/:id/receipt`, `GET /invoices/:id/private-receipt`)

### Item 7 — Optional: Implement ElementPay Off-Ramp Provider `[DECOUPLED FROM CONTRACT DEPLOY]`
ElementPay (`https://partners.elementpay.net/introduction`) is **not required to deploy the smart contract or run `PAYOUT_PROVIDER=simulated`**, and requires **zero changes** to `programs/pesa402`. When ready to wire `api/src/payouts/elementpay.ts`, use this verified spec extracted from ElementPay's Mintlify docs and `openapi.yaml`:

- **Environments & Auth:**
  - Sandbox: `https://sandbox.elementpay.net/api/v1` (`X-API-Key: is_test_...`)
  - Production: `https://api.elementpay.net/api/v1` (`X-API-Key: is_live_...`)
  - Request sandbox key + webhook secret via ElementPay Partner Console or `compliance@elementpay.net`.
- **CRITICAL ARCHITECTURAL FINDING — Chain Support (`Base` / `Polygon` / `Stellar`, No `SOLANA` Yet):**
  - ElementPay's `/partner/orders/quote` schema documents **Base USDC** (`0x833589fcd6edb6e08f4c7c32d4f71b54bdA02913`, recommended default), **Polygon USDT**, and **Stellar USDC** (Kenya OffRamp only). `SOLANA` does not appear in their Partner OpenAPI `network` enum.
  - **In Sandbox (works immediately with Solana Pesa402):** Sandbox **forbids sending testnet tokens on-chain** for `OffRamp`. Including `"Successful"` in `customer.name` plus test phone `+2541111111111` auto-credits the crypto leg and triggers real signed webhooks (`order.processing` -> `order.settled`). Phone `+2540000000000` (or `"Failure"` in name) triggers `order.failed`, allowing end-to-end testing of Pesa402's `refund_offramp_claim`.
  - **In Production (3 options):** (1) Ask `compliance@elementpay.net` to enable `SOLANA` USDC in your partner catalog; (2) Use an **Operator Float** on Base USDC to pay ElementPay deposits while claiming the locked Solana USDC into `protocol_treasury_ata` via `operator_settle_offramp_claim` (rebalancing via Circle CCTP); or (3) Bridge per-batch via CCTP.
- **Vault Customer KYC (`pcus_*`):**
  - Production quotes require an approved `customer_id: "pcus_..."` via Hosted KYC (`POST /partner/kyc/sessions` -> `customer.approved` webhook). Sandbox deterministic test identities: `amina.clearwater@example.com` (`customer.approved`), `rashid.dangerfield@example.com` (`customer.rejected`). Deprecated inline `customer` objects work for rapid sandbox testing (`name: "Successful ..."`).
- **Exact Code Mapping into `api/src/payouts/`:**
  1. Add `'elementpay'` to `PAYOUT_PROVIDER` in `api/src/config.ts` alongside `ELEMENTPAY_BASE_URL`, `ELEMENTPAY_API_KEY`, `ELEMENTPAY_WEBHOOK_SECRET`, `ELEMENTPAY_REFUND_ADDRESS`, and `ELEMENTPAY_DEFAULT_CUSTOMER_ID`.
  2. Discover & cache `network_id` UUIDs dynamically from `GET /partner/catalog?country=KE&order_type=OffRamp` (never hardcode UUIDs across envs).
  3. **`quote()` (`POST /partner/orders/quote`):** Convert `amountUsdcBase` (`bigint`, 6 decimals) to decimal `crypto_amount` (`Number(amountUsdcBase) / 1e6`), map `+254`/`+256` -> `KE`/`UG`, return `quoteId`, `rate`, `localAmount` (`amounts.user_receives.amount`), `feeUsdcBase`, `expiresAt`.
  4. **`send()` (`POST /partner/orders/{quote_id}/accept`):** POST `{}` -> returns `order.order_id` (`YC-...`) for `payouts.provider_ref`. HTTP `410` means expired quote (re-quote already handled in `api/src/payouts/service.ts` lines 136–139); HTTP `409` on duplicate accept is idempotent.
  5. **`status()` (`GET /partner/orders/{order_id}`):** **Fix `api/src/payouts/service.ts` lines 150 & 167** to pass `p.provider_ref ?? p.idempotency_key` (currently passes `p.idempotency_key`).
  6. **Webhook route (`POST /webhooks/elementpay` in `api/src/server.ts`):** Capture raw request bytes *before* `express.json()`, verify `X-Webhook-Signature: t=<ts>,v1=<base64_hmac>` (HMAC-SHA256 over `${t}.${rawBody}` within a 5-minute window), dedupe via `X-Webhook-Id`, advance payout status (`order.settled` -> `delivered` -> `settleOffRampClaim`; `order.failed` / `order.refunded` -> `failed` -> `refundOfframpClaim`).

### Item 8 — Git Hygiene Before Pushing
- `.gitignore` already ignores `node_modules`, `.env`, `target`, `.anchor`, `test-ledger`, `*-keypair.json`, and `id.json`.
- Several newly created source directories/files (`Anchor.toml`, `Cargo.toml`, `Cargo.lock`, `programs/`, `clients/`, `scripts/`, `supabase/`, `infra/`, `docker-compose.kora.yml`, `tests-magicsvm/`, `api/src/chain/*`, `api/src/generated/*`, `api/src/payments/reconciler.ts`, `api/tests/*`) are currently untracked (`??`) in `git status` and should be staged and committed cleanly.

---

## 4. How to Build & Run All Tests

In non-login shells on this machine, prepend the toolchain paths first:
```bash
export PATH="/home/okelo/.nvm/versions/node/v24.10.0/bin:/home/okelo/.local/share/pnpm:$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
```

Verified passing test and build suite (all passed on the last run):
1. **Program unit tests (split math & commitments):**
   ```bash
   NO_DNA=1 cargo test -p pesa402 --lib -- --nocapture
   # Expect: 2 passed; 0 failed
   ```
2. **Anchor SBF build (`target/deploy/pesa402.so` & IDL):**
   ```bash
   NO_DNA=1 anchor build --ignore-keys
   # Expect: clean build, 0 stack-frame warnings
   ```
3. **Regenerate Codama TS client (after any IDL change):**
   ```bash
   node scripts/generate-clients.mjs
   ```
4. **MagicSVM PER integration tests (real L1 -> PER TEE confidentiality & cleanup):**
   ```bash
   NO_DNA=1 cargo +stable test --manifest-path tests-magicsvm/Cargo.toml -- --nocapture
   # Expect: 2 passed; 0 failed (gasless_privy_rule_and_per_confidentiality, end_to_end_l1_to_per_split_and_cleanup)
   ```
5. **Backend TypeScript check, API unit tests, and embedded Surfpool contract suite:**
   ```bash
   cd api && npm test
   # Expect: tsc --noEmit (0 errors), tests/auth-and-api.test.ts (4 passed), tests/surfpool-contract.test.ts (1 passed)
   ```

---

## 5. Hard-Won Technical Gotchas (Do NOT Regress These!)

1. **`ephemeral-rollups-sdk` `"spl"` feature breaks SBF:** Keep `features = ["anchor", "access-control"]` **only** in `programs/pesa402/Cargo.toml`. Enabling `"spl"` pulls `getrandom v0.3.4` into the SBF target and fails compilation. Ephemeral SPL CPIs intentionally use `ESPL_TOKEN_PROGRAM_ID` directly in `helpers.rs` / `distribute_l1.rs` / `distribute_per.rs`.
2. **Solana SBF 4 KB Stack Frame Limit:** Keep heavy `Account<'info, ...>` fields wrapped in `Box<...>` and preserve `UncheckedAccount` address constraints in `PublicDistributeL1` and `PayerPayInvoice` so `anchor build` stays at 0 stack-frame warnings and avoids `MagicSVM` frame-5 access violations.
3. **eSPL `DelegateEphemeralAta` payer must carry 0 data:** In `public_distribute_l1`, `accounts[0]` passed to `DelegateEphemeralAta` MUST be `ctx.accounts.payer` (a clean system wallet), **never** `shield_ticket` (which holds serialized `ShieldedSplitTicket` data and fails `Transfer: from must not carry data`).
4. **eSPL `UndelegateEphemeralAta` 5-vs-6 account compatibility:** Keep `magic_fee_vault: Option<UncheckedAccount<'info>>` in `PerDistributeShielded` so both 5-account eSPL (`MagicSVM 0.3.1`) and 6-account eSPL (`ephemeral-spl-token` with fee vault) succeed without conditional compilation.
5. **Codama `#[delegate]` PDA derivation bug:** Anchor's `#[delegate]` macro omits `seeds::program` in the IDL, causing Codama's `findDelegationRecord*` and `findDelegationMetadata*` helpers to derive against `PESA402_PROGRAM_ADDRESS` instead of `DELEGATION_PROGRAM_ADDRESS` (`DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh`). Always pass explicit PDAs from `deriveDlpRecord` / `deriveDlpMetadata` in `api/src/chain/per.ts` (already wired in `api/src/chain/solana.ts`).
6. **Codama ESM imports for NodeNext:** `scripts/generate-clients.mjs` MUST keep `{ importExtension: 'js' }` when calling `@codama/renderers-js`.
7. **`@solana/kit` 8 simulation errors:** `@solana/kit` wraps RPC simulation failures inside `err.cause.context.code` and `err.context.logs` while leaving top-level `err.message === 'Transaction simulation failed'`. Inspect both top-level and `cause.context` (see `isAlreadyDistributedError` in `api/src/chain/solana.ts`).
