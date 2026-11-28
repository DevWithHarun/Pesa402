import { tick } from './payouts/service.js';

console.log('Payout worker started');
let running = false;
const timer = setInterval(async () => {
  if (running) return;
  running = true;
  try { await tick(); } catch (e) { console.error('tick failed', e); } finally { running = false; }
}, 3000);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { clearInterval(timer); process.exit(0); });
}
