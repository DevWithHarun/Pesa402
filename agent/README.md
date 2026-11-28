# Pesa402 agent tool (MCP server)

Tools: pay_human(handle, amount_usdc, memo), get_receipt(invoice_id).
Env: PESA402_API_URL, PESA402_AGENT_KEY (issue with api/scripts/create-agent-key.ts),
AGENT_MAX_PER_PAYMENT_USDC (default 5), AGENT_MAX_PER_DAY_USDC (default 20).
The payer is a MOCK and only pays mock invoices. Real Solana payments come after the program and the real x402 facilitator exist.
Test: npx @modelcontextprotocol/inspector npx tsx src/server.ts
