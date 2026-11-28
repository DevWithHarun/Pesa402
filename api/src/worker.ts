import { tick } from './payouts/service.js';
import { distributeTick } from './payments/distributor.js';

console.log('Worker started: distribution and payouts');
let running = false;
const timer = setInterval(async () => {
  if (running) return;
  running = true;
  try {
    await distributeTick();
    await tick();
  } catch (e) {
    console.error('tick failed', e);
  } finally {
    running = false;
  }
}, 3000);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { clearInterval(timer); process.exit(0); });
}
