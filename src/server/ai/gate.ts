import { findEmotion, getSkillCatalog, rollFormula } from '../../rules/index.ts';
import type { Rng, SkillDef } from '../../rules/index.ts';
import { requestChatCompletion, type ChatMessage } from './client.ts';
import { findForeign, parseJsonRelaxed, type ResonanceMark } from './parser.ts';
import type { LlmRuntimeConfig } from './presets.ts';
import { buildGateMessages, buildProgressMessages, buildResonanceMessages, buildSceneMessages, type Gauge, type PromptContext } from './prompt.ts';

export interface GatePcInfo {
  playerId: string;
  characterId: string;
  characterName: string;
}

export interface GateValidationContext {
  pcs: GatePcInfo[];
  npcs: Array<{ id: string; name: string }>;
  customSkills: SkillDef[];
}

export type ValidatedGateDecision =
  | { check: 'none' }
  | {
      check: 'skill';
      target: GatePcInfo;
      skillId: string;
      skillName: string;
      specialty?: string;
      diceBonus: number;
      requiredSuccesses: number;
    }
  | {
      check: 'resonance';
      targets: GatePcInfo[];
      strength: number;
      increase: number;
      emotion: string;
    }
  | {
      check: 'possession';
      target: GatePcInfo;
      strength: number;
      emotion: string;
    }
  | {
      check: 'opposed';
      a: { isPc: boolean; pc?: GatePcInfo; npcName?: string; skillId: string; skillName: string; specialty?: string };
      b: { isPc: boolean; pc?: GatePcInfo; npcName?: string; skillId: string; skillName: string; specialty?: string };
      defender: 'a' | 'b' | 'none';
    }
  | { check: 'dice'; target: GatePcInfo; count: number; sides: number };

function normalizeName(s: string): string {
  return s.replace(/[＊*〈〉<>★［］\[\]\s　]/g, '').trim();
}

function findPc(name: string, pcs: readonly GatePcInfo[]): GatePcInfo | undefined {
  const cleaned = normalizeName(name);
  if (!cleaned) return undefined;
  const full = pcs.find((pc) => normalizeName(pc.characterName) === cleaned);
  if (full) return full;
  // 姓か名だけの答えは、当てはまるPCが1人のときだけ受け付ける（同じ姓のPCを取り違えない）
  const partial = pcs.filter((pc) => pc.characterName.split(/[\s　]+/).map(normalizeName).includes(cleaned));
  return partial.length === 1 ? partial[0] : undefined;
}

function findSkillDef(
  rawSkill: string,
  catalog: readonly SkillDef[],
): { skill: SkillDef; specialty?: string } | undefined {
  const parts = rawSkill.split(/[:：]/);
  const head = normalizeName(parts[0] ?? rawSkill);
  const specialty = parts[1]?.trim() || undefined;
  const skill = catalog.find(
    (s) => normalizeName(s.name) === head || s.id === head,
  );
  if (!skill) return undefined;
  return { skill, specialty };
}

function findEmotionName(rawEmotion: string): string | undefined {
  const stripped = rawEmotion.replace(/[［］\[\]]/g, '').replace(/[（(][^）)]*[）)]/g, '').trim();
  const def = findEmotion(stripped);
  return def?.name;
}

export function validateGateDecision(
  raw: unknown,
  ctx: GateValidationContext,
): { ok: true; decision: ValidatedGateDecision } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'gate応答がJSONオブジェクトではありません' };
  }
  const obj = raw as Record<string, unknown>;
  const check = obj.check;
  const catalog = getSkillCatalog(ctx.customSkills);

  if (check === 'none') {
    return { ok: true, decision: { check: 'none' } };
  }

  if (check === 'skill') {
    const targetName = typeof obj.character === 'string' ? obj.character : '';
    const target = findPc(targetName, ctx.pcs);
    if (!target) return { ok: false, error: `対象PCが存在しません: ${targetName}` };
    const rawSkills = Array.isArray(obj.skills)
      ? obj.skills.filter((s): s is string => typeof s === 'string')
      : typeof obj.skill === 'string'
        ? [obj.skill]
        : [];
    let resolved: { skill: SkillDef; specialty?: string } | undefined;
    for (const s of rawSkills) {
      resolved = findSkillDef(s, catalog);
      if (resolved) break;
    }
    if (!resolved) {
      return { ok: false, error: `有効な技能名が見つかりません: ${rawSkills.join(', ')}` };
    }
    const diceBonusRaw = Number(obj.dice_bonus ?? 0);
    const diceBonus = Number.isFinite(diceBonusRaw) ? Math.max(-2, Math.min(2, Math.trunc(diceBonusRaw))) : 0;
    const reqRaw = Number(obj.required_successes ?? 1);
    const requiredSuccesses = Number.isFinite(reqRaw) ? Math.max(1, Math.min(3, Math.trunc(reqRaw))) : 1;
    return {
      ok: true,
      decision: {
        check: 'skill',
        target,
        skillId: resolved.skill.id,
        skillName: resolved.specialty ? `${resolved.skill.name}：${resolved.specialty}` : resolved.skill.name,
        specialty: resolved.specialty,
        diceBonus,
        requiredSuccesses,
      },
    };
  }

  if (check === 'dice') {
    const target = findPc(typeof obj.character === 'string' ? obj.character : '', ctx.pcs);
    if (!target) return { ok: false, error: `対象PCが存在しません: ${String(obj.character)}` };
    const count = Number(obj.count ?? 1);
    const sides = Number(obj.sides ?? 6);
    if (!Number.isInteger(count) || count < 1 || count > 10 || !Number.isInteger(sides) || sides < 2 || sides > 100) {
      return { ok: false, error: `count は1〜10、sides は2〜100の整数にしてください: ${String(obj.count)}D${String(obj.sides)}` };
    }
    return { ok: true, decision: { check: 'dice', target, count, sides } };
  }

  if (check === 'resonance') {
    const rawTargets = Array.isArray(obj.targets) ? obj.targets : [];
    const targets: GatePcInfo[] = [];
    for (const t of rawTargets) {
      const pc = typeof t === 'string' ? findPc(t, ctx.pcs) : undefined;
      if (!pc) return { ok: false, error: `共鳴判定の対象PCが存在しません: ${String(t)}` };
      if (!targets.some((x) => x.characterId === pc.characterId)) targets.push(pc);
    }
    if (targets.length === 0) return { ok: false, error: 'targets が空です' };
    const strength = Math.trunc(Number(obj.strength));
    if (!Number.isFinite(strength) || strength < 1 || strength > 10) {
      return { ok: false, error: `strength が1〜10の範囲外です: ${String(obj.strength)}` };
    }
    const increase = Math.trunc(Number(obj.increase ?? 1));
    if (!Number.isFinite(increase) || increase < 1) {
      return { ok: false, error: `increase が1以上ではありません: ${String(obj.increase)}` };
    }
    const emotion = typeof obj.emotion === 'string' ? findEmotionName(obj.emotion) : undefined;
    if (!emotion) return { ok: false, error: `未知の共鳴感情です: ${String(obj.emotion)}` };
    return {
      ok: true,
      decision: { check: 'resonance', targets, strength, increase, emotion },
    };
  }

  if (check === 'possession') {
    const targetName = typeof obj.target === 'string' ? obj.target : typeof obj.character === 'string' ? obj.character : '';
    const target = findPc(targetName, ctx.pcs);
    if (!target) return { ok: false, error: `憑依判定の対象PCが存在しません: ${targetName}` };
    const strength = Math.trunc(Number(obj.strength));
    if (!Number.isFinite(strength) || strength < 1 || strength > 10) {
      return { ok: false, error: `strength が1〜10の範囲外です: ${String(obj.strength)}` };
    }
    const emotion = typeof obj.emotion === 'string' ? findEmotionName(obj.emotion) : undefined;
    if (!emotion) return { ok: false, error: `未知の共鳴感情です: ${String(obj.emotion)}` };
    return {
      ok: true,
      decision: { check: 'possession', target, strength, emotion },
    };
  }

  if (check === 'opposed') {
    const parseSide = (side: unknown, label: string) => {
      if (!side || typeof side !== 'object' || Array.isArray(side)) {
        return { error: `opposed.${label} が不正です` } as const;
      }
      const s = side as Record<string, unknown>;
      const name = typeof s.name === 'string' ? s.name.trim() : typeof s.character === 'string' ? s.character.trim() : '';
      const rawSkill = typeof s.skill === 'string' ? s.skill : '＊運動';
      const pc = findPc(name, ctx.pcs);
      const foundSkill = findSkillDef(rawSkill, catalog);
      if (pc) {
        if (!foundSkill) return { error: `opposed.${label} の技能が見つかりません: ${rawSkill}` } as const;
        return {
          side: {
            isPc: true,
            pc,
            skillId: foundSkill.skill.id,
            skillName: foundSkill.specialty ? `${foundSkill.skill.name}：${foundSkill.specialty}` : foundSkill.skill.name,
            specialty: foundSkill.specialty,
          },
        } as const;
      }
      const npc = ctx.npcs.find((n) => normalizeName(n.name) === normalizeName(name));
      if (!name) return { error: `opposed.${label}.name が空です` } as const;
      return {
        side: {
          isPc: false,
          npcName: npc?.name ?? name,
          skillId: foundSkill?.skill.id ?? 'undo',
          skillName: foundSkill?.skill.name ?? rawSkill,
        },
      } as const;
    };

    const a = parseSide(obj.a, 'a');
    if ('error' in a) return { ok: false, error: a.error! };
    const b = parseSide(obj.b, 'b');
    if ('error' in b) return { ok: false, error: b.error! };
    if (!a.side.isPc && !b.side.isPc) {
      return { ok: false, error: 'opposed では少なくとも片方がPCである必要があります' };
    }
    const defRaw = obj.defender;
    const defender: 'a' | 'b' | 'none' =
      defRaw === 'a' || defRaw === 'b' || defRaw === 'none' ? defRaw : 'b';
    return { ok: true, decision: { check: 'opposed', a: a.side, b: b.side, defender } };
  }

  return { ok: false, error: `未知の check 種別です: ${String(check)}` };
}

// gateの {"move":{"pcs":[PC名],"to":場面名,"after_check":真偽}} か、場面確認の {"scenes":{PC名:場面名}} から、キャラクターIDと場面の組を読む。
// 存在しないPCと一覧にない場面名は無視する。場面が変わらないだけで済むため、再リクエストはしない
export function parseMoves(
  raw: unknown,
  scenes: readonly { name: string }[],
  pcs: readonly GatePcInfo[],
): Map<string, string> {
  const result = new Map<string, string>();
  const obj = raw as { check?: unknown; scenes?: unknown; move?: { pcs?: unknown; to?: unknown; after_check?: unknown } | null } | null;
  const move = obj?.move;
  if (obj?.check === 'dice') return result; // 行き先は出目で決まるので、振ったあとの場面確認で移す
  // 判定に成功しないと入れない場所へは、判定のあとの場面確認で移す
  if (move?.after_check === true && obj?.check !== 'none') return result;
  const pairs: Array<[unknown, unknown]> = Array.isArray(move?.pcs)
    ? move.pcs.map((name) => [name, move.to])
    : obj?.scenes && typeof obj.scenes === 'object'
      ? Object.entries(obj.scenes)
      : [];
  for (const [pcName, value] of pairs) {
    if (typeof pcName !== 'string') continue;
    const pc = findPc(pcName, pcs);
    const scene = typeof value === 'string' ? value.normalize('NFC').trim() : '';
    if (pc && scenes.some((s) => s.name === scene)) result.set(pc.characterId, scene);
  }
  return result;
}

function pcsOf(ctx: PromptContext): GatePcInfo[] {
  return ctx.members.flatMap((m) =>
    m.character ? [{ playerId: m.playerId, characterId: m.character.id, characterName: m.character.name }] : [],
  );
}

// 0.7では同じ発言でも答えが揺れ、必要な判定を見落とすことがある。空欄なら送らない（spec.md 2.1.1節）
export const withoutRandomness = (config: LlmRuntimeConfig): LlmRuntimeConfig =>
  config.sampling.temperature === undefined ? config : { ...config, sampling: { ...config.sampling, temperature: 0 } };

export async function runSceneCheck(config: LlmRuntimeConfig, promptCtx: PromptContext): Promise<Map<string, string>> {
  try {
    const res = await requestChatCompletion(withoutRandomness(config), {
      messages: buildSceneMessages(promptCtx),
      maxTokens: 300,
      timeoutMs: 30_000,
    });
    return parseMoves(parseJsonRelaxed(res.content), promptCtx.scenes, pcsOf(promptCtx));
  } catch {
    // 場面が変わらないだけなので描写へ進む。接続の失敗は続く描写のリクエストで通知される
    return new Map();
  }
}

// 外国語が混ざった文だけを日本語に直させる。直せなかった文は元のまま返す
export async function runForeignFix(config: LlmRuntimeConfig, sentences: readonly string[], known: string): Promise<string[]> {
  const result = [...sentences];
  // 同じ聞き方では同じ答えになるため、2回目は描写と同じtemperatureで聞く
  for (const attempt of [withoutRandomness(config), config]) {
    const rest = result.flatMap((s, i) => (findForeign(s, known).length > 0 ? [i] : []));
    if (rest.length === 0) break;
    try {
      const res = await requestChatCompletion(attempt, {
        messages: [
          {
            role: 'system',
            content: `あなたは日本語の校正係です。小説の文に混ざった中国語、英語、韓国語などの外国語を、前後に合う自然な日本語に直します。ほかの部分、かぎかっこ、人名は変えません。説明を足しません。
例: 「谨慎な頼み方」→「慎重な頼み方」、「待機或者是服従だ」→「待機、または服従だ」、「石 against 紙！」→「石 対 紙！」、「床をDraggingしている」→「床を引きずっている」
次のJSONオブジェクトだけで、番号の順に全部の文を答えます。
{"lines":["直した文1","直した文2"]}`,
          },
          {
            role: 'user',
            content: rest.map((i, n) => `${n + 1}. ${result[i]!.trim()}（直す語: ${[...new Set(findForeign(result[i]!, known))].join('、')}）`).join('\n'),
          },
        ],
        maxTokens: 800,
        timeoutMs: 30_000,
      });
      const { lines } = (parseJsonRelaxed(res.content) ?? {}) as { lines?: unknown };
      if (!Array.isArray(lines) || lines.length !== rest.length) continue;
      rest.forEach((i, n) => {
        const before = result[i]!.trim();
        const after = typeof lines[n] === 'string' ? lines[n].trim().replace(/^\d+\. /, '') : '';
        const size = after.length / before.length;
        const brackets = (t: string): string => t.replace(/[^「」『』]/g, '');
        // 要約や説明に変わった答えと、かぎかっこが消えた答えは使わない
        if (size < 0.5 || size > 1.8 || brackets(before) !== brackets(after) || findForeign(after, known).length > 0) return;
        result[i] = result[i]!.replace(before, () => after);
      });
    } catch {
      // 描写は読めるので、直せなくても元の文で進める
      break;
    }
  }
  return result;
}

// 描写が共鳴判定の指定された場面まで進んだかを確かめ、その指定を返す。失敗したら投げる
export async function runResonanceCheck(
  config: LlmRuntimeConfig,
  promptCtx: PromptContext,
  candidates: ReadonlyArray<{ mark: ResonanceMark; context: string; done: boolean }>,
): Promise<{ mark: ResonanceMark; scene: string | null } | null> {
  const res = await requestChatCompletion(withoutRandomness(config), {
    messages: buildResonanceMessages(promptCtx, candidates),
    maxTokens: 200,
    timeoutMs: 30_000,
  });
  const answer = parseJsonRelaxed(res.content) as { line?: unknown; scene?: unknown } | null;
  const line = Number(answer?.line);
  if (!Number.isInteger(line)) throw new Error('応答を読み取れませんでした');
  const mark = candidates[line - 1]?.mark;
  return mark ? { mark, scene: promptCtx.scenes.find((s) => s.name === answer?.scene)?.name ?? null } : null;
}

// 進行係の答えから、数え方を読む。形が合わない答えは無視する
export function parseGauge(raw: unknown, gauges: readonly Gauge[]): Gauge | null {
  const g = (raw as { gauge?: Record<string, unknown> | null } | null)?.gauge;
  const name = typeof g?.name === 'string' ? g.name.trim().slice(0, 40) : '';
  const base = String(g?.base ?? '').replace(/\s/g, '');
  const goal = Number(g?.goal);
  if (!name || !/^\d{1,2}([dD]\d{1,2}([+-]\d{1,2})?)?$/.test(base) || !Number.isInteger(goal) || goal < 1 || goal > 999) return null;
  const plusSuccesses = g?.plus_successes === true;
  if (base === '0' && !plusSuccesses) return null; // 何回振っても進まない
  // 続きなのに、名前だけ少し変えて答えることがある
  const active = gauges.filter((x) => !x.reached);
  const same = gauges.find((x) => x.name === name) ?? (active.length === 1 && active[0]!.goal === goal ? active[0] : undefined);
  if (same) return same.reached ? null : same;
  const start = Math.trunc(Number(g?.start ?? 0));
  const after = start >= 0 && start < goal ? start : 0;
  return { name, before: after, after, goal, reached: false, base, plusSuccesses, needsSuccess: g?.needs_success === true };
}

export function advanceGauge(gauge: Gauge, successes: readonly number[], rng?: Rng): Gauge & { rolls: number[] } {
  const succeeded = successes.some((n) => n > 0);
  const { rolls, total } = gauge.needsSuccess && !succeeded ? { rolls: [], total: 0 } : rollFormula(gauge.base, rng);
  const bonus = gauge.plusSuccesses ? successes.reduce((sum, n) => sum + n, 0) : 0;
  const after = Math.min(gauge.goal, gauge.after + Math.max(0, total + bonus));
  return { ...gauge, before: gauge.after, after, reached: after >= gauge.goal, rolls };
}

export async function runProgressCheck(config: LlmRuntimeConfig, promptCtx: PromptContext): Promise<unknown> {
  try {
    const res = await requestChatCompletion(withoutRandomness(config), {
      messages: buildProgressMessages(promptCtx),
      maxTokens: 150,
      timeoutMs: 30_000,
    });
    return parseJsonRelaxed(res.content);
  } catch {
    // 数値が進まないだけなので描写へ進む。接続の失敗は続く描写のリクエストで通知される
    return null;
  }
}

export async function runGate(
  config: LlmRuntimeConfig,
  promptCtx: PromptContext,
  target?: string,
): Promise<{ decision: ValidatedGateDecision; moves: Map<string, string>; fallbackWarning?: string; attempts: number }> {
  const validationCtx: GateValidationContext = {
    pcs: pcsOf(promptCtx),
    npcs: promptCtx.npcs.map((n) => ({ id: n.id, name: n.name })),
    customSkills: promptCtx.customSkills,
  };

  const baseMessages = buildGateMessages(promptCtx, target);
  let lastError = '';

  // 検証エラー時はエラー内容を添えて1回だけ再リクエストする（spec.md 6.6節）
  for (let attempt = 1; attempt <= 2; attempt++) {
    const messages: ChatMessage[] =
      attempt === 1
        ? baseMessages
        : [
            ...baseMessages,
            {
              role: 'user',
              content: `直前の応答は次の理由で無効でした: ${lastError}。有効なPC名・技能名・感情名を使い、JSONオブジェクトだけを返してください。`,
            },
          ];
    try {
      const res = await requestChatCompletion(withoutRandomness(config), {
        messages,
        maxTokens: 300,
        timeoutMs: 30_000,
      });
      const parsed = parseJsonRelaxed(res.content);
      const validated = validateGateDecision(parsed, validationCtx);
      if (validated.ok) {
        return { decision: validated.decision, moves: parseMoves(parsed, promptCtx.scenes, validationCtx.pcs), attempts: attempt };
      }
      lastError = validated.error;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'gate通信エラー';
    }
  }

  return {
    decision: { check: 'none' },
    moves: new Map(),
    fallbackWarning: `判定の要否確認（gate）が2回続けて失敗したため、判定なしで描写へ進みました（理由: ${lastError}）`,
    attempts: 2,
  };
}
