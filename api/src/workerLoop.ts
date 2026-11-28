import { tick } from './payouts/service.js';
import { distributeTick } from './payments/distributor.js';

export function startWorker() {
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
  return () => clearInterval(timer);
}
