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

- Protected routes accept `Authorization: Bearer <token>` with **either** a Privy ES256 access token **or** an HS256 JWT from `POST /auth/verify`.
- Shared Zod schemas and inferred TypeScript types live in [src/contract.ts](src/contract.ts). Import **types only** (`import type { ... }`) from frontend apps rather than bundling Zod runtime validators if undesired.
- Chain backend switches via `CHAIN_MODE`: `devnet` uses real Solana L1 + MagicBlock PER (`SolanaChain`) and Kora (`KoraX402Facilitator`); `mock` uses in-memory `MockChain`.
