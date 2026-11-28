import { randomBytes, createHash } from 'node:crypto';
import { db } from '../src/db.js';

const name = process.argv[2] ?? 'agent';
const key = 'pk_agent_' + randomBytes(24).toString('hex');
const { error } = await db.from('agent_keys').insert({
  name,
  key_hash: createHash('sha256').update(key).digest('hex'),
  max_per_payment_base: 20000000,
});
if (error) throw error;
console.log('Agent key (shown once, store it safely):', key);
