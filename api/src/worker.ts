import { startWorker } from './workerLoop.js';

const stop = startWorker();
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { stop(); process.exit(0); });
}
