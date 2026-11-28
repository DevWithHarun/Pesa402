import { config } from '../config.js';
import type { ChainService } from './types.js';
import { MockChain } from './mock.js';
import { SolanaChain } from './solana.js';

let activeChain: ChainService =
  config.CHAIN_MODE === 'devnet' ? new SolanaChain() : new MockChain();

export function setChainForTests(custom: ChainService | null) {
  activeChain = custom ?? (config.CHAIN_MODE === 'devnet' ? new SolanaChain() : new MockChain());
}

export const chain: ChainService = new Proxy({} as ChainService, {
  get(_target, prop) {
    const value = Reflect.get(activeChain, prop, activeChain);
    return typeof value === 'function' ? value.bind(activeChain) : value;
  },
});
