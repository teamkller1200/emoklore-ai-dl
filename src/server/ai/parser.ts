import { EMOTIONS } from '../../rules/index.ts';
import type { NarrationSegment } from '../events.ts';

export function parseJsonRelaxed(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // 続行してフェンス除去などを試す
  }
  const unfenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(unfenced) as unknown;
  } catch {
    // 続行して最初の { から最後の } を抽出する
  }
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(unfenced.slice(start, end + 1)) as unknown;
    } catch {
      return null;
    }
  }
  return null;
}

// LLMの出力とホストの入力を、保存できる区切りにそろえる
export function normalizeSegments(items: readonly unknown[]): NarrationSegment[] {
  return items.flatMap((item) => {
    const rec = (item ?? {}) as Record<string, unknown>;
    const str = (key: string): string => (typeof rec[key] === 'string' ? rec[key].trim() : '');
    if (!str('text')) return [];
    return [{
      speaker: str('speaker') || 'narration',
      text: str('text'),
      ...(str('expression') ? { expression: str('expression') } : {}),
      ...(str('style') ? { style: str('style') } : {}),
    }];
  });
}

export interface ParsedNarration {
  segments: NarrationSegment[];
  parsedAsJson: boolean;
  strict: boolean;
}

// 閉じかっこの過不足や途切れで壊れたJSONから、読める区切りを拾う
function salvageSegments(raw: string): Record<string, string>[] {
  const segments: Record<string, string>[] = [];
  let cur: Record<string, string> = {};
  for (const [, key, value, close] of raw.matchAll(/"(speaker|expression|style|text)"\s*:\s*"((?:[^"\\]|\\.)*)("?)/g)) {
    const text = value!.replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');
    if (key === 'speaker') cur = {};
    // 途切れた文字列は、文の終わりまでを残す
    cur[key!] = close ? text : text.replace(/[^。！？]*$/, '');
    if (key === 'text') {
      segments.push(cur);
      cur = {};
    }
  }
  return segments;
}

export function parseNarrationOutput(raw: string): ParsedNarration {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { segments: [], parsedAsJson: false, strict: false };
  }

  let strict = false;
  let obj: unknown = null;
  try {
    obj = JSON.parse(trimmed) as unknown;
    strict = true;
  } catch {
    obj = parseJsonRelaxed(trimmed);
  }

  const rawSegments =
    obj && typeof obj === 'object' && !Array.isArray(obj)
      ? (obj as Record<string, unknown>).segments
      : null;

  const parsedAsJson = Array.isArray(rawSegments);
  const segments = normalizeSegments(parsedAsJson ? rawSegments : salvageSegments(trimmed));
  if (segments.length > 0) {
    return { segments, parsedAsJson, strict: strict && parsedAsJson };
  }

  // JSONとして読めない出力は地の文として表示する（spec.md 6.2節）
  return {
    segments: [{ speaker: 'narration', text: trimmed }],
    parsedAsJson: false,
    strict: false,
  };
}

const TTS_XML_TAG_RE =
  /<\/?(?:whisper|laugh|laughter|giggle|sigh|cry|crying|sob|gasp|scream|cough|pause|breathe|breath|yawn|snort|hum|clear_throat|emotion|style|sad|happy|angry|fear|surprised|excited|calm)>/gi;

export function stripTtsTags(text: string): string {
  return text
    .replace(TTS_XML_TAG_RE, '')
    .replace(/\[[^\]]{1,24}\]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export const splitSentences = (text: string): string[] => text.split(/(?<=[。！？\n])/);

// Shift_JISにある漢字を日本語の漢字とみなす。「说」「这」などの簡体字は入っていない
const JAPANESE_CHARS = (() => {
  const bytes: number[] = [];
  for (let hi = 0x81; hi <= 0xfc; hi++) {
    if (hi >= 0xa0 && hi <= 0xdf) continue;
    for (let lo = 0x40; lo <= 0xfc; lo++) if (lo !== 0x7f) bytes.push(hi, lo);
  }
  return new Set(new TextDecoder('shift_jis').decode(new Uint8Array(bytes)));
})();

// 日本語の文に混ざった外国語を返す。シナリオやPLの発言（known）に出た語は除く
// shortcut: 日本語にもある漢字だけの中国語は、実機で出た語しか見つけない。見逃しが目立ったら語を足す
export function findForeign(text: string, known: string): string[] {
  const lower = known.toLowerCase();
  const words = (text.match(/[A-Za-z]{2,}/g) ?? []).filter((w) => !/^(?:HP|MP|DL|PL|PC|NPC|KP|TRPG|SOS|OK)$/.test(w) && !lower.includes(w.toLowerCase()));
  const kanji = (text.match(/\p{Script=Han}/gu) ?? []).filter((c) => !JAPANESE_CHARS.has(c) && !known.includes(c));
  const phrases = text.match(/那[个個是里]|在那|或者|什么|我们|你们/g) ?? [];
  const others = text.match(/(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}])\p{L})+/gu) ?? [];
  return [...words, ...kanji, ...phrases, ...others];
}

// 文を除いて対にならなくなったかぎかっこを直す。余った閉じかっこは消し、足りない閉じかっこは末尾に足す
function balanceBrackets(text: string): string {
  const open: string[] = [];
  let out = '';
  for (const c of text) {
    if (c === '「' || c === '『') open.push(c === '「' ? '」' : '』');
    else if ((c === '」' || c === '』') && open.pop() !== c) continue;
    out += c;
  }
  return out + open.reverse().join('');
}

// 直近の描写と同じ文が、文字数で半分以上を占めるかを調べる。rest は、同じ文が合計40文字以上あるときに、その文を除いた残り
export function findRepeats(
  segments: readonly NarrationSegment[],
  previous: readonly string[],
): { repeated: boolean; rest: NarrationSegment[] } {
  const normalize = (text: string): string => stripTtsTags(text).replace(/[\s「」『』]/g, '');
  const past = previous.map(normalize).join('\n');
  let total = 0;
  let same = 0;
  const rest = segments.flatMap((seg) => {
    const kept = splitSentences(seg.text)
      .filter((sentence) => {
        const key = normalize(sentence);
        total += key.length;
        // 「ドォォン！」のような短い文は、くり返しても自然なので数えない
        if (key.length < 8 || !past.includes(key)) return true;
        same += key.length;
        return false;
      })
      .join('')
      .trim();
    const text = kept === seg.text.trim() ? kept : balanceBrackets(kept);
    return /[^\s「」『』]/.test(text) ? [{ ...seg, text }] : [];
  });
  if (same < 40) return { repeated: false, rest: [...segments] };
  return { repeated: same * 2 >= total, rest };
}

export function filterPcSegments(
  segments: readonly NarrationSegment[],
  pcNames: readonly string[],
): { kept: NarrationSegment[]; dropped: NarrationSegment[] } {
  const normalizedTokens = new Set<string>();
  for (const name of pcNames) {
    const cleaned = name.trim();
    if (!cleaned) continue;
    normalizedTokens.add(cleaned);
    normalizedTokens.add(cleaned.replace(/\s+/g, ''));
    for (const part of cleaned.split(/[\s　]+/)) {
      if (part.length >= 2) normalizedTokens.add(part);
    }
  }

  const kept: NarrationSegment[] = [];
  const dropped: NarrationSegment[] = [];
  for (const seg of segments) {
    if (seg.speaker === 'narration') {
      kept.push(seg);
      continue;
    }
    const bare = seg.speaker.replace(/^npc:/i, '').trim();
    const compact = bare.replace(/\s+/g, '');
    const isPc =
      normalizedTokens.has(bare) ||
      normalizedTokens.has(compact) ||
      [...normalizedTokens].some((tok) => bare === tok || compact === tok);
    if (isPc) dropped.push(seg);
    else kept.push(seg);
  }
  return { kept, dropped };
}

export interface ResonanceMark {
  strength: number;
  increase: number;
  emotions: string[];
  raw: string;
}

const RESONANCE_LINE_RE = /★?[ 　]*共鳴判定[^\n]{0,12}?強度[ 　:：]*[\d０-９]+[^\n]*/;

// 描写がシナリオの「★共鳴判定(強度4+@／上昇1) ∞共鳴感情：…」まで進むと、LLMはその行を書き写す。
// before はその行より前の区切り、rest は行だけを除いた全部の区切り
export function takeResonanceMark(segments: readonly NarrationSegment[]): {
  mark: ResonanceMark | null;
  before: NarrationSegment[];
  rest: NarrationSegment[];
} {
  const withText = (seg: NarrationSegment, text: string): NarrationSegment[] => (text.trim() ? [{ ...seg, text: text.trim() }] : []);
  let mark: ResonanceMark | null = null;
  let before: NarrationSegment[] = [];
  const rest: NarrationSegment[] = [];
  for (const seg of segments) {
    const m = RESONANCE_LINE_RE.exec(seg.text);
    if (m && !mark) {
      const raw = m[0].normalize('NFKC').trim();
      const at = (name: string): number => raw.indexOf(name);
      mark = {
        strength: Number(/強度[ :]*(\d+)/.exec(raw)![1]),
        increase: Number(/上昇[ :]*(\d+)/.exec(raw)?.[1] ?? 1),
        emotions: EMOTIONS.map((e) => e.name).filter((n) => at(n) >= 0).sort((a, b) => at(a) - at(b)),
        raw,
      };
      before = [...rest, ...withText(seg, seg.text.slice(0, m.index))];
    }
    rest.push(...withText(seg, m ? seg.text.replace(m[0], '') : seg.text));
  }
  return { mark, before: mark ? before : rest, rest };
}

// シナリオ本文にある共鳴判定の指定を、直前の3行と一緒に並べる。感情が次の行に書かれていることもある
export function listResonanceMarks(body: string): Array<{ mark: ResonanceMark; context: string }> {
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.flatMap((line, i) => {
    const read = (text: string) => takeResonanceMark([{ speaker: 'narration', text }]).mark;
    let mark = read(line);
    if (mark?.emotions.length === 0) mark = read(`${line} ${lines[i + 1] ?? ''}`);
    return mark && mark.emotions.length > 0 ? [{ mark, context: lines.slice(Math.max(0, i - 3), i).join(' ') }] : [];
  });
}

const STOP_WORDS = new Set([
  'こと', 'もの', 'ため', 'よう', 'それ', 'これ', 'あれ', 'どれ',
  'ここ', 'そこ', 'あそこ', 'とき', '場合', '内容', '情報', '対象',
  '自分', '相手', '全員', '一人', '二人', '三人', '人間', '人物',
  '今日', '昨日', '明日', '現在', '以前', '以後', '以降', '今回',
  '秘密', '秘匿', 'ハンドアウト', 'シナリオ', 'セッション', 'プレイヤー',
  '共鳴者', '共鳴', '判定', '感情', '場所', '部屋', '建物', '時間',
  '過去', '理由', '目的', '事実', '注意', '禁止', '状態', '行動',
  '結果', '可能', '必要', '自分自身', '以外', 'なか', 'うち', 'さん',
  'する', 'ある', 'いる', 'なる', 'ない', 'から', 'まで', 'だけ',
  'など', 'について', 'として', 'によって', 'キーワード', '名前', '設定',
]);

export function extractSecretKeywords(
  secretTexts: readonly string[],
  publicTexts: readonly string[],
): string[] {
  const publicJoined = publicTexts.join('\n');
  const candidates = new Set<string>();

  for (const raw of secretTexts) {
    if (!raw) continue;
    // 明示的な「秘密キーワード: 語1, 語2」行に対応
    for (const match of raw.matchAll(/(?:秘密キーワード|secret\s*keywords?)\s*[:：]\s*(.+)/gi)) {
      const list = match[1]?.split(/[、,，\s/／]+/) ?? [];
      for (const word of list) {
        const w = word.trim();
        if (w.length >= 2 && !publicJoined.includes(w)) candidates.add(w);
      }
    }
    // 鉤括弧・二重鉤括弧の中身
    for (const match of raw.matchAll(/[「『]([^「」『』\n]{2,24})[」』]/g)) {
      const w = (match[1] ?? '').trim();
      if (w.length >= 2 && !STOP_WORDS.has(w) && !publicJoined.includes(w)) {
        candidates.add(w);
      }
    }
    // 「水無瀬 葵」のような氏名は、1文字の名だけでも漏れになる
    for (const match of raw.matchAll(/(?<![一-龠々])([一-龠々]{1,4})[ 　]([一-龠々]{1,4})(?![一-龠々])/g)) {
      for (const w of [match[1]!, match[2]!]) if (!STOP_WORDS.has(w) && !publicJoined.includes(w)) candidates.add(w);
    }
    // 漢字・カタカナの2〜12文字連続語（固有名詞候補）
    for (const match of raw.matchAll(/[一-龠々ァ-ヴー]{2,12}/g)) {
      const w = match[0];
      if (STOP_WORDS.has(w)) continue;
      if (publicJoined.includes(w)) continue;
      candidates.add(w);
    }
  }

  return [...candidates].sort((a, b) => b.length - a.length);
}

export function detectSecretLeak(
  segments: readonly NarrationSegment[],
  secretTexts: readonly string[],
  publicTexts: readonly string[],
): string[] {
  const keywords = extractSecretKeywords(secretTexts, publicTexts);
  if (keywords.length === 0) return [];
  const combined = segments.map((s) => s.text).join('\n');
  const matched: string[] = [];
  for (const kw of keywords) {
    if (combined.includes(kw)) matched.push(kw);
  }
  return matched;
}
