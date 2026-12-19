import { rollD, rollEmoklore, cryptoRng } from './dice.ts';
import { calcResonanceDice, matchEmotion } from './emotions.ts';
import type {
  CheckResult,
  PossessionResult,
  ResonanceEmotions,
  ResonanceResult,
  Rng,
} from './types.ts';

export function performResonanceCheck(params: {
  pcEmotions: ResonanceEmotions;
  targetEmotion: string;
  currentLevel: number;
  strength: number;
  increase: number;
  diceBonus?: number;
  harmonyBonus?: number;
  quickStart?: boolean;
  rng?: Rng;
}): ResonanceResult {
  const match = matchEmotion(params.pcEmotions, params.targetEmotion, params.quickStart);
  const numDice = calcResonanceDice(
    params.currentLevel,
    match,
    (params.diceBonus ?? 0) + (params.harmonyBonus ?? 0),
  );
  const check = rollEmoklore(numDice, params.strength, {
    requiredSuccesses: 1,
    rng: params.rng,
  });
  const increased = check.successes >= 1;
  const newLevel = increased ? params.currentLevel + params.increase : params.currentLevel;
  return {
    match,
    check,
    previousLevel: params.currentLevel,
    newLevel,
    increased,
    howling: check.successes >= 3,
    deviated: newLevel >= 10,
  };
}

export function rollHowlingTable(rng: Rng = cryptoRng): number {
  return rollD(1, 6, rng)[0]!;
}

export function performPossessionCheck(params: {
  pcEmotions: ResonanceEmotions;
  targetEmotion: string;
  currentLevel: number;
  strength: number;
  mental: number;
  diceBonus?: number;
  harmonyBonus?: number;
  quickStart?: boolean;
  rng?: Rng;
}): PossessionResult {
  const match = matchEmotion(params.pcEmotions, params.targetEmotion, params.quickStart);
  const numDice = calcResonanceDice(
    params.currentLevel,
    match,
    (params.diceBonus ?? 0) + (params.harmonyBonus ?? 0),
  );
  const check = rollEmoklore(numDice, params.strength, {
    requiredSuccesses: 1,
    rng: params.rng,
  });
  // 憑依判定は成否に関わらず〈∞共鳴〉が1上がり、ハウリングは起きない
  const newLevel = params.currentLevel + 1;
  return {
    match,
    check,
    previousLevel: params.currentLevel,
    newLevel,
    howling: false,
    deviated: newLevel >= 10,
    needsResistanceCheck: check.successes >= params.mental,
    canVoluntarilySurrender: check.successes >= 1,
  };
}

export function resolvePossessionResistance(resistanceCheck: CheckResult): {
  possessed: boolean;
} {
  return { possessed: !resistanceCheck.passed };
}

export function calcHarmonyDiceBonus(currentLevel: number): number {
  return Math.max(0, currentLevel);
}

export function applyNoiseGate(
  currentLevel: number,
  rng: Rng = cryptoRng,
): { roll: number; previousLevel: number; newLevel: number; deviated: boolean } {
  const roll = rollD(1, 3, rng)[0]!;
  const newLevel = Math.max(1, currentLevel - roll);
  return {
    roll,
    previousLevel: currentLevel,
    newLevel,
    deviated: newLevel >= 10,
  };
}
