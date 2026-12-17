// 声ファイル（irodori-cpu voice で作ったもの）を使うと、NPCの声が毎回揃うかを聞き比べる。
// 使い方: voices/ の声ファイルを --add-voice で登録して irodori-cpu serve を起動してから node voice-test.mjs
import { speech, fmt, resultsDir } from './lib.mjs';

const NPCS = [
  { id: 'kanrinin', style: '怯えて、声を潜めて', lines: ['……今の、聞こえましたか？', 'この館には、もう誰も住んでおりません。', '夜になる前に、お帰りなさい。'] },
  { id: 'shojo', style: '寂しそうに、ささやくように', lines: ['ねえ、一緒に遊ぼう？', 'ずっと、ここで待ってたの。', 'どうして、みんないなくなっちゃうの？'] },
];

const out = resultsDir('voice');
for (const npc of NPCS) {
  for (const [i, line] of npc.lines.entries()) {
    // 本番と同じく、話し方（style）は毎回変わりうるので指定したまま、声だけを声ファイルで固定する
    const r = await speech({ model: 'irodori-tts-v5-pdd4', voice: npc.id, instructions: npc.style, codec_decoder: 'w768-48k', input: line });
    out.save(`${npc.id}_voice_${i + 1}.wav`, r.wav);
    console.log(`  ${npc.id} ${i + 1}: ${fmt(r.audioSec)}s を ${fmt(r.wall)}s で生成（RTFx ${fmt(r.rtfx)}）`);
  }
}
console.log(`\n結果: ${out.path}`);
