import { isValidEmotion } from './emotions.ts';
import { getSkillCatalog } from './skills.ts';
import { calcMaxHp, calcMaxMp } from './status.ts';
import type {
  Abilities,
  AllocatableAbilityKey,
  CharacterSkill,
  ResonanceEmotions,
  SkillDef,
  ValidationIssue,
  ValidationResult,
} from './types.ts';

export const ALLOCATABLE_ABILITIES: readonly AllocatableAbilityKey[] = [
  '身体',
  '器用',
  '精神',
  '五感',
  '知力',
  '魅力',
  '社会',
];

export const ABILITY_SUM_REQUIRED = 25;
export const SKILL_POINTS_BUDGET = 30;

export const SKILL_COSTS: Record<'normal' | 'ex' | 'resonance', Record<number, number>> = {
  normal: { 1: 1, 2: 5, 3: 15 },
  ex: { 1: 2, 2: 10, 3: 30 },
  resonance: { 1: 0, 2: 5, 3: 15 },
};

export function calcSkillCost(skillDef: SkillDef, level: number): number {
  if (skillDef.kind === 'base') return level === 1 ? 0 : Number.NaN;
  return SKILL_COSTS[skillDef.kind][level] ?? Number.NaN;
}

export interface CharacterCreationInput {
  abilities: Abilities;
  skills: readonly CharacterSkill[];
  emotions: ResonanceEmotions;
}

function isIntInRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

export function validateCharacterCreation(
  input: CharacterCreationInput,
  options: { quickStart?: boolean; customSkills?: readonly SkillDef[] } = {},
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const catalog = getSkillCatalog(options.customSkills);

  let abilitySum = 0;
  for (const key of ALLOCATABLE_ABILITIES) {
    const val = input.abilities[key];
    if (!isIntInRange(val, 1, 6)) {
      errors.push({ field: `abilities.${key}`, message: `${key}は1〜6の整数にする` });
    }
    abilitySum += val;
  }
  if (abilitySum !== ABILITY_SUM_REQUIRED) {
    errors.push({
      field: 'abilities',
      message: `7つの能力値の合計は${ABILITY_SUM_REQUIRED}にする（現在${abilitySum}）`,
    });
  }
  if (!isIntInRange(input.abilities.運勢, 1, 6)) {
    errors.push({ field: 'abilities.運勢', message: '運勢は1〜6の整数にする' });
  }

  let spentSkillPoints = 0;
  if (!options.quickStart) {
    const seen = new Set<string>();
    const uniqueCounts = new Map<string, number>();

    for (const [idx, entry] of input.skills.entries()) {
      const def = catalog.find((s) => s.id === entry.skillId);
      const field = `skills[${idx}]`;
      if (!def) {
        errors.push({ field, message: `未知の技能ID: ${entry.skillId}` });
        continue;
      }

      if (def.kind === 'base') {
        if (entry.level !== 1) {
          errors.push({ field, message: `ベース技能「${def.name}」のレベルは変更できない` });
        }
        continue;
      }

      if (!isIntInRange(entry.level, 1, 3)) {
        errors.push({ field, message: `「${def.name}」のレベルは1〜3の整数にする` });
        continue;
      }

      const cost = calcSkillCost(def, entry.level);
      spentSkillPoints += cost;

      if (def.abilities.length > 1) {
        if (!entry.chosenAbility || !def.abilities.includes(entry.chosenAbility)) {
          errors.push({
            field,
            message: `「${def.name}」の判定能力値を選択肢（${def.abilities.join(' / ')}）から選ぶ`,
          });
        }
      } else if (entry.chosenAbility && def.abilities.length === 1 && entry.chosenAbility !== def.abilities[0]) {
        errors.push({
          field,
          message: `「${def.name}」の判定能力値は${def.abilities[0]}にする`,
        });
      }

      const specialty = entry.specialty?.trim() ?? '';
      if (def.named) {
        if (!specialty) {
          errors.push({ field, message: `「${def.name}」には分野名が必要` });
        }
      }

      const dedupeKey = def.named ? `${def.id}:${specialty}` : def.id;
      if (seen.has(dedupeKey)) {
        errors.push({ field, message: `技能「${def.name}${specialty ? `：${specialty}` : ''}」が重複している` });
      }
      seen.add(dedupeKey);

      if (def.uniquePerCharacter) {
        const count = (uniqueCounts.get(def.id) ?? 0) + 1;
        uniqueCounts.set(def.id, count);
        if (count > 1) {
          errors.push({ field, message: `「${def.name}」は1人1つまで` });
        }
      }
    }

    if (spentSkillPoints > SKILL_POINTS_BUDGET) {
      errors.push({
        field: 'skills',
        message: `技能ポイントが上限${SKILL_POINTS_BUDGET}点を超えている（${spentSkillPoints}点）`,
      });
    } else if (spentSkillPoints < SKILL_POINTS_BUDGET) {
      warnings.push({
        field: 'skills',
        message: `技能ポイントが${SKILL_POINTS_BUDGET - spentSkillPoints}点余っている（余り分は消滅する）`,
      });
    }

    const emotionEntries: Array<[string, string]> = [
      ['emotions.surface', input.emotions.surface],
      ['emotions.back', input.emotions.back],
      ['emotions.roots', input.emotions.roots],
    ];
    const usedEmotions = new Set<string>();
    for (const [field, name] of emotionEntries) {
      if (!isValidEmotion(name)) {
        errors.push({ field, message: `未定義の共鳴感情: ${name}` });
      } else if (usedEmotions.has(name)) {
        errors.push({ field, message: `共鳴感情が重複している: ${name}` });
      }
      usedEmotions.add(name);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    maxHp: calcMaxHp(input.abilities),
    maxMp: calcMaxMp(input.abilities),
    spentSkillPoints,
    remainingSkillPoints: SKILL_POINTS_BUDGET - spentSkillPoints,
  };
}
