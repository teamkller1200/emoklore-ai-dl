import {
  DEFAULT_SKILLS,
  calcSkillThreshold,
  findSkillDef,
  getSkillCatalog,
} from './catalog.ts';
import { rollD, rollEmoklore, cryptoRng } from './dice.ts';
import type {
  Abilities,
  AbilityKey,
  CharacterSkill,
  CheckResult,
  OpposedResult,
  Rng,
  SkillDef,
} from './types.ts';

export { DEFAULT_SKILLS, calcSkillThreshold, findSkillDef, getSkillCatalog };

export interface ResolvedSkill {
  skillDef: SkillDef;
  level: number;
  chosenAbility?: AbilityKey;
  specialty?: string;
  usedBaseSkill: boolean;
}

export function resolveSkillForCheck(
  characterSkills: readonly CharacterSkill[],
  skillIdOrName: string,
  options: {
    catalog?: readonly SkillDef[];
    specialty?: string;
    quickStart?: boolean;
  } = {},
): ResolvedSkill {
  const catalog = options.catalog ?? DEFAULT_SKILLS;
  const target = findSkillDef(skillIdOrName, catalog);
  if (!target) throw new Error(`未知の技能: ${skillIdOrName}`);

  const fallbackToBase = (): ResolvedSkill => {
    if (!target.baseSkill) {
      return {
        skillDef: target,
        level: 1,
        chosenAbility: target.abilities[0],
        usedBaseSkill: false,
      };
    }
    const base = catalog.find((s) => s.id === target.baseSkill);
    if (!base) throw new Error(`ベース技能が見つからない: ${target.baseSkill}`);
    return {
      skillDef: base,
      level: 1,
      chosenAbility: base.abilities[0],
      usedBaseSkill: true,
    };
  };

  if (target.kind === 'base') {
    return {
      skillDef: target,
      level: 1,
      chosenAbility: target.abilities[0],
      usedBaseSkill: false,
    };
  }
  if (target.kind === 'resonance') {
    const owned = characterSkills.find((s) => s.skillId === target.id);
    return {
      skillDef: target,
      level: owned?.level ?? 1,
      usedBaseSkill: false,
    };
  }
  if (options.quickStart) return fallbackToBase();

  const matches = characterSkills.filter((s) => s.skillId === target.id && s.level > 0);
  const owned = options.specialty
    ? matches.find((s) => s.specialty === options.specialty)
    : matches[0];
  if (!owned) return fallbackToBase();

  return {
    skillDef: target,
    level: owned.level,
    chosenAbility: owned.chosenAbility ?? target.abilities[0],
    specialty: owned.specialty,
    usedBaseSkill: false,
  };
}

export function performSkillCheck(params: {
  characterSkills: readonly CharacterSkill[];
  abilities: Abilities;
  skillId: string;
  specialty?: string;
  diceBonus?: number;
  harmonyBonus?: number;
  requiredSuccesses?: number;
  quickStart?: boolean;
  customSkills?: readonly SkillDef[];
  rng?: Rng;
}): { resolved: ResolvedSkill; result: CheckResult } {
  const catalog = getSkillCatalog(params.customSkills);
  const resolved = resolveSkillForCheck(params.characterSkills, params.skillId, {
    catalog,
    specialty: params.specialty,
    quickStart: params.quickStart,
  });
  const threshold = calcSkillThreshold(
    resolved.skillDef,
    params.abilities,
    resolved.level,
    resolved.chosenAbility,
  );
  const numDice =
    resolved.level + (params.diceBonus ?? 0) + (params.harmonyBonus ?? 0);
  const result = rollEmoklore(numDice, threshold, {
    requiredSuccesses: params.requiredSuccesses ?? 1,
    rng: params.rng,
  });
  return { resolved, result };
}

export function performOpposedCheck(
  attacker: CheckResult,
  defender: CheckResult,
  hasDefender = true,
): OpposedResult {
  if (attacker.successes > defender.successes) {
    return { attacker, defender, winner: 'attacker' };
  }
  if (attacker.successes < defender.successes) {
    return { attacker, defender, winner: 'defender' };
  }
  return { attacker, defender, winner: hasDefender ? 'defender' : 'draw' };
}

export function calcAttackDamage(params: {
  skillDef: SkillDef;
  successes: number;
  weaponDamage?: number;
  strengthLevel?: number;
  rng?: Rng;
}): { rolls: number[]; total: number } {
  if (!params.skillDef.damageKind) {
    throw new Error(`ダメージ計算に対応していない技能: ${params.skillDef.name}`);
  }
  if (params.successes <= 0) return { rolls: [], total: 0 };

  const weapon = params.weaponDamage ?? 0;
  const str = params.strengthLevel ?? 0;
  const rng = params.rng ?? cryptoRng;

  if (params.skillDef.damageKind === 'melee_d3') {
    const rolls = rollD(params.successes, 3, rng);
    return { rolls, total: rolls.reduce((a, b) => a + b, 0) + weapon + str };
  }
  if (params.skillDef.damageKind === 'ogi_d6') {
    const rolls = rollD(params.successes, 6, rng);
    return { rolls, total: rolls.reduce((a, b) => a + b, 0) + weapon + str };
  }
  return { rolls: [], total: params.successes + weapon };
}
