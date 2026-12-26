import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_SKILLS,
  EMOTIONS,
  applyDamage,
  applyRest,
  applyTreatment,
  changeMp,
  createRound,
  cryptoRng,
  rollFormula,
} from '../../rules/index.ts';
import type { Abilities, AbilityKey, CharacterSkill, Condition, CharacterStatus, SkillDef } from '../../rules/index.ts';
import { generateId } from '../auth.ts';
import { appendEvent, rebuildSessionState, setSessionState } from '../events.ts';
import type { ParsedToolCall, ToolDefinition } from './client.ts';
import { upsertMemory } from './memory.ts';
import type { PromptMember } from './prompt.ts';
import type { ScenarioCatalogScene } from '../scenario-catalog.ts';

export const NARRATION_TOOL_DEFS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'apply_damage',
      description: 'PCにダメージを与える。式はサーバーが振る。気絶や心肺停止、〈根性〉の確認が必要な場合は結果に含まれる。',
      parameters: {
        type: 'object',
        properties: {
          character: { type: 'string', description: '対象のPC名' },
          formula: { type: 'string', description: '例: 1D3、2D6+1、2' },
          source: { type: 'string', description: 'ダメージの原因' },
        },
        required: ['character', 'formula', 'source'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'heal',
      description: '休息、手当て、医術でPCのHPやMPを回復する。',
      parameters: {
        type: 'object',
        properties: {
          character: { type: 'string', description: '対象のPC名' },
          kind: { type: 'string', enum: ['rest', 'teate', 'ijutsu'] },
          successes: { type: 'integer', minimum: 0, maximum: 20, description: '手当て・医術の成功数（restでは医術の追加成功数）' },
        },
        required: ['character', 'kind'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'change_mp',
      description: 'PCのMPを増減する。0以下になると〈＊自我〉判定の要否が返る。',
      parameters: {
        type: 'object',
        properties: {
          character: { type: 'string' },
          amount: { type: 'integer', description: '増やすときは正、減らすときは負' },
          reason: { type: 'string' },
        },
        required: ['character', 'amount', 'reason'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_condition',
      description: 'PCに状態を付けたり外したりする。',
      parameters: {
        type: 'object',
        properties: {
          character: { type: 'string' },
          condition: { type: 'string', enum: ['気絶', '失神', '心肺停止', '死亡', '逸脱', '憑依'] },
          on: { type: 'boolean' },
        },
        required: ['character', 'condition', 'on'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'start_round',
      description: 'ラウンド進行を始める。サーバーが行動順を並べる。',
      parameters: {
        type: 'object',
        properties: {
          initiative_ability: {
            type: 'string',
            enum: ['身体', '器用', '精神', '五感', '知力', '魅力', '社会', '運勢'],
          },
          plus_skill: { type: 'string', description: '加算する技能名（任意）' },
          end_condition: { type: 'string', description: 'ラウンド終了条件' },
        },
        required: ['initiative_ability', 'end_condition'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'end_round',
      description: '現在のラウンド進行を終える。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_secret',
      description: '特定のPLだけに秘密メッセージを送る。',
      parameters: {
        type: 'object',
        properties: {
          player: { type: 'string', description: '宛先のPL名またはPC名' },
          text: { type: 'string' },
        },
        required: ['player', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'reveal_handout',
      description: '全員向けに情報を公開する。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          text: { type: 'string' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'note_fact',
      description: '忘れないように確定した事実やNPCメモを記憶に残す。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          kind: { type: 'string', enum: ['fact', 'npc'] },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_scenario',
      description: 'シナリオ本文から語句に関連する段落を検索する。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_rules',
      description: '技能・共鳴感情・判定式などのルール数値を検索する。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'end_session',
      description: 'セッションを終了状態に切り替える。',
      parameters: {
        type: 'object',
        properties: {
          outcome: { type: 'string', description: '結末の要約' },
        },
        required: ['outcome'],
      },
    },
  },
];

// シナリオの場面一覧にある場面へだけ切り替えられる。一覧がなければツール自体を渡さない
export function narrationToolDefs(scenes: readonly ScenarioCatalogScene[]): ToolDefinition[] {
  if (scenes.length === 0) return NARRATION_TOOL_DEFS;
  return [
    ...NARRATION_TOOL_DEFS,
    {
      type: 'function',
      function: {
        name: 'change_scene',
        description: [
          '現在の場面と背景画像を切り替える。次の一覧の条件に当てはまり、現在の場面と違うときに、描写と合わせて必ず呼ぶ。',
          ...scenes.map((s) => `- ${s.name}${s.note ? `: ${s.note}` : ''}`),
        ].join('\n'),
        parameters: {
          type: 'object',
          properties: { scene: { type: 'string', enum: scenes.map((s) => s.name) } },
          required: ['scene'],
        },
      },
    },
  ];
}

export interface ToolExecutionContext {
  db: DatabaseSync;
  sessionId: string;
  aiTurnId: string;
  hostPlayerId: string;
  members: PromptMember[];
  customSkills: SkillDef[];
  scenarioBody: string;
  publicHandout: string;
  scenes: ScenarioCatalogScene[];
}

const VALID_CONDITIONS = new Set<Condition>(['気絶', '失神', '心肺停止', '死亡', '逸脱', '憑依']);
const VALID_ABILITIES = new Set<AbilityKey>(['身体', '器用', '精神', '五感', '知力', '魅力', '社会', '運勢']);

function normalizeKey(s: string): string {
  return s.replace(/[\s　＊*〈〉<>★]/g, '').trim();
}

function findMemberByName(members: readonly PromptMember[], rawName: string): PromptMember | undefined {
  const cleaned = normalizeKey(rawName);
  if (!cleaned) return undefined;
  return members.find((m) => {
    if (normalizeKey(m.displayName) === cleaned) return true;
    if (!m.character) return false;
    const full = normalizeKey(m.character.name);
    if (full === cleaned) return true;
    return m.character.name
      .split(/[\s　]+/)
      .some((part) => part.length >= 2 && normalizeKey(part) === cleaned);
  });
}

function searchParagraphs(body: string, query: string): string {
  const qTerms = [...new Set(query.split(/[\s　、,]+/).map((t) => t.trim()).filter(Boolean))];
  const paragraphs = body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length === 0) return 'シナリオ本文は登録されていません。';
  const scored = paragraphs
    .map((p, idx) => ({
      idx,
      p,
      score: qTerms.reduce((acc, term) => acc + (p.includes(term) ? 1 : 0), 0),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx);
  if (scored.length === 0) return `「${query}」に一致する段落は見つかりませんでした。`;
  let out = '';
  for (const item of scored) {
    if (out.length + item.p.length > 1500 && out.length > 0) break;
    out += (out ? '\n\n' : '') + item.p;
  }
  return out;
}

// 権利規定（spec.md 1.2節）に従い、本文ではなく数値・計算式・一覧データのみ検索する
const RULE_NUMERIC_ENTRIES: Array<{ topic: string; text: string }> = [
  { topic: '能力値 HP MP 運勢', text: '7能力値各1〜6・合計25。運勢は1D6。HP最大=身体+10、MP最大=精神+知力。' },
  { topic: '技能判定 成功数 ファンブル シングル ダブル トリプル ミラクル カタストロフ', text: 'ダイス数=技能Lv+ボーナス。D10で判定値以下の個数+出目1の個数-出目10の個数。マイナス=ファンブル、0=失敗、1=成功、2=ダブル、3=トリプル、4〜9=ミラクル、10+=カタストロフ。ダイス数0以下はファンブル。' },
  { topic: '技能 取得 コスト EX ベース 共鳴', text: '技能点30。通常: Lv1=1、Lv2=5、Lv3=15。EX(★): 2、10、30。ベース(＊): Lv1固定0点。∞共鳴: Lv1固定0点、Lv2=5、Lv3=15。' },
  { topic: '共鳴判定 感情マッチング ハウリング 逸脱', text: '判定値=強度(1〜10)。ダイス数=完全一致:∞共鳴Lv×2、ルーツ属性一致:Lv+1、不一致:Lv。成功数1以上で上昇値分増加。成功数3以上でハウリング(1D6)。Lv10以上で逸脱。' },
  { topic: '憑依判定 明け渡し', text: '共鳴判定と同じダイス式だが成否不問で∞共鳴+1、ハウリングなし。成功数が精神以上なら〈＊自我〉判定、失敗で憑依。成功時に明け渡し可。' },
  { topic: '気絶 心肺停止 失神 根性 蘇生 手当て 医術 休息 ダメージ', text: '現在HP半分以上の損失で〈＊生存〉(耐久/根性可)→失敗で気絶(1D10×10分)。HP0以下は根性ありで判定可(成功HP1、成否不問で根性-1)、なしで心肺停止→各R末〈＊生存〉失敗で死亡。MP0以下で〈＊自我〉失敗なら失神(1D10×10分)。休息: HP 1D3(+医術成功数D3)、MP ceil(maxMP/2)。手当て/医術: 成功数D3。' },
  { topic: 'ラウンド イニシアチブ 回避 防御 待機 リアクション', text: 'イニシアチブ降順、同値は1D10昇順。待機はラウンド末尾で昇順。回避は対抗判定(1R1回、危機察知はLv回)。防御は成功数だけ軽減。リアクション専念は手番放棄で回避+1・軽減×2。' },
  { topic: '残響 ハーモニー エコー ノイズゲート', text: 'ハーモニー(判定前): ∞共鳴Lv個ダイス追加。エコー(判定後): 振り直し。ノイズゲート(随時): ∞共鳴-1D3(9以下で逸脱解除)。' },
];

export function searchRuleData(query: string, customSkills: readonly SkillDef[]): string {
  const qTerms = [...new Set(query.split(/[\s　、,〈〉＊*★]+/).map((t) => t.trim()).filter(Boolean))];
  const hits: string[] = [];

  for (const entry of RULE_NUMERIC_ENTRIES) {
    if (qTerms.some((t) => entry.topic.includes(t) || entry.text.includes(t))) {
      hits.push(entry.text);
    }
  }
  const skills = [...DEFAULT_SKILLS, ...customSkills];
  for (const sk of skills) {
    if (qTerms.some((t) => sk.name.includes(t) || sk.group.includes(t))) {
      hits.push(
        `技能〈${sk.name}〉(${sk.group}/${sk.kind}): 能力値=${sk.abilities.join('or')} 式=${sk.formula}${sk.baseSkill ? ` 代替=${sk.baseSkill}` : ''}`,
      );
    }
  }
  for (const em of EMOTIONS) {
    if (qTerms.some((t) => em.name.includes(t) || em.category.includes(t))) {
      hits.push(`感情「${em.name}」（${em.category}）`);
    }
  }
  if (hits.length === 0) return `「${query}」に一致するルール数値データは見つかりませんでした。`;
  return hits.slice(0, 12).join('\n');
}

// AI-DLのツールとホストの操作の両方から呼ぶ
export function startRound(
  db: DatabaseSync,
  sessionId: string,
  pcs: ReadonlyArray<{ id: string; name: string; abilities: Abilities; skills: readonly CharacterSkill[] }>,
  customSkills: readonly SkillDef[],
  input: { ability?: unknown; plusSkill?: unknown; endCondition?: unknown },
  extra: Record<string, unknown> = {},
): { ok: boolean; error?: string; [key: string]: unknown } {
  const ability = String(input.ability ?? '身体') as AbilityKey;
  if (!VALID_ABILITIES.has(ability)) return { ok: false, error: `能力値が不正です: ${ability}` };
  if (rebuildSessionState(db, sessionId).round) return { ok: false, error: 'すでにラウンド進行中です' };
  if (pcs.length === 0) return { ok: false, error: '参加している共鳴者がいません' };
  const plusSkillName = typeof input.plusSkill === 'string' ? normalizeKey(input.plusSkill) : '';
  const plusSkillDef = plusSkillName
    ? [...DEFAULT_SKILLS, ...customSkills].find((s) => normalizeKey(s.name) === plusSkillName || s.id === plusSkillName)
    : undefined;
  const levelOf = (skills: readonly CharacterSkill[], id: string | undefined): number =>
    skills.find((s) => s.skillId === id)?.level ?? 0;

  const { participants } = createRound(
    pcs.map((c) => ({
      id: c.id,
      name: c.name,
      initiative: c.abilities[ability] + levelOf(c.skills, plusSkillDef?.id),
      crisisSenseLevel: levelOf(c.skills, 'kikisatchi'),
    })),
    { initiativeAbility: ability, plusSkillId: plusSkillDef?.id ?? null, rng: cryptoRng },
  );
  const endCondition = String(input.endCondition ?? '').trim() || '戦闘終了';
  appendEvent(db, sessionId, 'round_started', {
    ...extra,
    initiativeAbility: ability,
    plusSkillName: plusSkillDef?.name ?? null,
    endCondition,
    order: participants,
  });
  return {
    ok: true,
    initiativeAbility: ability,
    endCondition,
    order: participants.map((p) => `${p.name}(${p.initiative})`),
    currentTurn: participants[0]!.name,
  };
}

export function executeNarrationTool(
  call: ParsedToolCall,
  ctx: ToolExecutionContext,
): Record<string, unknown> {
  const args = call.args ?? {};
  const rebuilt = rebuildSessionState(ctx.db, ctx.sessionId);

  const getCharState = (member: PromptMember): CharacterStatus | null => {
    if (!member.character) return null;
    return rebuilt.charStates[member.character.id] ?? member.character.state;
  };

  if (call.name === 'apply_damage') {
    const member = findMemberByName(ctx.members, String(args.character ?? ''));
    if (!member?.character) return { ok: false, error: `PCが見つかりません: ${String(args.character ?? '')}` };
    const st = getCharState(member);
    if (!st) return { ok: false, error: 'キャラクター状態が取得できません' };
    const formula = String(args.formula ?? '1D3');
    const source = String(args.source ?? 'ダメージ');
    let rolled: { rolls: number[]; total: number };
    try {
      rolled = rollFormula(formula, cryptoRng);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'ダイス式が不正です' };
    }
    const applied = applyDamage(st, rolled.total);
    appendEvent(ctx.db, ctx.sessionId, 'stat_adjusted', {
      characterId: member.character.id,
      characterName: member.character.name,
      actorPlayerId: 'ai-dl',
      actorName: 'AI-DL',
      aiTurnId: ctx.aiTurnId,
      changes: {
        hp: applied.status.hp,
        conditions: applied.status.conditions,
      },
      damage: rolled.total,
      rolls: rolled.rolls,
      reason: `${source}（${formula}=${rolled.total}）`,
    });
    return {
      ok: true,
      character: member.character.name,
      damage: rolled.total,
      rolls: rolled.rolls,
      hp: `${applied.status.hp}/${applied.status.maxHp}`,
      conditions: applied.status.conditions,
      needsUnconsciousnessCheck: applied.needsUnconsciousnessCheck,
      unconsciousnessSkills: applied.unconsciousnessSkills,
      canUseKonjo: applied.canUseKonjo,
      needsCardiacArrestRound: applied.needsCardiacArrestRound,
    };
  }

  if (call.name === 'heal') {
    const member = findMemberByName(ctx.members, String(args.character ?? ''));
    if (!member?.character) return { ok: false, error: `PCが見つかりません: ${String(args.character ?? '')}` };
    const st = getCharState(member);
    if (!st) return { ok: false, error: 'キャラクター状態が取得できません' };
    const kind = String(args.kind ?? 'teate');
    const successes = Math.max(0, Math.trunc(Number(args.successes ?? 1)));
    if (kind === 'rest') {
      const res = applyRest(st, Math.max(0, Math.trunc(Number(args.successes ?? 0))), cryptoRng);
      appendEvent(ctx.db, ctx.sessionId, 'stat_adjusted', {
        characterId: member.character.id,
        characterName: member.character.name,
        actorPlayerId: 'ai-dl',
        actorName: 'AI-DL',
        aiTurnId: ctx.aiTurnId,
        changes: { hp: res.status.hp, mp: res.status.mp },
        reason: `休息（HP+${res.hpHealed}, MP+${res.mpHealed}）`,
      });
      return {
        ok: true,
        character: member.character.name,
        hpHealed: res.hpHealed,
        mpHealed: res.mpHealed,
        hp: `${res.status.hp}/${res.status.maxHp}`,
        mp: `${res.status.mp}/${res.status.maxMp}`,
      };
    }
    const res = applyTreatment(st, successes, cryptoRng);
    const nextConditions = res.status.hp >= 1
      ? res.status.conditions.filter((c) => c !== '心肺停止')
      : res.status.conditions;
    appendEvent(ctx.db, ctx.sessionId, 'stat_adjusted', {
      characterId: member.character.id,
      characterName: member.character.name,
      actorPlayerId: 'ai-dl',
      actorName: 'AI-DL',
      aiTurnId: ctx.aiTurnId,
      changes: { hp: res.status.hp, conditions: nextConditions },
      reason: `${kind === 'ijutsu' ? '医術' : '手当て'}（成功数${successes}→HP+${res.healed}）`,
    });
    return {
      ok: true,
      character: member.character.name,
      hpHealed: res.healed,
      rolls: res.rolls,
      hp: `${res.status.hp}/${res.status.maxHp}`,
      conditions: nextConditions,
    };
  }

  if (call.name === 'change_mp') {
    const member = findMemberByName(ctx.members, String(args.character ?? ''));
    if (!member?.character) return { ok: false, error: `PCが見つかりません: ${String(args.character ?? '')}` };
    const st = getCharState(member);
    if (!st) return { ok: false, error: 'キャラクター状態が取得できません' };
    const amount = Math.trunc(Number(args.amount ?? 0));
    const reason = String(args.reason ?? 'MP増減');
    const res = changeMp(st, amount);
    appendEvent(ctx.db, ctx.sessionId, 'stat_adjusted', {
      characterId: member.character.id,
      characterName: member.character.name,
      actorPlayerId: 'ai-dl',
      actorName: 'AI-DL',
      aiTurnId: ctx.aiTurnId,
      changes: { mp: res.status.mp },
      reason: `${reason}（${amount >= 0 ? `+${amount}` : amount}）`,
    });
    return {
      ok: true,
      character: member.character.name,
      mp: `${res.status.mp}/${res.status.maxMp}`,
      needsFaintCheck: res.needsFaintCheck,
    };
  }

  if (call.name === 'set_condition') {
    const member = findMemberByName(ctx.members, String(args.character ?? ''));
    if (!member?.character) return { ok: false, error: `PCが見つかりません: ${String(args.character ?? '')}` };
    const st = getCharState(member);
    if (!st) return { ok: false, error: 'キャラクター状態が取得できません' };
    const cond = String(args.condition ?? '') as Condition;
    if (!VALID_CONDITIONS.has(cond)) return { ok: false, error: `未対応の状態: ${cond}` };
    const on = Boolean(args.on);
    const nextConditions = on
      ? [...new Set([...st.conditions, cond])]
      : st.conditions.filter((c) => c !== cond);
    appendEvent(ctx.db, ctx.sessionId, 'stat_adjusted', {
      characterId: member.character.id,
      characterName: member.character.name,
      actorPlayerId: 'ai-dl',
      actorName: 'AI-DL',
      aiTurnId: ctx.aiTurnId,
      changes: { conditions: nextConditions },
      reason: `状態「${cond}」を${on ? '付与' : '解除'}`,
    });
    return { ok: true, character: member.character.name, conditions: nextConditions };
  }

  if (call.name === 'start_round') {
    return startRound(
      ctx.db,
      ctx.sessionId,
      ctx.members.flatMap((m) => m.character ?? []),
      ctx.customSkills,
      { ability: args.initiative_ability, plusSkill: args.plus_skill, endCondition: args.end_condition },
      { aiTurnId: ctx.aiTurnId },
    );
  }

  if (call.name === 'change_scene') {
    const sceneTitle = String(args.scene ?? '').normalize('NFC').trim();
    if (!ctx.scenes.some((s) => s.name === sceneTitle)) return { ok: false, error: `場面が見つかりません: ${sceneTitle}` };
    if (sceneTitle !== rebuilt.sceneTitle) {
      appendEvent(ctx.db, ctx.sessionId, 'scene_changed', { aiTurnId: ctx.aiTurnId, sceneTitle });
    }
    return { ok: true, sceneTitle };
  }

  if (call.name === 'end_round') {
    appendEvent(ctx.db, ctx.sessionId, 'round_ended', { aiTurnId: ctx.aiTurnId });
    return { ok: true };
  }

  if (call.name === 'send_secret') {
    const member = findMemberByName(ctx.members, String(args.player ?? ''));
    const text = String(args.text ?? '').trim();
    if (!member || !text) return { ok: false, error: '宛先または本文が不正です' };
    appendEvent(
      ctx.db,
      ctx.sessionId,
      'dl_secret',
      {
        aiTurnId: ctx.aiTurnId,
        targetPlayerId: member.playerId,
        targetPlayerName: member.displayName,
        text,
      },
      member.playerId,
    );
    return { ok: true, sentTo: member.displayName };
  }

  if (call.name === 'reveal_handout') {
    const id = String(args.id ?? '').trim() || generateId();
    const title = String(args.title ?? id).trim();
    const text = String(args.text ?? ctx.publicHandout ?? '').trim();
    appendEvent(ctx.db, ctx.sessionId, 'handout_revealed', {
      aiTurnId: ctx.aiTurnId,
      id,
      title,
      text,
    });
    return { ok: true, id, title };
  }

  if (call.name === 'note_fact') {
    const text = String(args.text ?? '').trim();
    const kind = args.kind === 'npc' ? 'npc' : 'fact';
    if (!text) return { ok: false, error: 'text が空です' };
    const mem = upsertMemory(ctx.db, ctx.sessionId, { kind, content: text });
    return { ok: true, memoryId: mem.id, kind };
  }

  if (call.name === 'search_scenario') {
    return { ok: true, result: searchParagraphs(ctx.scenarioBody, String(args.query ?? '')) };
  }

  if (call.name === 'search_rules') {
    return { ok: true, result: searchRuleData(String(args.query ?? ''), ctx.customSkills) };
  }

  if (call.name === 'end_session') {
    const outcome = String(args.outcome ?? '終了').trim();
    setSessionState(ctx.db, ctx.sessionId, 'ended', { aiTurnId: ctx.aiTurnId, outcome });
    return { ok: true, state: 'ended', outcome };
  }

  return { ok: false, error: `未対応のツール: ${call.name}` };
}
