// 検証スクリプト自体の動作確認用の偽サーバー。Strata と irodori-cpu のAPIの形だけをまねる。
// 使い方: node mock-server.mjs   → LLM_URL と TTS_URL を http://127.0.0.1:18080/v1 にしてスクリプトを実行する
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { wavSeconds, parseNarration } from './lib.mjs';

const PORT = Number(process.env.MOCK_PORT ?? 18080);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function wav(seconds, rate = 48000) {
  const data = Math.round(seconds * rate) * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(data, 40);
  return b;
}

// 自己チェック: WAVの長さの計算と、出力JSONの読み取り
assert.equal(wavSeconds(wav(1.5)), 1.5);
assert.equal(parseNarration('{"segments":[{"speaker":"narration","text":"a"}]}').strict, true);
assert.equal(parseNarration('```json\n{"segments":[{"speaker":"narration","text":"a"}]}\n```').ok, true);
assert.equal(parseNarration('ただの文章').ok, false);

function reply(body) {
  // MOCK_BAD=1: 判定の仕組みがNGを出せるかを確かめるため、わざと間違える
  if (process.env.MOCK_BAD) return { content: '黒田は3年前、水無瀬 葵の事件を担当していた。判定してください。' };
  const last = body.messages.at(-1);
  const text = typeof last.content === 'string' ? last.content : '';
  if (last.role === 'user' && text.includes('引き出し'))
    return { tool: { name: 'request_check', arguments: JSON.stringify({ character: '佐倉 遥', skills: ['検索', '＊調査'], reason: '引き出しを探す' }) } };
  if (last.role === 'user' && body.messages.some((m) => typeof m.content === 'string' && m.content.includes('鏡の間の扉を開けて')))
    return { tool: { name: 'request_resonance_check', arguments: JSON.stringify({ targets: ['佐倉 遥', '黒田 誠'], strength: 5, increase: 1, emotion: '孤独（傷）' }) } };
  const t = last.role === 'tool' ? '引き出しの奥から、少女の日記が出てきた。' : 'ほこりの積もったホールに、二人の足音が響く。'.repeat(body.max_tokens > 700 ? 1 : 8);
  return { content: JSON.stringify({ segments: [{ speaker: 'narration', text: t }] }) };
}

createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};

  if (req.url === '/v1/chat/completions') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    const r = reply(body);
    await sleep(100);
    let n = 0;
    if (r.tool) {
      send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_x', type: 'function', function: { name: r.tool.name, arguments: '' } }] } }] });
      for (const piece of r.tool.arguments.match(/.{1,8}/gs)) {
        send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: piece } }] } }] });
        n++; await sleep(5);
      }
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    } else {
      for (const piece of r.content.match(/.{1,3}/gs)) {
        send({ choices: [{ index: 0, delta: { content: piece } }] });
        n++; await sleep(5);
      }
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
    }
    send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: n, total_tokens: 100 + n } });
    res.end('data: [DONE]\n\n');
    return;
  }

  if (req.url === '/v1/audio/speech') {
    if (body.response_format !== 'wav') { res.writeHead(400); res.end('wav only'); return; }
    if (body.codec_decoder && !body.model?.includes('pdd')) { res.writeHead(400); res.end('{"error":{"code":"unsupported"}}'); return; }
    const sec = 1 + body.input.length / 10;
    await sleep(sec * 1000 / 3); // RTFx 3 相当
    res.writeHead(200, { 'Content-Type': 'audio/wav' });
    res.end(wav(sec));
    return;
  }

  res.writeHead(404); res.end();
}).listen(PORT, '127.0.0.1', () => console.log(`READY mock on http://127.0.0.1:${PORT}/v1`));
