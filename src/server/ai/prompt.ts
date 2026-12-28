import {
  DEFAULT_SKILLS,
  calcSkillThreshold,
  findEmotion,
  getSkillCatalog,
} from '../../rules/index.ts';
import type {
  Abilities,
  CharacterSkill,
  CharacterStatus,
  CheckResult,
  ResonanceEmotions,
  SkillDef,
} from '../../rules/index.ts';
import type { RoundView, SessionEventRecord } from '../events.ts';
import type { ScenarioCatalogScene } from '../scenario-catalog.ts';
import type { ChatMessage } from './client.ts';
import { stripTtsTags } from './parser.ts';

export interface PromptMember {
  playerId: string;
  displayName: string;
  role: 'host' | 'pl' | 'spectator';
  ngTopics: string;
  character: {
    id: string;
    name: string;
    profile: Record<string, string>;
    abilities: Abilities;
    skills: CharacterSkill[];
    emotions: ResonanceEmotions;
    state: CharacterStatus;
  } | null;
}

export interface PromptMystery {
  id: string;
  name: string;
  emotion: string;
  resonanceTable: string[]; // 1..6の6項目
  possessionNote?: string;
}

export interface PromptNpc {
  id: string;
  name: string;
  initial: string;
  note?: string;
}

export interface PromptMemory {
  kind: 'summary' | 'fact' | 'npc';
  content: string;
}

export interface PromptContext {
  title: string;
  sceneTitle: string;
  charScenes: Record<string, string>;
  scenes: ScenarioCatalogScene[];
  quickstart: boolean;
  houseRules: string;
  scenarioSummary: string;
  scenarioBody: string;
  publicHandout: string;
  secretHandouts: Array<{ playerId: string; playerName: string; characterName: string | null; text: string }>;
  mysteries: PromptMystery[];
  npcs: PromptNpc[];
  customSkills: SkillDef[];
  members: PromptMember[];
  memories: PromptMemory[];
  events: SessionEventRecord[];
  round?: RoundView | null;
  contextLength: number;
  extraDirective?: string;
  softenStop?: boolean;
  regenerateReminder?: string;
  secretReplyTo?: { playerId: string; playerName: string; characterName: string | null };
}

export function estimateTokens(text: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 4 + nonAscii / 1.5);
}

function formatEmotion(name: string): string {
  if (!name) return '未設定';
  const def = findEmotion(name);
  return def ? `${def.name}（${def.category}）` : name;
}

export function buildPcSummaryBlock(
  members: readonly PromptMember[],
  customSkills: readonly SkillDef[],
  includeNgTopics: boolean,
): string {
  const catalog = getSkillCatalog(customSkills);
  const lines: string[] = ['## 共鳴者（PC）'];

  const pcs = members.filter((m) => m.character !== null);
  if (pcs.length === 0) {
    lines.push('（現在キャラクターが割り当てられたPCはいません）');
    return lines.join('\n');
  }

  for (const m of pcs) {
    const c = m.character!;
    const st = c.state;
    const profBits = [
      c.profile.age ? `${c.profile.age}歳` : '',
      c.profile.occupation ?? '',
      c.profile.personality ?? '',
      c.profile.history ?? '',
    ].filter(Boolean);

    const ownedText = c.skills
      .map((s) => {
        const def = catalog.find((d) => d.id === s.skillId);
        if (!def) return null;
        if (def.kind === 'resonance') return `∞共鳴Lv${s.level}`;
        const label = s.specialty ? `${def.name}：${s.specialty}` : def.name;
        const th = calcSkillThreshold(def, c.abilities, s.level, s.chosenAbility);
        return `${label}Lv${s.level}(${th})`;
      })
      .filter(Boolean)
      .join(' ');

    const baseText = DEFAULT_SKILLS.filter((d) => d.kind === 'base')
      .map((def) => `${def.name}(${calcSkillThreshold(def, c.abilities, 1)})`)
      .join(' ');

    const abilityText = (['身体', '器用', '精神', '五感', '知力', '魅力', '社会', '運勢'] as const)
      .map((k) => `${k}${c.abilities[k]}`)
      .join(' ');

    lines.push(`### ${c.name}（PL: ${m.displayName}）`);
    if (profBits.length > 0) lines.push(`- 設定: ${profBits.join(' / ')}`);
    lines.push(`- 能力値: ${abilityText}`);
    lines.push(
      `- 状態: HP ${st.hp}/${st.maxHp} MP ${st.mp}/${st.maxMp} 共鳴Lv${st.resonanceLevel}${st.conditions.length > 0 ? ` 状態[${st.conditions.join(',')}]` : ''}`,
    );
    lines.push(`- 取得技能（判定値）: ${ownedText || 'なし'}`);
    lines.push(`- ベース技能（Lv1判定値）: ${baseText}`);
    lines.push(
      `- 共鳴感情: 表［${formatEmotion(c.emotions.surface)}］ 裏［${formatEmotion(c.emotions.back)}］ ルーツ［${formatEmotion(c.emotions.roots)}］`,
    );
    if (includeNgTopics && m.ngTopics.trim()) {
      lines.push(`- 扱ってほしくない感情・題材: ${m.ngTopics.trim()}`);
    }
  }
  return lines.join('\n');
}

function formatMysteries(mysteries: readonly PromptMystery[]): string {
  if (mysteries.length === 0) return '';
  const lines = ['## 登場する《怪異》'];
  for (const m of mysteries) {
    lines.push(`- ${m.name}: 共鳴感情［${formatEmotion(m.emotion)}］`);
    if (m.possessionNote) lines.push(`  - 憑依時の扱い: ${m.possessionNote}`);
    if (m.resonanceTable.length > 0) {
      lines.push(
        `  - 共鳴表: ${m.resonanceTable.map((t, i) => `${i + 1}:${t}`).join(' / ')}`,
      );
    }
  }
  return lines.join('\n');
}

function formatNpcs(npcs: readonly PromptNpc[]): string {
  if (npcs.length === 0) return '';
  return [
    '## NPC一覧（speaker に "npc:名前" で発言させる対象）',
    ...npcs.map((n) => `- ${n.name}${n.note ? `: ${n.note}` : ''}`),
  ].join('\n');
}

// 抜粋では結末や勝利条件が抜けて話を終えられなくなるため、コンテキストの半分に収まる本文は全文を渡す
function scenarioBodyFor(ctx: PromptContext, currentScene: string, recentText: string, maxChars: number): string {
  return estimateTokens(ctx.scenarioBody) <= ctx.contextLength / 2
    ? ctx.scenarioBody.trim()
    : formatScenarioBodyExcerpt(ctx.scenarioBody, currentScene, recentText, maxChars);
}

function formatScenarioBodyExcerpt(body: string, sceneTitle: string, recentText: string, maxChars: number): string {
  const trimmed = body.trim();
  if (!trimmed) return '';
  if (trimmed.length <= maxChars) return trimmed;
  const paragraphs = trimmed.split(/(?:\r?\n){2,}/).filter((p) => p.trim());
  const terms = [...new Set(`${sceneTitle} ${recentText}`.match(/[一-龠々ァ-ヴー]{2,8}/g) ?? [])];
  const scored = paragraphs.map((p, idx) => {
    let score = idx === 0 ? 10 : 0;
    for (const t of terms) {
      if (p.includes(t)) score += 3;
    }
    return { idx, p, score };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const picked: Array<{ idx: number; p: string }> = [];
  let len = 0;
  for (const item of scored) {
    if (len + item.p.length > maxChars && picked.length > 0) continue;
    picked.push({ idx: item.idx, p: item.p });
    len += item.p.length;
  }
  picked.sort((a, b) => a.idx - b.idx);
  return picked.map((x) => x.p).join('\n\n');
}

export function formatEventForPrompt(ev: SessionEventRecord): string | null {
  const p = ev.payload;
  if (ev.type === 'dl_narration') {
    const segs = Array.isArray(p.segments)
      ? (p.segments as Array<{ speaker: string; text: string }>)
      : [];
    const text = segs
      .map((s) =>
        s.speaker === 'narration'
          ? stripTtsTags(s.text)
          : `${s.speaker.replace(/^npc:/, '')}「${stripTtsTags(s.text)}」`,
      )
      .join(' ');
    return text ? `【DL】${text}` : null;
  }
  if (ev.type === 'chat') {
    const who = String(p.characterName ?? p.playerName ?? 'PL');
    const text = String(p.text ?? '');
    if (p.kind === 'secret_to_dl') return `【${who}→DL秘密】${text}`;
    if (p.kind === 'rule_question') return `【${who}・ルール質問】${text}`;
    if (p.kind === 'action') return `【${who}・行動宣言】${text}`;
    return `【${who}】${text}`;
  }
  if (ev.type === 'dl_secret') {
    return `【DL→${String(p.targetPlayerName ?? '')}秘密】${String(p.text ?? '')}`;
  }
  if (ev.type === 'check_rolled') {
    const r = p.result as CheckResult | undefined;
    const who = String(p.characterName ?? '');
    if (p.kind === 'resonance') {
      const h = p.howling ? ` ハウリング(1D6=${String(p.howlingRoll ?? '')}${p.howlingText ? `:${String(p.howlingText)}` : ''})` : '';
      return `【判定結果】${who} 共鳴判定［${String(p.emotion ?? '')}］ 出目:[${(r?.dice ?? []).join(',')}] 判定値:${r?.threshold ?? 0} 成功数:${r?.successes ?? 0}（${r?.outcomeLabel ?? ''}） 共鳴Lv${String(p.previousResonanceLevel ?? '')}→${String(p.newResonanceLevel ?? '')}${h}${p.deviated ? ' 【逸脱】' : ''}`;
    }
    if (p.kind === 'possession') {
      return `【判定結果】${who} 憑依判定［${String(p.emotion ?? '')}］ 出目:[${(r?.dice ?? []).join(',')}] 成功数:${r?.successes ?? 0} 共鳴Lv${String(p.previousResonanceLevel ?? '')}→${String(p.newResonanceLevel ?? '')}${p.needsResistanceCheck ? '（自我抵抗判定が必要）' : ''}${p.voluntarySurrender ? '（明け渡し選択）' : ''}`;
    }
    if (p.kind === 'opposed') {
      return `【対抗判定結果】${who} 〈${String(p.skillName ?? '')}〉 成功数:${r?.successes ?? 0}（${r?.outcomeLabel ?? ''}） 勝敗:${String(p.opposedOutcome ?? '')}`;
    }
    return `【判定結果】${who} 〈${String(p.skillName ?? '')}〉 出目:[${(r?.dice ?? []).join(',')}] 判定値:${r?.threshold ?? 0} 成功数:${r?.successes ?? 0}（${r?.outcomeLabel ?? ''}）`;
  }
  if (ev.type === 'echo_used') {
    const who = String(p.characterName ?? '');
    if (p.effect === 'noise_gate') {
      return `【残響効果】${who} ノイズゲート 共鳴Lv${String(p.previousResonanceLevel ?? '')}→${String(p.newResonanceLevel ?? '')}`;
    }
    return `【残響効果】${who} ${p.effect === 'echo' ? 'エコー（直前の判定を振り直す）' : 'ハーモニー（ダイス追加）'}`;
  }
  if (ev.type === 'stat_adjusted') {
    return `【数値修正】${String(p.characterName ?? '')}: ${JSON.stringify(p.changes ?? {})} ${String(p.reason ?? '')}`;
  }
  if (ev.type === 'handout_revealed') {
    return `【情報公開】${String(p.title ?? p.id ?? '')}: ${String(p.text ?? '')}`;
  }
  if (ev.type === 'dl_instruction') {
    return null; // 最新指示として末尾に別枠で渡す
  }
  if (ev.type === 'stop_signal') {
    return '【配慮】ストップが押されました（表現を和らげて進行）';
  }
  if (ev.type === 'dice_rolled') {
    return `【ダイス】${String(p.characterName ?? '')} ${String(p.formula)} 出目:[${(p.rolls as number[]).join(',')}] 合計:${String(p.total)}`;
  }
  if (ev.type === 'gauge_changed') {
    return `【進み具合】${String(p.name)} ${String(p.before)}→${String(p.after)}（目標${String(p.goal)}${p.reached ? '、達成' : ''}）`;
  }
  if (ev.type === 'round_started') {
    return `【ラウンド開始】能力値:${String(p.initiativeAbility ?? '')} 終了条件:${String(p.endCondition ?? '')}`;
  }
  if (ev.type === 'round_turn') {
    const label = p.action === 'wait' ? '待機' : p.action === 'focus' ? 'リアクション専念' : '行動を放棄';
    return `【手番】${String(p.characterName ?? '')}: ${label}`;
  }
  if (ev.type === 'round_ended') {
    return '【ラウンド終了】';
  }
  return null;
}

// 全員に見えるログ。playerId を渡すと、そのPLとDLの秘密のやり取りも含める
export function visibleLogs(events: readonly SessionEventRecord[], playerId?: string): string[] {
  return events
    .filter((ev) => ev.visibleTo === null || ev.visibleTo === playerId)
    .map(formatEventForPrompt)
    .filter((l): l is string => Boolean(l));
}

function previousRuleTalk(ctx: PromptContext): string {
  const lines = ctx.events
    .filter((ev) => ev.payload.kind === 'rule_question' || ev.payload.isRuleAnswer === true)
    .map(formatEventForPrompt)
    .slice(-5, -1); // 最後は、いま答える質問
  return lines.length > 0 ? `## これまでの質問と答え\n${lines.join('\n')}\n\n` : '';
}

// 質問と違う言葉で書かれた節も見つけるため、単語の検索ではなくLLMに節を選ばせる
export function buildRulePickMessages(ctx: PromptContext, question: string, titles: readonly string[]): ChatMessage[] {
  return [
    {
      role: 'system',
      content: `あなたはTRPGのルールブックの索引係です。質問に答えるために読むべき節を、下の一覧から関係の深い順に最大6個選び、番号だけをJSONで返してください。質問と節の言葉が違っても、意味で選んでください。関係する節がなければ [] にしてください。
次のJSONだけを出力する: {"refs":[1,2]}

${titles.map((t, i) => `${i + 1} ${t}`).join('\n')}`,
    },
    { role: 'user', content: `${previousRuleTalk(ctx)}質問: ${question}` },
  ];
}

// ルール質問への回答。答えは全員に見えるため、シナリオと記憶は渡さない
export function buildRuleAnswerMessages(
  ctx: PromptContext,
  question: { characterName: string | null; text: string },
  ruleData: string,
  sections: ReadonlyArray<{ title: string; text: string }>,
): ChatMessage[] {
  const asker = ctx.members.filter((m) => m.character && m.character.name === question.characterName);
  return [
    {
      role: 'system',
      content: [
        `あなたはTRPG『エモクロアTRPG』のルールを初心者に教える案内役です。
- 渡された「ルールの数値」と「ルールブック」に書かれていることだけで答える。食い違うときは「ルールの数値」を優先する
- 書かれていないことは推測せず、「ルールブックでは見つかりませんでした。ホストに確認してください」と答える
- 結論を最初に書き、全体を300字以内にする。原文を写さず、自分の言葉で説明する
- 日本語だけで書く。Markdownの記号は使わない
- 物語の展開、秘密、シナリオの内容を聞かれたら、ルール質問では答えられないと伝える

次のJSONオブジェクトだけを出力する。refs には、答えの根拠にした「ルールブック」の節の番号だけを入れる。使っていなければ [] にする。
{"segments":[{"speaker":"narration","text":"答え"}],"refs":[1]}`,
        `## ルールの数値\n${ruleData}`,
        ctx.quickstart ? '## このセッションの設定\nクイックスタート有効（ベース技能と〈∞共鳴〉だけで遊ぶ。共鳴感情の一致は使わない）' : '',
        ctx.houseRules ? `## ハウスルール（最優先）\n${ctx.houseRules}` : '',
        asker.length > 0 ? buildPcSummaryBlock(asker, ctx.customSkills, false) : '',
        `## ルールブック\n${sections.map((s, i) => `[${i + 1}] ${s.title}\n${s.text}`).join('\n\n') || '（該当する節なし）'}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    {
      role: 'user',
      content: `${previousRuleTalk(ctx)}## ルール質問への回答\n次の質問に、指定したJSONだけで答えてください。\n質問: ${question.text}`,
    },
  ];
}

export function formatRoundDirective(round: RoundView): string {
  const { participants } = round.state;
  const current = participants.find((p) => p.id === round.currentId);
  const focused = participants.filter((p) => p.reactionFocus).map((p) => p.name);
  return [
    `【ラウンド進行】第${round.state.round}ラウンド。終了条件: ${round.endCondition}（満たしたら end_round を呼ぶ）。`,
    current
      ? `直前の行動の結果を描写し、次の手番の「${current.name}」だけに行動を求める。`
      : `PC全員の手番が終わった。敵やNPCの行動を描写してから、次のラウンドの最初の手番の「${participants[0]?.name ?? ''}」だけに行動を求める。`,
    focused.length > 0 ? `リアクション専念中: ${focused.join('、')}（回避回数+1、防御の軽減量は成功数×2）。` : '',
  ].join('');
}

// PCが分かれているときだけ、PCごとの場面を並べる
function pcScenes(ctx: PromptContext): { label: string; split: boolean } {
  const list = ctx.members.flatMap((m) =>
    m.character ? [{ name: m.character.name, scene: ctx.charScenes[m.character.id] ?? ctx.sceneTitle }] : [],
  );
  const split = new Set(list.map((x) => x.scene)).size > 1;
  return { split, label: split ? list.map((x) => `${x.name}は「${x.scene}」`).join('、') : (list[0]?.scene ?? ctx.sceneTitle) };
}

// gate には秘匿ハンドアウトや秘密メッセージを渡さない（spec.md 6.6節）
function recentPublicLogs(ctx: PromptContext): string[] {
  return ctx.events
    .filter((ev) => ev.visibleTo === null && ev.type !== 'dl_secret' && ev.type !== 'dl_instruction')
    .slice(-18)
    .map(formatEventForPrompt)
    .filter((l): l is string => Boolean(l));
}

function formatSceneList(scenes: readonly ScenarioCatalogScene[]): string {
  return scenes.map((s) => `- ${s.name}${s.note ? `: ${s.note}` : ''}`).join('\n');
}

// 判定がすべて終わった直後に、判定の結果で移動できたPCの場面だけを確かめる
export function buildSceneMessages(ctx: PromptContext): ChatMessage[] {
  const pcNames = ctx.members.map((m) => m.character?.name).filter((n): n is string => Boolean(n));
  const logs = recentPublicLogs(ctx).join('\n');
  // 「最初に振ったときの行き先」などは場面の一覧に書かれていないため、ダイスを振ったときだけ本文も渡す
  const diceRolled = ctx.events.findLastIndex((e) => e.type === 'dice_rolled') > ctx.events.findLastIndex((e) => e.type === 'dl_narration');
  const body = diceRolled ? scenarioBodyFor(ctx, pcScenes(ctx).label, logs, 3600) : '';
  return [
    {
      role: 'system',
      content: `あなたは『エモクロアTRPG』の場面係です。描写は書きません。
会話のログを読み、直前の【判定結果】を反映したあとに各PCがいる場面を、次のJSONオブジェクトだけで答えます。前後に説明やコードフェンスを付けません。

{"scenes":{${pcNames.map((n) => `${JSON.stringify(n)}:"場面名"`).join(',')}}}

決め方:
- 現在の場面: ${pcScenes(ctx).label}
- 別の場所へ移る行動を宣言し、そのための判定に成功したPCは移動先。失敗したPCは現在の場面のまま
- 【ダイス】で移るとき以外、移動を宣言していないPCは現在の場面のまま。ただし、移動できたPCの宣言で一緒に移動するとされたPCは同じ移動先
- 調べる、聞く、話すなど、その場でする行動では移動しない
- 最後の【DL】より後に【ダイス】があり、シナリオで出目ごとに行き先が決まっていれば、出目に合う場面。シナリオに「振った人だけが移る」と書かれていなければ、振った人と同じ場面にいたPCは、宣言していなくても全員同じ移動先にする
- 最初に振ったときなど、出目に関係なく行き先が決まっている場合は、出目よりその行き先を優先する。現在の場面が導入なら、シナリオ本文で導入の直後に描写される場面へ移る

場面の一覧（この名前だけを使う）:
${formatSceneList(ctx.scenes)}${body ? `\n\n## シナリオ本文\n${body}` : ''}`,
    },
    {
      role: 'user',
      content: `${logs}\n\n各PCがいまいる場面のJSONオブジェクトだけを出力してください。`,
    },
  ];
}

// 判定を重ねて進める数値。1回の判定ごとに base を足し、plusSuccesses なら成功数も足す
export interface Gauge {
  name: string;
  before: number;
  after: number;
  goal: number;
  reached: boolean;
  base: string;
  plusSuccesses: boolean;
  needsSuccess: boolean;
}

// 名前ごとに最後の値を返す
export function currentGauges(events: readonly SessionEventRecord[]): Gauge[] {
  const byName = new Map<string, Gauge>();
  for (const ev of events) if (ev.type === 'gauge_changed') byName.set(String(ev.payload.name), ev.payload as unknown as Gauge);
  return [...byName.values()];
}

// gateはPLの行動しか見ないため、描写が自分で共鳴判定の場面まで進むと判定が抜ける（spec.md 6.6節）
export function buildResonanceMessages(
  ctx: PromptContext,
  candidates: ReadonlyArray<{ mark: { raw: string }; context: string; done: boolean }>,
): ChatMessage[] {
  const recentLogs = recentPublicLogs(ctx);
  return [
    {
      role: 'system',
      content: `あなたは『エモクロアTRPG』の共鳴判定係です。描写は書きません。
会話の最後の【DL】の描写で、シナリオに共鳴判定が指定された場面にPCが着いたかを、次のJSONオブジェクトだけで答えます。前後に説明やコードフェンスを付けません。

{"situation":"最後の【DL】でPCがいる場所と、目の前にいるもの",${ctx.scenes.length > 0 ? '"scene":"場面名",' : ''}"line":番号}

決め方:
- line には、いま振るべき共鳴判定の番号を一覧から選ぶ。なければ 0
- 指定の直前に書かれた出来事が、描写でもう起きていれば選ぶ。これから起きることや、別の部屋の指定は選ばない
- 「判定済み」の指定は、PCがその場所を出て入り直し、シナリオがもう一度判定を求めているときだけ選ぶ
- 同じ内容の指定が複数あれば、いまの状況に合う方を選ぶ
${ctx.scenes.length > 0 ? `- scene には、最後の【DL】でPCがいる場面を次の名前から選ぶ\n${formatSceneList(ctx.scenes)}\n` : ''}
## 共鳴判定の一覧
${candidates.map((c, i) => `${i + 1}. ${c.done ? '（判定済み）' : ''}${c.mark.raw}\n   直前の文: ${c.context}`).join('\n')}

## シナリオ本文
${scenarioBodyFor(ctx, pcScenes(ctx).label, recentLogs.slice(-4).join('\n'), 3000)}`,
    },
    {
      role: 'user',
      content: `${recentLogs.join('\n')}\n\n現在の場面: ${pcScenes(ctx).label}\n\nいま振るべき共鳴判定のJSONオブジェクトだけを出力してください。`,
    },
  ];
}

// 数えさせないと、シナリオの終了条件に届いたかを誰も判断できず、同じ展開をくり返す（spec.md 6.7節）
export function buildProgressMessages(ctx: PromptContext): ChatMessage[] {
  const recentLogs = recentPublicLogs(ctx);
  const active = currentGauges(ctx.events).filter((g) => !g.reached);
  return [
    {
      role: 'system',
      content: `あなたは『エモクロアTRPG』の進行係です。描写は書きません。
シナリオには「怪異の共鳴レベルを10にすると勝利」「合計3成功するまで判定をくり返す」「敵のHPを0にする」のように、判定を何回か重ねて数値が決まった値に届くと先へ進む場面があります。いま進めている場面がそれに当たるかと、数値の数え方を、次のJSONオブジェクトだけで答えます。前後に説明やコードフェンスを付けません。

{"section":"最後の戦い","condition":"怪異の共鳴レベルを10にする","gauge":{"name":"怪異の共鳴レベル","start":1,"goal":10,"base":"1D3","plus_successes":true,"needs_success":false}}
{"section":"金庫","condition":"合計3成功するまで判定する","gauge":{"name":"金庫の解錠","start":0,"goal":3,"base":"0","plus_successes":true,"needs_success":false}}
{"section":"聞き込み","condition":"なし","gauge":null}

決め方:
- section には、直前の判定が行われた場面の見出しを、シナリオ本文から選んで書く。会話が見出しの内容まで進んでいれば、その見出しを選ぶ
- condition には、その見出しの下に書かれた、数値を重ねる条件を短く写す。なければ "なし"
- いま進めている場面に、数値を重ねる条件がシナリオに書かれていなければ {"gauge":null}。1回の判定で結果が決まる場面も null。条件を自分で作らない
- 直前の判定の成功と失敗は、答えに影響しない。失敗していても、数値を重ねる場面なら数え方を答える
- name は数えるものの名前。PLに見せるため、真相や結末が分かる言葉を入れない。同じ種類の場面が何回もあるときは「骨拾い2回目」のように区別する
- goal はシナリオに書かれた値。HPなど減るものは「受けたダメージの合計」として数え、goal を最大値にする
- start は数え始める前の値。シナリオに書かれていなければ、共鳴レベルは1、それ以外は0
- base は、PCの判定1回ごとに増える量。数か「1D3」の形で書く。怪異が自分で行う共鳴判定の上昇値もここに書く。「合計3成功するまで」のように成功数だけを合計する場面なら "0"
- plus_successes は、PCの成功数も足すなら true
- needs_success は、PCの判定が失敗したら増えないなら true。失敗しても base が増えるなら false
- PCの共鳴レベル、HP、MPは別に管理しているので数えない

## シナリオ本文
${scenarioBodyFor(ctx, pcScenes(ctx).label, recentLogs.slice(-4).join('\n'), 3000)}`,
    },
    {
      role: 'user',
      content: `${recentLogs.join('\n')}\n\n現在の場面: ${pcScenes(ctx).label}
数えている途中のもの: ${active.map((g) => `${g.name} ${g.after}/${g.goal}（続きなら同じ name を使う）`).join('、') || 'なし'}

いまの場面で数える数値のJSONオブジェクトだけを出力してください。`,
    },
  ];
}

// 達成の指示は、達成後の最初の描写にだけ渡す
export function formatGaugeDirective(events: readonly SessionEventRecord[]): string {
  const last = events.findLastIndex((e) => e.type === 'gauge_changed');
  if (last < 0) return '';
  const g = events[last]!.payload as unknown as Gauge;
  if (!g.reached) {
    return `【進み具合】「${g.name}」は${g.after}/${g.goal}。まだ届いていない。何をすれば進むかをPLに分かるように示し、前と違う描写で進んだ手応えを伝える。数値と「進み具合」の文字は画面に別に出るので、描写に書かない。`;
  }
  const described = events.slice(last).some((e) => e.type === 'dl_narration' && e.payload.isRuleAnswer !== true);
  return described
    ? ''
    : `【進み具合・最優先】「${g.name}」が${g.goal}に届き、この場面の条件を満たした。同じ判定や頼みごとをくり返さず、シナリオで条件を満たしたときに進むと書かれている展開を、いま描写する。`;
}

// 出力の直前に置かないと、出目と違う部屋を描写する
function formatDiceDirective(ctx: PromptContext, currentScene: string): string {
  const { events } = ctx;
  const last = events.findLastIndex((e) => e.type === 'dl_narration' && e.payload.isRuleAnswer !== true);
  const dice = events.slice(last + 1).findLast((e) => e.type === 'dice_rolled');
  if (!dice) return '';
  const note = ctx.scenes.find((s) => s.name === currentScene)?.note;
  return `【ダイスの結果・最優先】${formatEventForPrompt(dice)}。振ったあとにPCがいる場面は「${currentScene}」${note ? `（${note}）` : ''}。移動先としてこの場面だけを描写し、ほかの部屋の景色や人物を出さない。`;
}

export function buildGateMessages(ctx: PromptContext, target?: string): ChatMessage[] {
  const pcNames = ctx.members.map((m) => m.character?.name).filter((n): n is string => Boolean(n));
  const npcNames = ctx.npcs.map((n) => n.name);
  const currentScene = pcScenes(ctx).label;
  const recentLogs = recentPublicLogs(ctx);

  const scenarioExcerpt = scenarioBodyFor(
    ctx,
    currentScene,
    recentLogs.slice(-4).join('\n'),
    3000,
  );

  // 場面一覧のないシナリオでは、場面を答えさせない
  const hasScenes = ctx.scenes.length > 0;
  const sceneKey = hasScenes ? '"move":{"pcs":["移動するPC名"],"to":"場面名","after_check":false},' : '';
  const sceneRule = hasScenes
    ? `
move の決め方（どの check でも必ず入れる）:
- 行動を終えると別の場面にいるPCを pcs に並べ、移動先を to に入れる。「2人で」「一緒に」と名前を挙げられたPCも pcs に入れる
- after_check は、判定に成功しないと移動先に入れないとき（鍵のかかった扉をこじ開ける、見張りの目を盗んで忍び込むなど）だけ true。入ったあとの行動に判定が要るだけなら false
- だれも移動しなければ "move":null
- to は次の一覧の名前から選ぶ
${formatSceneList(ctx.scenes)}
`
    : '';

  const system = `あなたは『エモクロアTRPG』の判定係です。描写は書きません。
会話の最後のPLの発言（PCを指定されたときは、そのPCの最後の行動宣言）について、判定が要るかを決め、次のいずれかのJSONオブジェクトだけを出力します。前後に説明やコードフェンスを付けません。

{${sceneKey}"check":"none"}
{${sceneKey}"check":"skill","character":"PC名","skills":["技能名","代わりのベース技能"],"dice_bonus":0,"required_successes":1}
{${sceneKey}"check":"opposed","a":{"name":"PCまたはNPC名","skill":"技能名"},"b":{"name":"PCまたはNPC名","skill":"技能名"},"defender":"b"}
{${sceneKey}"check":"resonance","targets":["PC名"],"strength":5,"increase":1,"emotion":"感情名"}
{${sceneKey}"check":"possession","target":"PC名","strength":5,"emotion":"感情名"}
{${sceneKey}"check":"dice","character":"PC名","count":1,"sides":6}

決め方:
1. PLの行動でシナリオの場面に入り、その場面に共鳴判定が指定されていれば resonance。値はシナリオの指定どおり、targets はその場にいる共鳴者全員
2. 怪異が憑依を試みる場面が指定されていれば possession
3. 攻撃と回避、説得と看破、逃げと追跡など、人物同士の勝敗を争う場合は opposed（defender は守備側 "a" / "b" / なし "none"）
4. シナリオで判定が指定されている行動、または結果が不確かな行動（探す、調べる、聞き耳を立てる、説得する、隠れる、追いかけるなど）は skill。技能はPCが持つものか同じ系統のベース技能を選ぶ
5. サイコロを振ると宣言し、シナリオで「1D6を振る」のように出目で行き先や結果が決まる行動は dice（count は個数、sides は面の数）。ほかの行動には使わない
6. 簡単な行動、見回せば誰でも分かること、会話や質問だけの発言は none
${sceneRule}
注意:
- 使えるPC名: ${pcNames.join('、') || 'なし'}
- NPC名: ${npcNames.join('、') || 'なし'}
- emotion には感情名（例: 孤独）を入れる
- ${ctx.quickstart ? 'クイックスタート有効のため、skills はベース技能を優先する' : '通常ルール'}

${buildPcSummaryBlock(ctx.members, ctx.customSkills, false)}

## シナリオ概要と現在の場面
タイトル: ${ctx.title}
現在の場面: ${currentScene}
概要: ${ctx.scenarioSummary || '（なし）'}
${formatMysteries(ctx.mysteries)}
${scenarioExcerpt ? `\n## シナリオ本文（判定条件の参照用）\n${scenarioExcerpt}` : ''}`;

  // 出力の直前に置かないと、同行するPCと、成功するまで入れない場所と、移動先の共鳴判定の扱いを間違えやすい
  const sceneReminder = hasScenes
    ? '\nmove の注意: 「〇〇と2人で」「〇〇と一緒に」移動するときは、宣言した本人と〇〇の両方を pcs に入れる。〇〇がいま別の場面にいても入れる。判定に成功しないと入れない場所なら after_check を true にする。移動先の場面に共鳴判定が指定されていて、そのPCがまだ判定していなければ、check は resonance にする。'
    : '';

  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: `${recentLogs.join('\n') || '（まだ発言がありません）'}\n\n${target ? `「${target}」の最後の行動宣言について、判定のJSONオブジェクトだけを出力してください。ほかのPCの行動は別に確認するので、判定の対象にしません。` : '最後のPLの発言について、判定のJSONオブジェクトだけを出力してください。'}${sceneReminder}`,
    },
  ];
}

export function buildNarrationMessages(ctx: PromptContext): ChatMessage[] {
  const pcNames = ctx.members.map((m) => m.character?.name).filter((n): n is string => Boolean(n));

  // 優先度1〜5: 削らない固定部分（spec.md 6.1節）
  const roleBlock = `あなたは『エモクロアTRPG』のディーラー（DL）です。日本語だけでセッションを進行し、情景やNPCを描写します。

# 共鳴者（PC）を動かさない
- PCは ${pcNames.map((n) => `「${n}」`).join('、') || '参加者のキャラクター'}。PCのセリフ、心の声、表情、沈黙、反応、行動の続きは書かない。PCを動かすのはPLだけ
- speaker にPCの名前を使わない。PCは npc ではない
- PCに質問や呼びかけが向いたら、答えを作らず、そのPCのPLに委ねる

# 出力形式（厳守）
次のJSONオブジェクトだけを出力する。前後に説明やコードフェンスを付けない。
{"segments":[{"speaker":"narration","text":"地の文"},{"speaker":"npc:NPC名","expression":"通常|喜|怒|哀|驚","style":"話し方","text":"セリフ"}]}
- speaker は "narration" か "npc:NPC名"
- その場にNPCがいなければ narration の1要素以上で返す
- 日本語だけで書く。英単語や中国語を混ぜない`;

  const rulesBlock = `## ルールの要点
- 判定の要否とダイスはサーバーが処理するため、自分でダイスを振らず、判定値も計算しない
- 直前の【判定結果】がある場合は、その結果に沿った描写だけを行う
- 直前の【ダイス】がある場合は、シナリオでその出目に決められた結果を描写する。【ダイス】がなければ、サイコロの出目や行き先を決めない
- シナリオ本文の「共鳴判定（強度…）」の行（★が付くこともある）まで描写が進んだら、その行だけを最後の区切りに書いて止める。サーバーが画面から除き、判定を依頼する。成功・失敗の描写は書かない
- それ以外の、※や▼の行、技能名、強度など、DL向けの指示は描写に書かない
- 前回の【DL】のあとに行動宣言が複数ある場合は、全員分の結果を描写する
- 直近のログの【DL】と同じセリフ、仕草、展開をくり返さない。毎回、新しい情報か変化を1つ以上入れて場面を先へ進める
- ファンブルやダメージ、MP消費、状態付与、秘密送信、情報公開、記憶すべき事実はツールで反映する
- ${ctx.quickstart ? 'クイックスタート有効（ベース技能と〈∞共鳴〉のみで進行）' : '通常ルール'}${ctx.houseRules ? `\n- ハウスルール: ${ctx.houseRules}` : ''}`;

  const pcBlock = buildPcSummaryBlock(ctx.members, ctx.customSkills, true);

  // 禁じてもLLMは秘密を描写に書くため、中身は本人への個別返信のときだけ渡す（spec.md 6.5節）
  const replyTo = ctx.secretReplyTo?.playerId;
  const secretSection = ctx.secretHandouts
    .map((s) => {
      const who = s.characterName ?? s.playerName;
      return s.playerId === replyTo
        ? `## ${who} の秘匿情報（ほかのPLは知らない）\n${s.text}`
        : `- ${who} には本人のPLだけが知る秘密がある。過去や記憶に話が及んだら、内容を作らずPLに委ねる`;
    })
    .join('\n');

  const recentRaw = visibleLogs(ctx.events, replyTo);

  const { label: currentScene, split } = pcScenes(ctx);
  const scenarioExcerpt = scenarioBodyFor(
    ctx,
    currentScene,
    recentRaw.slice(-6).join('\n'),
    3600,
  );

  const scenarioBlock = [
    '## シナリオと現在の場面',
    `タイトル: ${ctx.title}`,
    `現在の場面: ${currentScene}${split ? '\nPCが別々の場所にいる。どの場所の描写かが分かるように書き、その場にいないPCには見聞きさせない' : ''}`,
    ctx.scenarioSummary ? `概要: ${ctx.scenarioSummary}` : '',
    ctx.publicHandout ? `公開ハンドアウト: ${ctx.publicHandout}` : '',
    formatMysteries(ctx.mysteries),
    formatNpcs(ctx.npcs),
    scenarioExcerpt ? `### シナリオ本文\n${scenarioExcerpt}` : '',
    secretSection,
  ]
    .filter(Boolean)
    .join('\n\n');

  const summaryMems = ctx.memories.filter((m) => m.kind === 'summary');
  const factMems = ctx.memories.filter((m) => m.kind === 'fact');
  const npcMems = ctx.memories.filter((m) => m.kind === 'npc');
  const memoryBlock =
    ctx.memories.length > 0
      ? [
          '## 記憶',
          summaryMems.length > 0 ? `### これまでの要約\n${summaryMems.map((m) => m.content).join('\n')}` : '',
          factMems.length > 0 ? `### 確定した事実\n${factMems.map((m) => `- ${m.content}`).join('\n')}` : '',
          npcMems.length > 0 ? `### NPCメモ\n${npcMems.map((m) => `- ${m.content}`).join('\n')}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '';

  const systemContent = [roleBlock, rulesBlock, pcBlock, scenarioBlock, memoryBlock]
    .filter(Boolean)
    .join('\n\n');

  // 優先度6: コンテキストの残りに収まる直近ログだけを入れる
  const budgetTokens = Math.max(1200, Math.floor(ctx.contextLength * 0.65) - estimateTokens(systemContent));
  const selectedLogs: string[] = [];
  let usedTokens = 0;
  for (let i = recentRaw.length - 1; i >= 0; i--) {
    const line = recentRaw[i]!;
    const cost = estimateTokens(line) + 2;
    if (selectedLogs.length > 0 && usedTokens + cost > budgetTokens) break;
    selectedLogs.unshift(line);
    usedTokens += cost;
  }

  const directives: string[] = [];
  const latestInstructions = ctx.events
    .filter((ev) => ev.type === 'dl_instruction')
    .slice(-3)
    .map((ev) => String(ev.payload.text ?? '').trim())
    .filter(Boolean);
  if (latestInstructions.length > 0) {
    directives.push(`【ホストからの非公開指示】${latestInstructions.join(' / ')}`);
  }
  if (ctx.extraDirective?.trim()) {
    directives.push(`【ホストからの追加指示】${ctx.extraDirective.trim()}`);
  }
  if (ctx.round && !ctx.secretReplyTo) {
    directives.push(formatRoundDirective(ctx.round));
  }
  const diceDirective = ctx.secretReplyTo ? '' : formatDiceDirective(ctx, currentScene);
  if (diceDirective) directives.push(diceDirective);
  if (split && !ctx.secretReplyTo) {
    directives.push(`【PCの居場所・最優先】${currentScene}。別の場面にいるPCを、合流したり同じ場所にいたりするように書かない`);
  }
  const gaugeDirective = ctx.secretReplyTo ? '' : formatGaugeDirective(ctx.events);
  if (gaugeDirective) directives.push(gaugeDirective);
  if (ctx.softenStop) {
    directives.push(
      '【重要・配慮】直前の展開に対してストップが押されました。押した人の名前には触れず、直前の表現や展開を和らげて穏やかに言い直してください。',
    );
  }
  if (ctx.regenerateReminder?.trim()) {
    directives.push(`【修正指示】${ctx.regenerateReminder.trim()}`);
  }
  if (ctx.secretReplyTo) {
    const who = ctx.secretReplyTo.characterName ?? ctx.secretReplyTo.playerName;
    directives.push(
      `【秘密メッセージへの個別返信】直前の発言は ${who}（PL: ${ctx.secretReplyTo.playerName}）からの秘密メッセージです。秘密の内容を他のPLへ漏らさず、このPL本人だけに向けた簡潔な返答をJSONで返してください。`,
    );
  }
  // 開始前のルール質問しか記録がなければ、まだ物語は始まっていない
  const started = ctx.events.some(
    (ev) => ev.payload.kind !== 'rule_question' && ev.payload.isRuleAnswer !== true && formatEventForPrompt(ev),
  );

  const userContent = [
    selectedLogs.length > 0 && started ? `## 直近のログ\n${selectedLogs.join('\n')}` : '## 導入\nセッションを開始する最初の描写を書いてください。',
    ...directives,
    '上記の流れに続けて、次のDLの発言を、指定した形式のJSONオブジェクトだけで出力してください。',
  ].join('\n\n');

  return [
    { role: 'system', content: systemContent },
    { role: 'user', content: userContent },
  ];
}
