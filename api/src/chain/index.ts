import type { ChainService } from './types.js';
import { MockChain } from './mock.js';

// Swap this one line for the real service when the program is ready.
export const chain: ChainService = new MockChain();
