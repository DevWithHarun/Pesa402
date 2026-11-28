import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from './config.js';

const key = () => Buffer.from(config.ENCRYPTION_KEY, 'hex');

// AES-256-GCM. Stored as iv(12) + tag(16) + ciphertext, written as a Postgres bytea hex string.
export function encryptToBytea(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return '\\x' + Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('hex');
}

export function decryptFromBytea(value: string): string {
  const buf = Buffer.from(value.replace(/^\\x/, ''), 'hex');
  const decipher = createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}
