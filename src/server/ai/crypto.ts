import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

const SECRET_KEY_NAME = 'api_key_secret';

export function getOrCreateSecretKey(db: DatabaseSync): Buffer {
  const row = db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get(SECRET_KEY_NAME) as { value: string } | undefined;
  if (row && /^[0-9a-f]{64}$/i.test(row.value)) {
    return Buffer.from(row.value, 'hex');
  }
  const generated = randomBytes(32);
  db.prepare(
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(SECRET_KEY_NAME, generated.toString('hex'));
  return generated;
}

export function encryptSecret(db: DatabaseSync, plain: string): string {
  if (!plain) return '';
  const key = getOrCreateSecretKey(db);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64');
}

export function decryptSecret(db: DatabaseSync, encoded: string): string {
  if (!encoded) return '';
  const key = getOrCreateSecretKey(db);
  const raw = Buffer.from(encoded, 'base64');
  if (raw.length < 28) throw new Error('暗号化データの形式が不正です');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function maskLast4(plain: string): string {
  if (!plain) return '';
  if (plain.length <= 4) return '*'.repeat(plain.length);
  return plain.slice(-4);
}
