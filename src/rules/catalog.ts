import rawSkills from './data/skills.json' with { type: 'json' };
import type { Abilities, AbilityKey, SkillDef } from './types.ts';

export const DEFAULT_SKILLS: readonly SkillDef[] = rawSkills as SkillDef[];

export function getSkillCatalog(customSkills: readonly SkillDef[] = []): SkillDef[] {
  return [...DEFAULT_SKILLS, ...customSkills];
}

export function findSkillDef(
  idOrName: string,
  catalog: readonly SkillDef[] = DEFAULT_SKILLS,
): SkillDef | undefined {
  const clean = idOrName.replace(/[〈〉]/g, '').trim();
  const baseName = clean.split(/[：:]/)[0]?.trim() ?? clean;
  return (
    catalog.find((s) => s.id === clean || s.name === clean) ??
    catalog.find((s) => s.name === baseName)
  );
}

export function calcSkillThreshold(
  skillDef: SkillDef,
  abilities: Abilities,
  level: number,
  chosenAbility?: AbilityKey,
  strength?: number,
): number {
  if (skillDef.formula === 'strength') {
    if (strength === undefined) throw new Error('〈∞共鳴〉の判定値には強度が必要');
    return strength;
  }
  const abilityKey =
    chosenAbility ??
    (skillDef.abilities.length === 1 ? skillDef.abilities[0] : undefined);
  if (!abilityKey || !skillDef.abilities.includes(abilityKey)) {
    throw new Error(`技能「${skillDef.name}」の能力値指定が不正: ${String(chosenAbility)}`);
  }
  const ability = abilities[abilityKey];
  if (skillDef.formula === 'ability') return ability;
  if (skillDef.formula === 'ceil(ability/2)') return Math.ceil(ability / 2);
  return ability + level;
}

export function calcMaxHp(abilities: Pick<Abilities, '身体'>): number {
  return abilities.身体 + 10;
}

export function calcMaxMp(abilities: Pick<Abilities, '精神' | '知力'>): number {
  return abilities.精神 + abilities.知力;
}
