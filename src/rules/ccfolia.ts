import { calcMaxHp, calcMaxMp, calcSkillThreshold, getSkillCatalog } from './catalog.ts';
import { ALLOCATABLE_ABILITIES } from './character.ts';
import { findEmotion } from './emotions.ts';
import type { Abilities, CharacterSkill, ResonanceEmotions, SkillDef } from './types.ts';

export interface CcfoliaCharacterInput {
  name: string;
  profile?: {
    occupation?: string;
    appearance?: string;
    history?: string;
  };
  abilities: Abilities;
  skills: readonly CharacterSkill[];
  emotions: ResonanceEmotions;
  resonanceInitial?: number;
}

export interface CcfoliaPiece {
  kind: 'character';
  data: {
    name: string;
    memo: string;
    status: Array<{ label: string; value: number; max: number }>;
    params: Array<{ label: string; value: string }>;
    commands: string;
    externalUrl?: string;
  };
}

function formatEmotion(name: string): string {
  const def = findEmotion(name);
  return def ? `［${def.name}（${def.category}）］` : name;
}

export function buildCcfoliaPiece(
  character: CcfoliaCharacterInput,
  options: { externalUrl?: string; customSkills?: readonly SkillDef[] } = {},
): CcfoliaPiece {
  const catalog = getSkillCatalog(options.customSkills);
  const maxHp = calcMaxHp(character.abilities);
  const maxMp = calcMaxMp(character.abilities);
  const resonanceOwned = character.skills.find((s) => s.skillId === 'kyomei')?.level;
  const resonanceInitial = character.resonanceInitial ?? resonanceOwned ?? 1;

  const memoLines: string[] = [];
  if (character.profile?.occupation?.trim()) memoLines.push(`職業: ${character.profile.occupation.trim()}`);
  memoLines.push(
    `共鳴感情: 表${formatEmotion(character.emotions.surface)} / 裏${formatEmotion(character.emotions.back)} / ルーツ${formatEmotion(character.emotions.roots)}`,
  );
  if (character.profile?.appearance?.trim()) memoLines.push(`外見: ${character.profile.appearance.trim()}`);
  if (character.profile?.history?.trim()) memoLines.push(`経歴: ${character.profile.history.trim()}`);

  const commandLines: string[] = [];
  for (const entry of character.skills) {
    const def = catalog.find((s) => s.id === entry.skillId);
    if (!def || def.kind === 'base' || def.kind === 'resonance' || entry.level <= 0) continue;
    const threshold = calcSkillThreshold(def, character.abilities, entry.level, entry.chosenAbility);
    const label = def.named && entry.specialty?.trim() ? `${def.name}：${entry.specialty.trim()}` : def.name;
    commandLines.push(`${entry.level}DM<=${threshold} 〈${label}〉`);
  }
  for (const def of catalog) {
    if (def.kind !== 'base') continue;
    const threshold = calcSkillThreshold(def, character.abilities, 1);
    commandLines.push(`1DM<=${threshold} 〈${def.name}〉`);
  }

  return {
    kind: 'character',
    data: {
      name: character.name,
      memo: memoLines.join('\n'),
      status: [
        { label: 'HP', value: maxHp, max: maxHp },
        { label: 'MP', value: maxMp, max: maxMp },
        { label: '〈∞共鳴〉', value: resonanceInitial, max: 10 },
      ],
      params: ALLOCATABLE_ABILITIES.map((key) => ({
        label: key,
        value: String(character.abilities[key]),
      })),
      commands: commandLines.join('\n'),
      ...(options.externalUrl ? { externalUrl: options.externalUrl } : {}),
    },
  };
}
