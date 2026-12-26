import { findEmotion, getSkillCatalog } from '../../rules/index.ts';
import type { SkillDef } from '../../rules/index.ts';
import { requestChatCompletion, type ChatMessage } from './client.ts';
import { parseJsonRelaxed } from './parser.ts';
import type { LlmRuntimeConfig } from './presets.ts';
import { buildGateMessages, type PromptContext } from './prompt.ts';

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
    };

function normalizeName(s: string): string {
  return s.replace(/[＊*〈〉<>★［］\[\]\s　]/g, '').trim();
}

function findPc(name: string, pcs: readonly GatePcInfo[]): GatePcInfo | undefined {
  const cleaned = normalizeName(name);
  if (!cleaned) return undefined;
  return pcs.find((pc) => {
    const full = normalizeName(pc.characterName);
    if (full === cleaned) return true;
    const parts = pc.characterName.split(/[\s　]+/).map(normalizeName);
    return parts.some((p) => p.length >= 2 && p === cleaned);
  });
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

export async function runGate(
  config: LlmRuntimeConfig,
  promptCtx: PromptContext,
  target?: string,
): Promise<{ decision: ValidatedGateDecision; fallbackWarning?: string; attempts: number }> {
  const validationCtx: GateValidationContext = {
    pcs: promptCtx.members
      .filter((m) => m.character !== null)
      .map((m) => ({
        playerId: m.playerId,
        characterId: m.character!.id,
        characterName: m.character!.name,
      })),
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
      const res = await requestChatCompletion(config, {
        messages,
        maxTokens: 300,
        timeoutMs: 30_000,
      });
      const parsed = parseJsonRelaxed(res.content);
      const validated = validateGateDecision(parsed, validationCtx);
      if (validated.ok) {
        return { decision: validated.decision, attempts: attempt };
      }
      lastError = validated.error;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'gate通信エラー';
    }
  }

  return {
    decision: { check: 'none' },
    fallbackWarning: `判定の要否確認（gate）が2回続けて失敗したため、判定なしで描写へ進みました（理由: ${lastError}）`,
    attempts: 2,
  };
}
