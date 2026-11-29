import { distributeTick } from './payments/distributor.js';
import { reconcileTick } from './payments/reconciler.js';
import { tick as payoutTick } from './payouts/service.js';

// One pass of the payment worker: reconcile settlements and direct vault deposits, distribute
// settled payments on-chain, then advance payouts. Used where no long-running interval worker
// exists (Vercel). Overlapping passes in one instance are skipped; across instances the database
// claim (claim_payment_batch, FOR UPDATE SKIP LOCKED) keeps two workers off the same payment.
let inFlight: Promise<void> | null = null;
let lastRun = 0;

export function runWorkerTick(minIntervalMs = 0): Promise<void> {
  if (inFlight) return inFlight;
  if (Date.now() - lastRun < minIntervalMs) return Promise.resolve();
  lastRun = Date.now();
  inFlight = (async () => {
    try {
      await reconcileTick();
      await distributeTick(`vercel-${process.env.VERCEL_DEPLOYMENT_ID ?? process.pid}`);
      await payoutTick();
    } catch (e) {
      console.error('worker tick failed', e);
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}
