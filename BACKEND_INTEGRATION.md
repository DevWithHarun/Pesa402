# Pesa402 — Backend & Chain Integration Guide

> **Audience:** Backend and frontend teammates wiring **Pesa402** to the live **Solana Devnet + MagicBlock Private Ephemeral Rollup (PER)** smart contract, **Kora x402 v2** paymaster, **Privy v1 + SIWS** authentication, and **Supabase** database.
>
> For contract internals, build commands, and ElementPay off-ramp specs, also see [WALKTHROUGH.md](WALKTHROUGH.md) and [api/API.md](api/API.md).

---

## 1. What Changed in This Branch

- **On-Chain Anchor + MagicBlock PER Program (`programs/pesa402`):** Two-tier non-custodial splitting (`public_distribute_l1` + `OffRampClaim` escrow on Solana L1 -> `per_distribute_shielded` inside MagicBlock PER TEE, keeping private savings/shared wallets off L1).
- **Generated Codama Client (`api/src/generated/pesa402`):** Typed `@solana/kit` 8 instructions and account decoders generated from the Anchor IDL.
- **Real Chain & PER Integration (`api/src/chain/`):** `SolanaChain` (`solana.ts`, `per.ts`, `signers.ts`) replaces mock addresses/signatures when `CHAIN_MODE=devnet` (`MockChain` remains available under `CHAIN_MODE=mock`).
- **Kora x402 v2 Gasless Settlement (`api/src/x402/facilitator.ts`, `infra/kora/`):** Emits CAIP-2 `PAYMENT-REQUIRED` headers, rejects ALT/fee-payer drain attempts, and co-signs valid payer transactions via Kora (or local `invoice_creator` fallback when `KORA_FEE_PAYER` is unset).
- **Privy v1 + SIWS Auth (`api/src/auth.ts`, `api/src/middleware/requireAuth.ts`):** Accepts Privy ES256 access tokens directly or SIWS HS256 JWTs, pinning `recipients.wallet_pubkey` on initial `privy_did` link.
- **Workers & Reconciliation (`api/src/payments/`, `api/src/payouts/`):** Detects direct SPL transfers (`reconciler.ts`), reconciles uncertain x402 settlements, splits L1 -> PER (`distributor.ts`), runs fiat payouts (`service.ts`), and settles/refunds `OffRampClaim` PDAs on-chain.
- **Supabase Migration (`supabase/migrations/0001_pesa402_schema.sql`):** Adds contract-required columns and `claim_payment_batch` (`FOR UPDATE SKIP LOCKED`) locking.

---

## 2. Live Solana Devnet Addresses (Already Deployed & Initialized)

The contract and `GlobalConfig` are **already deployed and initialized on Solana Devnet**. You do **not** need to redeploy the program to connect the backend.

| Parameter | Devnet Value |
| :--- | :--- |
| **Cluster / RPC** | `https://rpc.magicblock.app/devnet` (fallback `https://api.devnet.solana.com`) |
| **CAIP-2 Network** | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` |
| **`PESA402_PROGRAM_ID`** | `44ZBxX51WD2hqdXnWBHna7QGJLQYEpUyvrb9mVdrAo1a` |
| **`GlobalConfig` PDA** | `23GdZaw7d8YLBz5d6AkjMeyx7P1hQbMdm9V7SZWf8m5u` |
| **GlobalConfig Init Tx** | `4x4xQpqafBamTzkZ32XQP4isebP8kW6a8a6pMRkEiGiKdFN99xbZKKa91daCNm6G9i1gikDByJe5Pm6S3xvvtbU2` |
| **`offramp_config_vault` ATA** | `4WdXbVf2basB2PMzbbMYMaH4dqbityjvXYu96nY8FAhm` |
| **`protocol_treasury_ata`** | `GUm4PUwEbx1eXGkZJR6PLbyaQSwW1sTePBhTqkvLsQy7` |
| **Devnet `USDC_MINT`** | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |
| **MagicBlock TEE URL** | `https://devnet-tee.magicblock.app` |
| **MagicBlock TEE Validator** | `MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo` |
| **MagicBlock Router URL** | `https://devnet-router.magicblock.app/` |
| **On-Chain Role: `admin`** | `53vVvj86jrdTxyyEUWovYL76e9c28Rnsp4YKHJq5Kv9J` |
| **On-Chain Role: `invoice_creator` & `rent_sponsor`** | `HU8MGyo1TD8BXZMSzcUs2k17rASVg7TfsgA5us59Ms3c` *(funded 0.05 SOL)* |
| **On-Chain Role: `crank_authority`** | `ErJaScV76Nrrn3vCV3zbtpCRoFDQmXzccgWCXJVGfm3g` *(funded 0.05 SOL)* |
| **On-Chain Role: `offramp_operator`** | `TTCh4FWpBsTU24BccFQN6aJoGrFAVjCgpZLo1Tjf9vi` *(funded 0.05 SOL)* |
| **Kora Fee Payer (`KORA_FEE_PAYER`)** | `8NYhiDmRVYptVpRwxuryFZ1DrLrtm7tMYo7j2xm33wDv` *(funded 0.05 SOL)* |

---

## 3. 5-Step Setup for Backend Integration

### Step 1 — Install Dependencies & Verify TypeScript (Node >= 20)
```bash
cd api
npm install
npm run typecheck
```

### Step 2 — Apply the Supabase Migration (Required!)
Apply [supabase/migrations/0001_pesa402_schema.sql](supabase/migrations/0001_pesa402_schema.sql) in the Supabase SQL Editor (or via `supabase db push`).

> **Why this is mandatory:** Even if you already had an older Supabase database, this migration adds required columns (`recipients.privy_did`, `destinations.wallet_address`, `rule_shares.position` / `is_shielded_residual`, `invoices.invoice_id_hex` / `onchain_status` / `offramp_claim_pda` / `shield_ticket_pda`, `payments.settle_status` / `lease_until`, `distributions.per_tx_signature` / `shielded_status`, `payouts.onchain_settled_sig` / `onchain_refund_sig`) and the `claim_payment_batch` RPC used by the distributor worker.

### Step 3 — Create `api/.env`
Copy the template:
```bash
cp api/.env.example api/.env
```
Fill in the core settings (validated on boot by [api/src/config.ts](api/src/config.ts)):

1. **Database & Crypto:**
   - `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`
   - `JWT_SECRET` (at least 32 random chars)
   - `ENCRYPTION_KEY` (64 hex chars for AES-256-GCM encryption of mobile-money phone numbers in `destinations.payout_msisdn_enc` — **keep this stable across deploys** so stored phone numbers stay decryptable!)
2. **Privy (for Social + Embedded Wallet Auth):**
   - `PRIVY_APP_ID`, `PRIVY_APP_SECRET` (optional `PRIVY_VERIFICATION_KEY` PEM override; otherwise JWKS is fetched from Privy automatically)
   - `SIWS_DOMAIN`, `SIWS_URI`, `PUBLIC_URL`, `CORS_ORIGINS`
3. **Chain Mode & Role Signers (3 Ways to Connect):**
   - **Option A — Local Offline/UI Dev (`CHAIN_MODE=mock`):** No Solana keys or Kora needed; `MockChain` simulates all chain actions.
   - **Option B — Live Devnet Using Deployed Keys (`CHAIN_MODE=devnet`):** Obtain the 4 Devnet secret values from the team's password manager / deployer out-of-band (never committed to git):
     - `KEYCHAIN_INVOICE_CREATOR_KEY`
     - `KEYCHAIN_CRANKER_KEY`
     - `KEYCHAIN_OFFRAMP_OPERATOR_KEY`
     - `KORA_PRIVATE_KEY` + `KORA_FEE_PAYER=8NYhiDmRVYptVpRwxuryFZ1DrLrtm7tMYo7j2xm33wDv` + `KORA_API_KEY`
     > **Important:** Do **not** leave `KEYCHAIN_*_KEY` empty when `CHAIN_MODE=devnet`. If empty, [api/src/chain/signers.ts](api/src/chain/signers.ts) generates random ephemeral keypairs on startup, which will fail on-chain `Unauthorized` checks against `GlobalConfig`.
   - **Option C — Rotate to Privy Server Wallets / New Team Keys:** Set `KEYCHAIN_BACKEND=privy` with `KEYCHAIN_INVOICE_CREATOR_WALLET_ID`, `KEYCHAIN_CRANKER_WALLET_ID`, `KEYCHAIN_OFFRAMP_OPERATOR_WALLET_ID`, and ask the contract `admin` (`53vVvj86jrdTxyyEUWovYL76e9c28Rnsp4YKHJq5Kv9J`) to call `admin_update_global` with the new public keys (no contract redeploy needed).

### Step 4 — Start Kora x402 Paymaster (for Gasless Devnet Payments)
From the repository root (with `api/.env` populated):
```bash
set -a && source api/.env && set +a
docker compose -f docker-compose.kora.yml up -d
```
Kora listens on `http://127.0.0.1:8080` (`KORA_RPC_URL`). Look at [infra/kora/kora.toml](infra/kora/kora.toml) for allowed programs, Devnet USDC mint, and `fee_payer_policy` rules.

*(Note for quick local Devnet tests without Docker: if you leave `KORA_FEE_PAYER` empty in `api/.env`, [api/src/x402/facilitator.ts](api/src/x402/facilitator.ts) falls back to using `invoice_creator` as the local fee-payer signer.)*

### Step 5 — Start the API & Background Workers
- **Combined API + Worker (single process for dev/staging):**
  ```bash
  cd api && RUN_WORKER=true npm run dev
  ```
- **Separated Processes (recommended for production/multi-replica):**
  ```bash
  # Process 1: HTTP API
  cd api && RUN_WORKER=false npm start

  # Process 2: Reconciler + Distributor + Payout Worker
  cd api && npm run worker
  ```
Verify health: `GET http://localhost:3001/health` and `GET http://localhost:3001/health/db`.

---

## 4. How the Backend & Frontend Flows Work

Full Zod schemas and TypeScript types live in [api/src/contract.ts](api/src/contract.ts), and the concise route table is in [api/API.md](api/API.md).

### A. Authentication (`Authorization: Bearer <token>`)
1. **Privy Social / Embedded Wallet (Recommended for Web UI):**
   - Frontend authenticates the user via `@privy-io/react-auth` (with Solana wallet creation enabled) and calls `getAccessToken()`.
   - Send `Authorization: Bearer <privyAccessToken>` on all protected routes.
   - [api/src/middleware/requireAuth.ts](api/src/middleware/requireAuth.ts) verifies the ES256 token via Privy JWKS, fetches the linked Solana wallet, and upserts `recipients` (pinning `wallet_pubkey` on initial link).
2. **Sign-In With Solana / SIWS (Phantom / Solflare / CLI):**
   - `POST /auth/nonce` (`{ wallet }`) -> returns `{ nonce, message }`.
   - Wallet signs `message` (`signMessage`), sends base58 signature to `POST /auth/verify` (`{ wallet, nonce, signature }`) -> returns `{ token, recipient }` (7-day HS256 JWT).
3. **Profile & Handle:**
   - `GET /me` -> `{ id, wallet, handle, privyDid }`
   - `PUT /me/handle` (`{ handle }`) -> required before creating invoices.

### B. Destinations (`GET /destinations`, `POST /destinations`)
- **`mobile_money`:** Send `{ kind: "mobile_money", label, payoutMsisdn: "+2547..." }`. Phone number is encrypted with AES-256-GCM at rest. At most **1** `mobile_money` destination may appear in a split rule.
- **`savings` or `shared`:** Send `{ kind: "savings" | "shared", label, walletAddress }`. Backend derives and stores the owner's canonical USDC ATA (`tokenAccount`). Maximum 10 destinations per user, max 5 shares per rule.

### C. Registering a Split Rule (`POST /rules/prepare` -> Client Sign -> `POST /rules/confirm`)
1. Client sends `POST /rules/prepare` with `{ shares: [{ destinationId, bps, isResidual }] }` (`bps` must sum to `10000`; exactly 1 `isResidual: true`; max 5 shares).
2. API returns `{ ruleVersion, unsignedTx, baseUnsignedTx, perUnsignedTx, teeValidator, saltHex, commitmentHex }`:
   - `baseUnsignedTx` creates the public `RuleHeader` and delegates `PrivateRuleConfig` to MagicBlock PER. It is **already partially signed by `invoice_creator` as fee payer** (user wallet needs **0 SOL**).
   - **Client signs `baseUnsignedTx`**, broadcasts it to `SOLANA_RPC_URL` (`https://rpc.magicblock.app/devnet`), waits for confirmation, and gets `signature`.
   - If `perUnsignedTx` is non-null (the rule includes `savings` or `shared` shares):
     1. Wait until router `https://devnet-router.magicblock.app/` `getDelegationStatus` reports `privateRule` is delegated (`isDelegated: true`).
     2. Authenticate user wallet with MagicBlock TEE (`GET https://devnet-tee.magicblock.app/auth/challenge?pubkey=<wallet>` -> `signMessage` -> `POST /auth/login` -> `token`).
     3. Client signs `perUnsignedTx`, submits it to `https://devnet-tee.magicblock.app?token=<jwt>`, and gets `perSignature`.
3. Client calls `POST /rules/confirm` with `{ ruleVersion, signature, perSignature }`. API verifies the on-chain `RuleHeader` commitment and activates the rule.

### D. Creating & Paying an Invoice (x402 v2 Flow)
1. **Create Invoice (`POST /invoices`):** `{ amountBase, memo, expiresInSeconds }` -> derives PDAs off-chain (`onchainStatus: "lazy"`, **0 SOL spent** upfront), returns `{ id, link, onchainPda, vaultAta, ruleVersion, expiresAt }`.
2. **Fetch Payment Terms (`GET /pay/:handle/:invoiceId` without payment header):**
   - Lazily materializes the `Invoice` + `vaultAta` on-chain (`creator_ensure_invoice`).
   - Returns **HTTP `402 Payment Required`** with JSON `accepts[0]` and base64 `PAYMENT-REQUIRED` header (`{ x402Version: 2, accepts: [requirements] }`), including `extra.feePayer` and `extra.vaultAta`.
3. **Settle Payment (`GET /pay/:handle/:invoiceId` with `PAYMENT-SIGNATURE` or `X-PAYMENT` header):**
   - Payer constructs a v0 transaction (`feePayer = extra.feePayer`, **no** address lookup tables, **single** SPL `TransferChecked` to `extra.vaultAta` or `payer_pay_invoice`, and `feePayer` must **not** be in instruction accounts), signs as the USDC token authority (needs **0 SOL**), and sends `{ x402Version: 2, scheme: "exact", network, payload: { transaction: base64WireTx } }` base64-encoded in `PAYMENT-SIGNATURE` (or `X-PAYMENT`).
   - Facilitator validates, simulates, co-signs via Kora, broadcasts to Devnet, and returns `200 OK` + `PAYMENT-RESPONSE` header + `{ ok: true, invoiceId, transaction, receiptUrl }`.
   - *(Direct SPL transfers to `vaultAta` bypassing `/pay` are also picked up automatically by `reconciler.ts`.)*

### E. Automated Worker Pipeline & Receipts
Once paid, the worker loop (`api/src/workerLoop.ts`) automatically executes:
1. **`reconcileTick()` (`api/src/payments/reconciler.ts`):** Resolves `settle_unknown` transactions and sweeps direct vault deposits.
2. **`distributeBatch()` (`api/src/payments/distributor.ts`):** Claims settled payments (`claim_payment_batch`), runs `public_distribute_l1` on Solana L1, runs `per_distribute_shielded` inside MagicBlock PER TEE, closes `ShieldedSplitTicket`, and creates `payouts` rows for any `mobile_money` share after L1 `finalized`.
3. **`payouts.tick()` (`api/src/payouts/service.ts`):** Quotes -> sends -> polls fiat off-ramp payout; on `delivered`, triggers on-chain `operator_settle_offramp_claim` + `close_invoice`; on `failed`/`expired`, triggers `refund_offramp_claim` to return USDC to the freelancer's ATA.
4. **Receipts:**
   - **Public (`GET /invoices/:id/receipt`):** Safe to share publicly; redacts `savings`/`shared` wallet labels and amounts into `{ shielded: { totalAmountBase, status } }`.
   - **Owner (`GET /invoices/:id/private-receipt`):** Authenticated; returns full per-destination breakdown + L1/PER/off-ramp tx signatures.

---

## 5. Next Integrations (Payout Provider & Frontend)

- **Real Off-Ramp Provider (e.g., ElementPay):** Implement the `PayoutProvider` interface in [api/src/payouts/types.ts](api/src/payouts/types.ts) and register it in `getProvider()` inside [api/src/payouts/service.ts](api/src/payouts/service.ts). ElementPay is purely off-chain and requires **zero smart contract changes** — full ElementPay Sandbox/Live endpoint notes, KYC (`pcus_*`), webhook signature verification (`X-Webhook-Signature`), and the `provider_ref` status tweak are already documented in [WALKTHROUGH.md](WALKTHROUGH.md) Section 3 (Item 7).
- **Frontend (`web/`):** Currently untouched Vite + React 19 boilerplate ready to integrate `@privy-io/react-auth`, Solana wallet transaction signing (`@solana/kit`), and the endpoints above.

---

## 6. Local Verification (No External Credentials Required)

```bash
cd api
npm test
```
Runs `tsc --noEmit` (0 errors), `tests/auth-and-api.test.ts` (Privy auth, SIWS, redacted receipts, ambiguous settlement recovery), and `tests/surfpool-contract.test.ts` (embedded Surfpool Devnet contract simulation).
