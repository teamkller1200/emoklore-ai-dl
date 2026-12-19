import rawEmotions from './data/emotions.json' with { type: 'json' };
import type { EmotionDef, EmotionMatch, ResonanceEmotions } from './types.ts';

export const EMOTIONS: readonly EmotionDef[] = rawEmotions as EmotionDef[];

const EMOTION_BY_NAME = new Map<string, EmotionDef>(
  EMOTIONS.map((e) => [e.name, e]),
);

export function findEmotion(name: string): EmotionDef | undefined {
  return EMOTION_BY_NAME.get(name.trim());
}

export function isValidEmotion(name: string): boolean {
  return EMOTION_BY_NAME.has(name.trim());
}

export function matchEmotion(
  pcEmotions: ResonanceEmotions,
  targetEmotion: string,
  quickStart = false,
): EmotionMatch {
  if (quickStart) return 'none';
  const target = targetEmotion.trim();
  if (
    pcEmotions.surface === target ||
    pcEmotions.back === target ||
    pcEmotions.roots === target
  ) {
    return 'exact';
  }
  const rootsDef = findEmotion(pcEmotions.roots);
  const targetDef = findEmotion(target);
  if (rootsDef && targetDef && rootsDef.category === targetDef.category) {
    return 'roots_category';
  }
  return 'none';
}

export function calcResonanceDice(
  resonanceLevel: number,
  match: EmotionMatch,
  diceBonus = 0,
): number {
  const base =
    match === 'exact'
      ? resonanceLevel * 2
      : match === 'roots_category'
        ? resonanceLevel + 1
        : resonanceLevel;
  return base + diceBonus;
}
