# Pesa402 API

Express + TypeScript. Run locally: copy .env.example to .env, fill the values, then `npm install` and `npm run dev`.
Deployed on Render (https://pesa402.onrender.com) from branch main, root directory api, start command `npm start`. Env vars live in Render.

Done: login, handle, destinations, rules, invoices, x402 pay route, distribution worker, simulated payouts.
The chain service (src/chain/mock.ts) and the x402 facilitator (src/x402/facilitator.ts) are MOCKS.
Swap the one line in src/chain/index.ts and src/x402/facilitator.ts when the real ones exist.
Tests: scripts/test-*.ts, run with `npx tsx scripts/<file>`.
Routes: see API.md.
