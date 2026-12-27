// フェーズ0の検証スクリプトで共通に使う処理。外部ライブラリは使わない（Node.js 18以降）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const LLM_URL = process.env.LLM_URL ?? 'http://127.0.0.1:47831/v1';
export const TTS_URL = process.env.TTS_URL ?? 'http://127.0.0.1:8081/v1';

// Qwen4-35B-A3B の思考なしの推奨値（spec.md 2.1節）
// presence_penalty は Qwen4 推奨の 1.5 だと日本語の仮名・漢字が避けられ、誤字や英単語が混ざるため 0.0 にする
export const SAMPLING = { temperature: 0.7, top_p: 0.5, top_k: 20, presence_penalty: Number(process.env.PRESENCE_PENALTY ?? 0), reasoning_effort: 'none' };

// OpenAI互換の Chat Completions をストリーミングで呼び、本文・ツール呼び出し・時間を集める
export async function chatStream(body) {
  const t0 = performance.now();
  const res = await fetch(`${LLM_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'strata', ...SAMPLING, ...body, stream: true, stream_options: { include_usage: true } }),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${await res.text()}`);

  let first = null, content = '', reasoning = '', usage = null, finish = null, buf = '';
  const calls = [];
  const dec = new TextDecoder();
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      const j = JSON.parse(data);
      if (j.usage) usage = j.usage;
      const c = j.choices?.[0];
      if (!c) continue;
      const d = c.delta ?? {};
      if (d.content || d.tool_calls) first ??= performance.now();
      content += d.content ?? '';
      reasoning += d.reasoning_content ?? '';
      for (const tc of d.tool_calls ?? []) {
        const k = tc.index ?? 0;
        calls[k] ??= { name: '', arguments: '' };
        if (tc.function?.name) calls[k].name += tc.function.name;
        if (tc.function?.arguments) calls[k].arguments += tc.function.arguments;
      }
      if (c.finish_reason) finish = c.finish_reason;
    }
  }
  const t1 = performance.now();
  const genTime = first ? (t1 - first) / 1000 : null;
  const tokens = usage?.completion_tokens ?? null;
  return {
    content, reasoning, finish, usage,
    toolCalls: calls.filter(Boolean).map((c) => ({ name: c.name, args: parseJson(c.arguments), rawArgs: c.arguments })),
    ttft: first ? (first - t0) / 1000 : null,
    total: (t1 - t0) / 1000,
    tokPerSec: tokens && genTime ? tokens / genTime : null,
    charsPerSec: genTime ? content.length / genTime : null,
  };
}

// irodori-cpu の /v1/audio/speech を WAV で呼び、生成時間と音声の長さを返す
export async function speech(body) {
  const t0 = performance.now();
  const res = await fetch(`${TTS_URL}/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice: 'none', ...body, response_format: 'wav' }),
  });
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}: ${await res.text()}`);
  const wav = Buffer.from(await res.arrayBuffer());
  const wall = (performance.now() - t0) / 1000;
  const audioSec = wavSeconds(wav);
  return { wav, wall, audioSec, rtfx: audioSec / wall };
}

// WAVのdataチャンクの長さから再生時間（秒）を求める
export function wavSeconds(b) {
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error('WAVではない応答');
  let p = 12, byteRate = 0;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4);
    const size = b.readUInt32LE(p + 4);
    if (id === 'fmt ') byteRate = b.readUInt32LE(p + 16);
    // ストリーミングで長さ未確定(0xFFFFFFFF)のヘッダーにも対応するため、実際の残りで頭打ちにする
    if (id === 'data') return Math.min(size, b.length - p - 8) / byteRate;
    p += 8 + size + (size & 1);
  }
  throw new Error('WAVにdataチャンクがない');
}

// LLMの本文を6.2節のJSONとして読む。コードフェンスで囲まれていても読む
export function parseNarration(text) {
  const strict = parseJson(text.trim());
  const fenced = strict ?? parseJson(text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, ''));
  const obj = strict ?? fenced;
  const ok = Array.isArray(obj?.segments) && obj.segments.length > 0 &&
    obj.segments.every((s) => typeof s.speaker === 'string' && typeof s.text === 'string' && s.text.length > 0);
  return { obj, ok, strict: strict !== null };
}

export function parseJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}

export const median = (xs) => {
  const a = xs.filter((x) => x != null).sort((x, y) => x - y);
  return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : null;
};
export const fmt = (x, d = 2) => (x == null ? '-' : x.toFixed(d));

export function resultsDir(name) {
  const stamp = new Date().toLocaleString('sv-SE').replace(/[: ]/g, '-');
  const dir = new URL(`./results/${name}-${stamp}/`, import.meta.url);
  mkdirSync(dir, { recursive: true });
  return { dir, path: fileURLToPath(dir), save: (file, data) => writeFileSync(new URL(file, dir), data) };
}
