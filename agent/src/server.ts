import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { payHuman, getReceipt } from './core.js';

const server = new McpServer({ name: 'pesa402-mcp-server', version: '0.1.0' });

const ok = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }],
});

server.registerTool(
  'pay_human',
  {
    title: 'Pay a freelancer',
    description:
      'Pay a freelancer in USDC by their Pesa402 handle. Creates an invoice and pays it within the spending limits. This moves money, so confirm with the user first.',
    inputSchema: {
      handle: z.string().regex(/^@?[a-z0-9_]{3,24}$/),
      amount_usdc: z.string().regex(/^\d{1,9}(\.\d{1,6})?$/),
      memo: z.string().max(140).optional(),
    },
  },
  async ({ handle, amount_usdc, memo }) => {
    try { return ok(await payHuman({ handle, amountUsdc: amount_usdc, memo })); }
    catch (e) { return fail(e); }
  },
);

server.registerTool(
  'get_receipt',
  {
    title: 'Get a payment receipt',
    description: 'Public receipt for an invoice: amount, status and transaction signature.',
    inputSchema: { invoice_id: z.string().uuid() },
  },
  async ({ invoice_id }) => {
    try { return ok(await getReceipt(invoice_id)); }
    catch (e) { return fail(e); }
  },
);

await server.connect(new StdioServerTransport());
console.error('pesa402 MCP server running on stdio'); // stdout is reserved for the protocol
