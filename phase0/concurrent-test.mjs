// フェーズ0: LLMとTTSを同時に動かしたとき、互いにどれだけ遅くなるかを測る（spec.md 2.3節）。
// 1. LLMだけ  2. TTSだけ  3. 両方同時  の順に測り、単独のときと比べる。
// 使い方: node concurrent-test.mjs   環境変数 TTS_MODEL=使うTTSモデル（既定 irodori-tts-v5-mf）
import { chatStream, speech, median, fmt, resultsDir } from './lib.mjs';

const TTS_MODEL = process.env.TTS_MODEL ?? 'irodori-tts-v5-mf';
const SENTENCES = [
  '廊下の奥で、何かが床を擦る音がした。',
  '書斎の机には、古い日記が一冊置かれている。',
  '窓の外では、冷たい雨が降り続いていた。',
  '鏡の中の少女が、ゆっくりとこちらを振り向く。',
  '階段がきしむたびに、心臓の音が大きくなる。',
  '誰もいないはずの二階から、小さな笑い声が聞こえる。',
];

// DLの長めの描写を書かせ、出力速度を測る
const llm = () => chatStream({
  max_tokens: 600,
  messages: [
    { role: 'system', content: 'あなたはTRPGのディーラーです。日本語で情景を描写します。' },
    { role: 'user', content: '雨の夜、廃洋館の玄関ホールに二人の調査者が足を踏み入れた場面を、五感を使って400字ほどで描写してください。' },
  ],
});

async function ttsLoop(stop) {
  const rs = [];
  for (const s of SENTENCES) {
    if (stop?.done) break;
    rs.push(await speech({ model: TTS_MODEL, input: s }));
  }
  return rs;
}

const row = (name, l, t) =>
  `| ${name} | ${l ? fmt(l.tokPerSec, 1) : '-'} | ${l ? fmt(l.charsPerSec, 1) : '-'} | ${t ? fmt(median(t.map((r) => r.rtfx))) : '-'} | ${t ? fmt(Math.max(...t.map((r) => r.wall))) + 's' : '-'} |`;

console.log('準備（初回の読み込みを測らないため）');
await llm();
await speech({ model: TTS_MODEL, input: 'テストです。' });

console.log('1/3 LLMだけ');
const l1 = await llm();
console.log('2/3 TTSだけ');
const t1 = await ttsLoop();
console.log('3/3 両方同時');
const stop = { done: false };
const [l2, t2] = await Promise.all([llm().finally(() => { stop.done = true; }), ttsLoop(stop)]);

const lRatio = l1.tokPerSec && l2.tokPerSec ? l2.tokPerSec / l1.tokPerSec : l2.charsPerSec / l1.charsPerSec;
const tRatio = median(t2.map((r) => r.rtfx)) / median(t1.map((r) => r.rtfx));
const table = [
  '| 条件 | LLM tok/s | LLM 文字/s | TTS RTFx(中央値) | TTS 1文の最長生成時間 |', '| --- | ---: | ---: | ---: | ---: |',
  row('LLMだけ', l1, null), row('TTSだけ', null, t1), row('同時', l2, t2), '',
  `- 同時に動かしたときのLLMの速さ: 単独の ${fmt(lRatio * 100, 0)}%`,
  `- 同時に動かしたときのTTSの速さ: 単独の ${fmt(tRatio * 100, 0)}%（同時の間に作れたのは ${t2.length} 文）`,
  `- TTSの基準（RTFx 2以上）: 同時のとき ${t2.filter((r) => r.rtfx >= 2).length}/${t2.length} 文が満たした`,
];
const out = resultsDir('concurrent');
out.save('report.md', [`# 同時実行の検証 ${new Date().toLocaleString('ja-JP')}`, `TTSモデル: ${TTS_MODEL}`, '', ...table].join('\n'));
console.log('\n' + table.join('\n'));
console.log(`\n結果: ${out.path}report.md`);
