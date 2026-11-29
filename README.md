PESA402
================================================================================
Programmable USDC-to-Mobile-Money Payment Splits on Solana for the Agent Economy

Pesa402 is the last-mile payment infrastructure connecting autonomous AI agents
and global clients to real-world mobile money rails across East Africa. A
recipient registers an immutable, versioned split rule on Solana once; every
incoming x402 USDC payment is automatically locked to that rule, split
privately and atomically on-chain, and disbursed directly to local mobile
money (M-Pesa / MoMo), personal USDC savings, and family or group wallets.

Core Promise:
Set your split once. Every payment follows it—and nobody, including Pesa402,
can redirect an outstanding payment without your wallet signature.


THE PROBLEM
================================================================================
1. Agentic Payments Stop at the Wallet Edge
   AI agents and global clients increasingly pay in USDC over HTTP 402 (x402),
   yet freelancers and merchants in Nairobi, Mombasa, and Kampala run daily
   life on mobile money (M-Pesa and MTN/Airtel MoMo).

2. Manual Off-Ramping Leaks Time, Fees, and Discipline
   Today, receiving USDC means manually finding a peer buyer, comparing FX
   rates, cashing out to mobile money, and manually transferring portions into
   savings or family support—losing margin and consistency on every invoice.

3. Public Blockchains Expose Personal Split Allocations
   Broadcasting exact savings ratios, family transfers, and payout habits on a
   public ledger leaks sensitive personal finance data to every payer.


THE SOLUTION: HOW PESA402 WORKS
================================================================================
Pesa402 combines the open HTTP 402 (x402) payment standard, Anchor smart
contracts on Solana, MagicBlock Private Ephemeral Rollups (PER), and an
idempotent mobile-money payout worker:

Step 1 — Register a Versioned Split Rule (register_rule)
  A recipient configures destinations (mobile money, personal USDC savings, or
  shared/chama wallets) totaling 10,000 basis points (100.00%) with exactly one
  residual destination to absorb integer rounding dust. Private allocation
  details are shielded via MagicBlock PER, while the rule header and commitment
  hash anchor on Solana L1. Updating a rule creates a new version without
  altering open invoices.

Step 2 — Issue a Standard x402 Invoice (create_invoice)
  The recipient—or an autonomous AI agent calling the pay_human MCP tool—
  creates an invoice bound to the active rule version, USDC mint, and exact
  base-unit amount. The program derives a deterministic Invoice PDA and its
  associated token account (Vault ATA).

Step 3 — Pay Over HTTP 402 (GET /pay/:handle/:invoiceId)
  Any human payer or stock x402 client requests the invoice URL and receives
  HTTP 402 Payment Required with standard payment requirements naming the
  Invoice PDA as payTo. The client settles with a standard SPL USDC transfer—no
  custom contract code required on the payer side.

Step 4 — Atomic, Permissionless Distribution (distribute)
  Once funded, anyone (including the background watcher) can trigger
  distribute. The program verifies the vault balance, executes checked u128
  share math via transfer_checked, routes rounding dust to the residual
  account, settles off-ramp and shielded shares, and marks the invoice Paid in
  one atomic transaction.

Step 5 — Idempotent Mobile-Money Disbursement
  After on-chain finality, the payout worker quotes, submits, and tracks local
  currency disbursements (KES / UGX via M-Pesa or MoMo) using deterministic
  SHA-256 idempotency keys and deduplicated provider webhooks. Public receipts
  display the settlement proof while redacting private destination splits.


SYSTEM ARCHITECTURE
================================================================================

  +-----------------------+          +-----------------------------------+
  |  AI Agent (MCP /      |  HTTP    |  Express API & x402 Server (api/)  |
  |  x402 Fetch Client)   +--------->+  - GET /pay/:handle/:invoiceId    |
  |  or Human Payer (Web) |  402 /   |  - /auth, /destinations, /rules   |
  +-----------------------+  USDC    |  - /invoices, /receipts, /webhooks|
                                     +--------+-----------------+--------+
                                              |                 |
                        Unsigned / Relayed    |                 | Encrypted
                        Transactions (Kora)   v                 v Metadata & State
                                     +----------------+ +----------------+
                                     | Solana +       | | Supabase       |
                                     | MagicBlock PER | | Postgres + RLS |
                                     | (programs/)    | | (supabase/)    |
                                     +-------+--------+ +-------+--------+
                                             |                  |
                                             | Finality Events  |
                                             v                  v
                                     +-----------------------------------+
                                     |  Settlement & Payout Worker       |
                                     |  - Watches funded vault ATAs      |
                                     |  - Triggers permissionless        |
                                     |    distribute()                   |
                                     |  - Runs PayoutProvider adapter    |
                                     |    (Simulated / Flutterwave /     |
                                     |     Paystack / Eversend)          |
                                     +-----------------------------------+


SECURITY & TRUST GUARANTEES
================================================================================
- Immutable Invoice Binding: Every invoice snapshots its rule version, USDC
  mint, and destination commitments at creation. Later rule edits never affect
  in-flight invoices.
- Non-Custodial Vault Isolation: Vault funds can only move via distribute() to
  the rule's bound destinations or via cancel_invoice() back to an
  owner-controlled account. No Pesa402 admin key can redirect funds.
- Permissionless Execution, Bounded Outcome: Anyone can invoke distribute(),
  preventing liveness bottlenecks while strictly enforcing on-chain split math.
- Delegated Invoice Authority: A scoped invoice_authority key allows AI agents
  to generate invoices via pay_human without holding permission to alter rules
  or destinations.
- Shielded Privacy & Off-Chain PII: Phone numbers and payout details never
  touch the blockchain (encrypted at rest in Supabase), and per-destination
  split ratios are protected via MagicBlock Private Ephemeral Rollups.
- Strict Payout Idempotency: Unique database constraints on (invoice_id,
  destination_id), SHA-256 idempotency references, forward-only state
  machines, and webhook event deduplication eliminate double payouts.


COMPLETE TECHNOLOGY STACK
================================================================================
Smart Contracts & Rollup Layer (programs/, clients/, tests-magicsvm/)
  - Language & Framework: Rust, Anchor Framework, Solana SPL Token
  - Privacy & Execution: MagicBlock Private Ephemeral Rollups (PER / TEE)
  - Relayer & Gas Abstraction: Kora gasless fee-payer relayer (docker-compose.kora.yml)
  - Generated Bindings: TypeScript & Rust program clients (clients/, api/src/generated/)

Backend API & Settlement Worker (api/)
  - Runtime & Server: Node.js, Express, TypeScript, Zod schema validation
  - Solana & x402 Protocol: @solana/kit, @x402/core, @x402/express, @x402/svm
  - Payout Engine: Pluggable PayoutProvider interface supporting Simulated
    (clearly labeled), Flutterwave, Paystack, and Eversend mobile-money corridors

Frontend Application (web/)
  - Framework & Build: React, TypeScript, Vite
  - Authentication & Wallets: Privy Auth (@privy-io/react-auth) + Solana wallet signing
  - Screens: Recipient onboarding, mobile-money destination cards, visual split
    editor, invoice generator with QR codes, public checkout, and private vs.
    public receipts

AI Agent & MCP Integration (agent/)
  - Protocol & SDK: Model Context Protocol (@modelcontextprotocol/sdk), TypeScript
  - Autonomous Payment Client: Stock x402 fetch client (@x402/fetch)
  - Tools Exposed:
      1. pay_human — Resolves a recipient handle, requests an invoice,
         inspects HTTP 402 payment terms, enforces per-transaction and daily
         USDC spending caps, settles over x402, and returns proof of payment.
      2. get_receipt — Polls on-chain distribution finality and off-chain
         mobile-money payout status.

Database & Infrastructure (supabase/, infra/, scripts/)
  - Database: Supabase PostgreSQL with Row-Level Security (RLS) across
    recipients, destinations, rules, rule_shares, invoices, payments,
    distributions, payouts, and provider_events
  - Automation & Verification: End-to-end Devnet deployment and smoke-test
    scripts (scripts/, WALKTHROUGH.md, BACKEND_INTEGRATION.md)


REPOSITORY STRUCTURE
================================================================================
Pesa402/
  programs/                 Anchor/Rust Solana program (rules, vaults, atomic distribute)
  clients/                  Generated TypeScript/Rust clients for on-chain instructions
  tests-magicsvm/           Anchor & MagicBlock PER integration and tamper-resistance tests
  api/                      Express x402 server, REST API, chain service, and payout worker
    src/chain/              Solana RPC, transaction builders, and PER commitment service
    src/generated/          Generated program bindings consumed by the API and worker
    src/payments/           Invoice lifecycle and vault verification logic
    src/payouts/            Idempotent PayoutProvider adapters and webhook processors
    src/x402/               HTTP 402 negotiation, facilitator verification, and settlement
  web/                      Vite + React + TypeScript frontend (dashboard, checkout, receipts)
  agent/                    MCP server and reference autonomous x402 payer agent
  supabase/                 PostgreSQL schema migrations and RLS policies
  infra/                    Deployment and environment infrastructure manifests
  scripts/                  Devnet initialization, minting, and end-to-end test scripts
  docker-compose.kora.yml   Local Kora fee-payer relayer service configuration
  BACKEND_INTEGRATION.md    Detailed guide to chain wiring and backend integration
  WALKTHROUGH.md            Step-by-step verification and demo walkthrough


API & AGENT INTERFACE SUMMARY
================================================================================
Authentication & Profile
  POST   /auth/nonce                 Request Sign-In-With-Solana / Privy nonce
  POST   /auth/verify                Verify signature and issue session token
  PUT    /me/handle                  Claim unique @handle for payment links

Destinations & Split Rules
  GET    /destinations               List recipient's verified destinations
  POST   /destinations               Add mobile money, savings, or shared destination
  GET    /rules/current              Fetch active split rule version and shares
  POST   /rules/prepare              Validate 10,000 bps total and build unsigned txs
  POST   /rules/confirm              Record confirmed L1 + PER rule signatures

Invoices, x402 Checkout & Receipts
  POST   /invoices                   Create invoice via owner or invoice_authority
  GET    /invoices                   List recipient invoices and live statuses
  GET    /pay/:handle/:invoiceId     HTTP 402 payment terms (402) or settlement (200)
  GET    /invoices/:id/receipt       Public redacted receipt or full owner breakdown
  POST   /webhooks/:provider         Signature-verified, idempotent payout callbacks

MCP Agent Tools
  pay_human(handle, amount_usdc, memo)   End-to-end autonomous agent payment with caps
  get_receipt(invoice_id)                Fetch settlement signature and payout status


LOCAL SETUP & QUICKSTART
================================================================================
Prerequisites
  - Node.js v20+ and npm
  - Rust, Solana CLI, and Anchor CLI (for building/testing programs/)
  - Supabase project with migrations applied from supabase/

1. Configure Environment Variables
   Copy the example templates and populate your Devnet RPC, keys, and Supabase URL:
     cp api/.env.example api/.env
     cp web/.env.example web/.env

   Core Backend Variables (api/.env):
     SOLANA_RPC_URL            Solana Devnet or Mainnet RPC endpoint
     FEE_PAYER_SECRET          Gasless relayer keypair secret (server-only)
     INVOICE_AUTHORITY_SECRET  Scoped delegate keypair for automated invoice creation
     USDC_MINT                 Circle Devnet or Mainnet USDC SPL mint address
     SUPABASE_URL              Supabase project URL
     SUPABASE_SERVICE_KEY      Supabase service role key
     PAYOUT_PROVIDER           simulated (default) | flutterwave | paystack | eversend
     X402_FACILITATOR_URL      x402 facilitator endpoint for verify & settle

   Core Frontend Variables (web/.env):
     VITE_API_URL              Backend API base URL (e.g. http://localhost:3001)
     VITE_PRIVY_APP_ID         Privy application ID for wallet & social login

2. Build & Test the Solana Program
     anchor build
     anchor test

3. Start the Backend API & Payout Worker
     cd api
     npm install
     npm run dev

4. Start the Frontend Dashboard & Checkout
     cd web
     npm install
     npm run dev

5. Run the AI Agent MCP Server
     cd agent
     npm install
     npx tsx src/index.ts


END-TO-END DEMO FLOW (UNDER 3 MINUTES)
================================================================================
1. Recipient Setup: Sign in with Privy / Solana wallet, add an M-Pesa mobile
   money number and a USDC savings wallet, set a 70% / 20% / 10% split rule,
   and sign register_rule on-chain.
2. Autonomous Agent Payment: An AI agent calls pay_human("@amina", 10, "Design
   sprint milestone"), reads the HTTP 402 response, validates its spending
   limit, and pays 10 Devnet USDC to the invoice vault.
3. Atomic Split & Payout: The worker detects vault finality, executes
   distribute() (sending 7, 2, and 1 USDC per the rule), and initiates the
   mobile-money payout—updating the live receipt from payment confirmed to
   payout delivered.
4. Tamper Resistance: Attempting to pass a wrong mint, substitute a destination
   account, or call distribute() twice is rejected on-chain by the Anchor
   program.

For deeper technical details, consult BACKEND_INTEGRATION.md and WALKTHROUGH.md
in the repository root.
