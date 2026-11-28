# Pesa402 API (draft contract)

All amounts are USDC base units as text (10 USDC = "10000000"). Errors: { error: { code, message } }.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | /health | none | { ok } |
| POST | /auth/nonce | { wallet } | { nonce, message } |
| POST | /auth/verify | { wallet, nonce, signature } | { token, recipient } |
| GET | /destinations | none | DestinationResponse[] |
| POST | /destinations | CreateDestinationRequest | DestinationResponse |
| POST | /rules/prepare | { shares } | { ruleVersion, unsignedTx } |
| POST | /rules/confirm | { ruleVersion, signature } | { ok } |
| POST | /invoices | CreateInvoiceRequest | InvoiceResponse |
| GET | /pay/:handle/:invoiceId | none | HTTP 402 payment terms, or 200 after payment |
| GET | /invoices/:id/receipt | none | ReceiptResponse |

All routes except /health, /auth/* and /pay/* need the header: Authorization: Bearer <token>
Types live in api/src/contract.ts. Import types only, never the zod values, from the web app.

Login: POST /auth/nonce returns { nonce, message }. The wallet signs the exact message text with signMessage. Send the signature base58-encoded to POST /auth/verify with wallet and nonce. Then send Authorization: Bearer <token> on later calls.

Rules: GET /rules/current, POST /rules/prepare, POST /rules/confirm. Invoices: GET /invoices, POST /invoices. Public: GET /invoices/:id/receipt. NOTE: until the program is ready the chain layer is a MOCK, so addresses and signatures are fake.

Pay: GET /pay/@handle/:invoiceId returns HTTP 402 with payment terms (accepts[0]). Pay by sending the X-PAYMENT header, then GET the receipt. Facilitator and chain are MOCKS for now.

Receipts: GET /invoices/:id/receipt is public and shows only invoiceId, invoiceStatus, amountBase and signature. GET /invoices/:id/receipt/full needs the login token and shows the split and payout status. The split is still visible on-chain in an explorer, so say "not shown to the payer", not "private".

Agents: PUT /me/agent-settings { accepts, maxBase } (login required) lets a recipient accept agent payments. POST /agent/invoices { handle, amountBase, memo } with header x-agent-key creates an invoice, capped by the lower of the key's limit and the recipient's limit. Then the agent pays the returned link over x402.
