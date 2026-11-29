/**
 * Pay a Pesa402 invoice over x402 on Solana Devnet, the way an AI agent or x402 client does.
 *
 *   npx tsx scripts/x402-pay.ts <checkout-url> <payer-keypair.json>
 *
 * <checkout-url>: the invoice's frontend or API link, e.g. https://pesa402-web.vercel.app/pay/@amina/<id>
 * <payer-keypair.json>: a Devnet wallet (64-byte secret key array, solana-keygen format) holding
 *   Devnet USDC. It needs no SOL: the fee payer named in the payment terms pays the network fee.
 *
 * Steps: GET /pay -> HTTP 402 terms; build one SPL TransferChecked to extra.vaultAta with the fee
 * payer from extra.feePayer; sign as the token owner; retry GET /pay with PAYMENT-SIGNATURE.
 */
import fs from 'node:fs';
import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  partiallySignTransactionMessageWithSigners,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit';
import { findAssociatedTokenPda, getTransferCheckedInstruction, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';

const API = (process.env.PESA402_API ?? 'https://pesa402-api.vercel.app').replace(/\/$/, '');
const RPC = process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com';

async function main() {
  const [link, keyPath] = process.argv.slice(2);
  if (!link || !keyPath) throw new Error('Usage: npx tsx scripts/x402-pay.ts <checkout-url> <payer-keypair.json>');
  const path = new URL(link).pathname; // /pay/@handle/<invoiceId>
  if (!/^\/pay\/@[^/]+\/[^/]+$/.test(path)) throw new Error('Expected a /pay/@handle/<invoiceId> link');
  const payUrl = `${API}${path}`;

  const payer = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, 'utf8'))));
  console.log('Payer wallet:', payer.address);

  // 1. Payment terms
  const termsRes = await fetch(payUrl);
  if (termsRes.status !== 402) throw new Error(`Expected HTTP 402, got ${termsRes.status}: ${await termsRes.text()}`);
  const terms = (await termsRes.json()) as { accepts: any[] };
  const req = terms.accepts[0];
  const amount = BigInt(req.maxAmountRequired);
  console.log(`Invoice asks for ${Number(amount) / 1e6} USDC on ${req.network}`);

  // 2. One TransferChecked from the payer's USDC account to the invoice vault
  const mint = address(req.asset);
  const [source] = await findAssociatedTokenPda({ owner: payer.address, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const rpc = createSolanaRpc(RPC);
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const transfer = getTransferCheckedInstruction({
    source,
    mint,
    destination: address(req.extra.vaultAta),
    authority: payer,
    amount,
    decimals: 6,
  });
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(createNoopSigner(address(req.extra.feePayer)), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions([transfer], m),
  );
  const signed = await partiallySignTransactionMessageWithSigners(message);
  const header = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      scheme: 'exact',
      network: req.network,
      payload: { transaction: getBase64EncodedWireTransaction(signed) },
    }),
  ).toString('base64');

  // 3. Settle: the API co-signs as fee payer, broadcasts and records the payment
  const payRes = await fetch(payUrl, { headers: { 'PAYMENT-SIGNATURE': header } });
  const body = (await payRes.json()) as any;
  if (!payRes.ok) throw new Error(`Payment rejected (${payRes.status}): ${JSON.stringify(body)}`);
  console.log('Paid. Devnet transaction:', body.transaction);
  console.log(`Explorer: https://explorer.solana.com/tx/${body.transaction}?cluster=devnet`);
  console.log('Receipt:', link.replace(/\/pay\/@[^/]+\//, '/receipt/'));
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
