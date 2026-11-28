import { createCipheriv, randomBytes } from 'node:crypto';
import { config } from './config.js';

// AES-256-GCM. Output = iv(12) + tag(16) + ciphertext, as a Postgres bytea hex string.
export function encryptToBytea(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(config.ENCRYPTION_KEY, 'hex'), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const out = Buffer.concat([iv, cipher.getAuthTag(), enc]);
  return '\\x' + out.toString('hex');
}
