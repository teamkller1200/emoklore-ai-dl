import { findEmotion } from '../../rules/index.ts';
import { SCENE_NAME_FORBIDDEN } from '../scenario-catalog.ts';
import { requestChatCompletion } from './client.ts';
import { parseJsonRelaxed } from './parser.ts';
import type { LlmRuntimeConfig } from './presets.ts';

export interface ScenarioDraft {
  title: string;
  summary: string;
  publicHandout: string;
  npcs: Array<{ id: string; name: string; initial: string; note?: string; voice?: string }>;
  scenes: Array<{ name: string; note?: string }>;
  mysteries: Array<{ id: string; name: string; emotion: string; resonanceTable: string[]; possessionNote?: string }>;
}

const SYSTEM = `あなたはTRPGシナリオの整理係です。与えられたシナリオ本文から、次のJSONオブジェクトだけを返してください。説明文やコードフェンスは付けません。
{"title":"題名","summary":"舞台・推奨人数・想定時間を1〜3文で","publicHandout":"全PLに最初に見せてよい導入文","npcs":[{"name":"名前","note":"設定メモ","voice":"声の説明"}],"scenes":[{"name":"場面名","note":"いつこの場面に切り替えるか"}],"mysteries":[{"name":"怪異名","emotion":"感情名","resonanceTable":["1の出目","2の出目","3の出目","4の出目","5の出目","6の出目"],"possessionNote":"憑依時の扱い"}]}
規則:
- 本文に書かれていないことは作らない。見つからない項目は、文字列なら空文字、配列なら空配列にする
- npcs の voice は、性別・年代・声の高さ・声質を1文で書く。本文に声の記述がなくても、人物に合わせて考えてよい
- publicHandout には、PLに隠すべき真相や秘密を入れない
- scenes は背景画像を切り替える単位で、場所や景色が変わるごとに1つ、登場順に書く。最初の要素はセッション開始時の場面にする
- scenes の name はPLの画面に出るので、15文字以内の場所の名前にし、真相や結末が分かる言葉を入れない
- emotion は本文に感情の名前があるときだけ書く。なければ空文字にする
- resonanceTable は本文に6段階の表があるときだけ6要素で書く。なければ空配列にする`;

const asText = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

// LLMの出力を信用せず、型と感情名を検証して保存できる形にそろえる
export function normalizeScenarioDraft(raw: unknown, fallbackTitle: string): ScenarioDraft {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const list = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];

  const npcs = list(obj.npcs)
    .map((n) => ({ name: asText(n.name), note: asText(n.note), voice: asText(n.voice) }))
    .filter((n) => n.name)
    .map((n, i) => ({
      id: `npc_${i + 1}`,
      name: n.name,
      initial: n.name.slice(0, 1),
      ...(n.note ? { note: n.note } : {}),
      ...(n.voice ? { voice: n.voice } : {}),
    }));

  const scenes = list(obj.scenes)
    .map((s) => ({ name: asText(s.name).normalize('NFC').replace(SCENE_NAME_FORBIDDEN, ' ').trim(), note: asText(s.note) }))
    .filter((s, i, all) => s.name && all.findIndex((x) => x.name === s.name) === i)
    .map((s) => ({ name: s.name, ...(s.note ? { note: s.note } : {}) }));

  const mysteries = list(obj.mysteries)
    .map((m) => ({
      name: asText(m.name),
      emotion: findEmotion(asText(m.emotion))?.name ?? '',
      table: Array.isArray(m.resonanceTable) ? m.resonanceTable.map(asText) : [],
      note: asText(m.possessionNote),
    }))
    .filter((m) => m.name && m.emotion)
    .map((m, i) => ({
      id: `m_${i + 1}`,
      name: m.name,
      emotion: m.emotion,
      resonanceTable: Array.from({ length: 6 }, (_, k) => m.table[k] ?? ''),
      ...(m.note ? { possessionNote: m.note } : {}),
    }));

  return {
    title: asText(obj.title) || fallbackTitle,
    summary: asText(obj.summary),
    publicHandout: asText(obj.publicHandout),
    npcs,
    scenes,
    mysteries,
  };
}

export async function draftScenarioFromText(
  config: LlmRuntimeConfig,
  text: string,
  fallbackTitle: string,
): Promise<ScenarioDraft> {
  // 文脈長（トークン）を超えないよう、先頭から文脈長の6割の文字数までを渡す
  const clipped = text.slice(0, Math.floor(config.contextLength * 0.6));
  const res = await requestChatCompletion(config, {
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: clipped },
    ],
    maxTokens: 3000,
    timeoutMs: 180_000,
  });
  const parsed = parseJsonRelaxed(res.content);
  if (!parsed) throw new Error('LLMの応答をJSONとして読み取れませんでした');
  return normalizeScenarioDraft(parsed, fallbackTitle);
}
