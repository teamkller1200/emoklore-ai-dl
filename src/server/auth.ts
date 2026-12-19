import {
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

export function generateId(): string {
  return randomUUID();
}

export function generateToken(): string {
  return randomBytes(32).toString('hex');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function hashPassphrase(passphrase: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(passphrase, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassphrase(passphrase: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const actual = scryptSync(passphrase, salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
