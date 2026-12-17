// フェーズ0: irodori-cpu の生成速度と、NPCの声が毎回揃うかを確かめる。
// 使い方: node tts-test.mjs [speed|voices]   （省略で両方）
// 基準（spec.md 10章）: DLの1文（約3秒分）を1.5秒以内に作る = RTFx 2以上
import { speech, median, fmt, resultsDir, TTS_URL } from './lib.mjs';

// DLの地の文を想定した、読み上げて約3秒の文
const SENTENCES = [
  '廊下の奥で、何かが床を擦る音がした。',
  '書斎の机には、古い日記が一冊置かれている。',
  '窓の外では、冷たい雨が降り続いていた。',
  '鏡の中の少女が、ゆっくりとこちらを振り向く。',
  'ほこりをかぶった家具に、白い布がかけられている。',
  '階段がきしむたびに、心臓の音が大きくなる。',
  '机の引き出しの奥から、色あせた写真が出てきた。',
  '誰もいないはずの二階から、小さな笑い声が聞こえる。',
];

// 試す構成（spec.md 2.2節、2.3節）
const CONFIGS = [
  { id: 'mf', desc: 'v5-Small-MF、声はモデル任せ', body: { model: 'irodori-tts-v5-mf' } },
  { id: 'pdd4', desc: 'PDD-4step、Voice captionで声を指定', body: { model: 'irodori-tts-v5-pdd4', voice_caption: '落ち着いた低い声の中年男性' } },
  { id: 'pdd4-w768', desc: 'PDD-4step + 蒸留デコーダー w768-48k', body: { model: 'irodori-tts-v5-pdd4', voice_caption: '落ち着いた低い声の中年男性', codec_decoder: 'w768-48k' } },
];

// 声の揃い方を聞き比べるNPC
const NPCS = [
  { id: 'kanrinin', caption: 'しわがれた声の老人の男性', style: '怯えて、声を潜めて',
    lines: ['……今の、聞こえましたか？', 'この館には、もう誰も住んでおりません。', '夜になる前に、お帰りなさい。'] },
  { id: 'shojo', caption: '幼くて澄んだ声の少女', style: '寂しそうに、ささやくように',
    lines: ['ねえ、一緒に遊ぼう？', 'ずっと、ここで待ってたの。', 'どうして、みんないなくなっちゃうの？'] },
];

const mode = process.argv[2];
const out = resultsDir('tts');
const log = [`# TTS検証 ${new Date().toLocaleString('ja-JP')}`, `接続先: ${TTS_URL}`, ''];
console.log(`接続先 ${TTS_URL}`);

if (!mode || mode === 'speed') {
  const rows = [];
  for (const cfg of CONFIGS) {
    try {
      await speech({ ...cfg.body, input: 'テストです。' }); // 初回は重みの準備が入るので測らない
      const rs = [];
      for (const s of SENTENCES) {
        const r = await speech({ ...cfg.body, input: s });
        rs.push(r);
        console.log(`  ${cfg.id}: 音声 ${fmt(r.audioSec)}s を ${fmt(r.wall)}s で生成（RTFx ${fmt(r.rtfx)}）`);
      }
      const pass = rs.filter((r) => r.rtfx >= 2).length;
      rows.push(`| ${cfg.id} | ${cfg.desc} | ${fmt(median(rs.map((r) => r.audioSec)))}s | ${fmt(median(rs.map((r) => r.wall)))}s | ${fmt(Math.max(...rs.map((r) => r.wall)))}s | ${fmt(median(rs.map((r) => r.rtfx)))} | ${pass}/${rs.length} |`);
    } catch (e) {
      console.log(`  ${cfg.id}: エラー ${e.message}`);
      rows.push(`| ${cfg.id} | ${cfg.desc} | - | - | - | - | エラー: ${e.message.slice(0, 60)} |`);
    }
  }
  const table = ['## 生成速度', '', '| 構成 | 内容 | 音声の長さ(中央値) | 生成時間(中央値) | 生成時間(最長) | RTFx(中央値) | RTFx 2以上 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |', ...rows, ''];
  log.push(...table);
  console.log('\n' + table.join('\n'));
}

if (!mode || mode === 'voices') {
  // 同じVoice captionで、乱数の種を固定した場合と固定しない場合を作り、耳で聞き比べる
  log.push('## 声の揃い方', '', '同じNPCの3文を聞き比べ、同じ人物の声に聞こえるかを確かめる。', '');
  for (const npc of NPCS) {
    for (const seed of [7, undefined]) {
      const tag = seed === undefined ? 'random' : `seed${seed}`;
      for (const [i, line] of npc.lines.entries()) {
        const file = `${npc.id}_${tag}_${i + 1}.wav`;
        try {
          const r = await speech({ model: 'irodori-tts-v5-pdd4', voice_caption: npc.caption, instructions: npc.style, input: line, ...(seed === undefined ? {} : { seed }) });
          out.save(file, r.wav);
          log.push(`- ${file}: 「${line}」 ${fmt(r.audioSec)}s`);
        } catch (e) {
          log.push(`- ${file}: エラー ${e.message}`);
        }
      }
    }
    console.log(`  ${npc.id}: 6ファイルを保存`);
  }
  log.push('', '乱数の種を固定したほう（seed7）でも声が揃わない場合は、spec.md 2.2節のとおり声ファイルを作る手順を使う。');
}

out.save('report.md', log.join('\n'));
console.log(`\n結果: ${out.path}`);
