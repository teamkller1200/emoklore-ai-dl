import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateId } from './auth.ts';

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export function detectImageExtension(buf: Buffer): '.png' | '.jpg' | '.webp' | null {
  if (buf.length < 12) return null;
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return '.png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return '.jpg';
  }
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return '.webp';
  }
  return null;
}

export function saveAvatarImage(
  uploadsDir: string,
  buffer: Buffer,
): { url: string; filename: string } {
  if (buffer.length === 0) throw new Error('画像データが空です');
  if (buffer.length > MAX_AVATAR_BYTES) {
    throw new Error('画像サイズが上限（5 MB）を超えています');
  }
  const ext = detectImageExtension(buffer);
  if (!ext) {
    throw new Error('対応していない画像形式です（PNG / JPEG / WebP のみ）');
  }
  mkdirSync(uploadsDir, { recursive: true });
  const filename = `${generateId()}${ext}`;
  writeFileSync(join(uploadsDir, filename), buffer);
  return { url: `/uploads/${filename}`, filename };
}
