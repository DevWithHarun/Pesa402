# Pesa402 API Reference

All amounts are USDC base units as decimal strings (`10` USDC = `"10000000"`, 6 decimals). Errors use `{ error: { code, message } }`.  
Full setup, Devnet contract addresses, Kora gasless x402 flow, and client signing walkthrough live in [../BACKEND_INTEGRATION.md](../BACKEND_INTEGRATION.md).

| Method | Path | Auth | Body / Headers | Returns |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | — | `{ ok, service, provider }` |
| `GET` | `/health/db` | Public | — | `{ ok }` |
| `POST` | `/auth/nonce` | Public | `{ wallet }` | `{ nonce, message }` |
| `POST` | `/auth/verify` | Public | `{ wallet, nonce, signature }` | `{ token, recipient }` |
| `GET` | `/me` | Bearer (Privy or JWT) | — | `{ id, wallet, handle, privyDid }` |
| `PUT` | `/me/handle` | Bearer | `{ handle }` | `{ id, wallet, handle, privyDid }` |
| `GET` | `/destinations` | Bearer | — | `DestinationResponse[]` |
| `POST` | `/destinations` | Bearer | `CreateDestinationRequest` | `DestinationResponse` |
| `POST` | `/rules/prepare` | Bearer | `{ shares }` (sum `= 10000`, 1 residual, max 5) | `PrepareRuleResponse` (`baseUnsignedTx`, `perUnsignedTx`, `commitmentHex`, ...) |
| `POST` | `/rules/confirm` | Bearer | `{ ruleVersion, signature, perSignature? }` | `{ ok, ruleVersion, perConfigured }` |
| `GET` | `/rules/current` | Bearer | — | Active split rule & ordered shares |
| `POST` | `/invoices` | Bearer | `CreateInvoiceRequest` | `InvoiceResponse` (`link`, `onchainPda`, `vaultAta`, ...) |
| `GET` | `/invoices` | Bearer | — | `InvoiceResponse[]` |
| `GET` | `/pay/:handle/:invoiceId` | Public (x402 v2) | `PAYMENT-SIGNATURE` or `X-PAYMENT` header | `402` (`PAYMENT-REQUIRED` + `accepts[0]`), or `200` (`PAYMENT-RESPONSE` + `{ ok, invoiceId, transaction, receiptUrl }`) |
| `GET` | `/invoices/:id/receipt` | Public | — | `ReceiptResponse` (private splits redacted) |
| `GET` | `/invoices/:id/private-receipt` | Bearer (Owner) | — | `PrivateReceiptResponse` (full breakdown + PER/off-ramp sigs) |

## Auth & Types

Login: POST /auth/nonce returns { nonce, message }. The wallet signs the exact message text with signMessage. Send the signature base58-encoded to POST /auth/verify with wallet and nonce. Then send Authorization: Bearer <token> on later calls.

Rules: GET /rules/current, POST /rules/prepare, POST /rules/confirm. Invoices: GET /invoices, POST /invoices. Public: GET /invoices/:id/receipt. NOTE: until the program is ready the chain layer is a MOCK, so addresses and signatures are fake.

Pay: GET /pay/@handle/:invoiceId returns HTTP 402 with payment terms (accepts[0]). Pay by sending the X-PAYMENT header, then GET the receipt. Facilitator and chain are MOCKS for now.

Receipts: GET /invoices/:id/receipt is public and shows only invoiceId, invoiceStatus, amountBase and signature. GET /invoices/:id/receipt/full needs the login token and shows the split and payout status. The split is still visible on-chain in an explorer, so say "not shown to the payer", not "private".

Agents: PUT /me/agent-settings { accepts, maxBase } (login required) lets a recipient accept agent payments. POST /agent/invoices { handle, amountBase, memo } with header x-agent-key creates an invoice, capped by the lower of the key's limit and the recipient's limit. Then the agent pays the returned link over x402.
- Protected routes accept `Authorization: Bearer <token>` with **either** a Privy ES256 access token **or** an HS256 JWT from `POST /auth/verify`.
- Shared Zod schemas and inferred TypeScript types live in [src/contract.ts](src/contract.ts). Import **types only** (`import type { ... }`) from frontend apps rather than bundling Zod runtime validators if undesired.
- Chain backend switches via `CHAIN_MODE`: `devnet` uses real Solana L1 + MagicBlock PER (`SolanaChain`) and Kora (`KoraX402Facilitator`); `mock` uses in-memory `MockChain`.
