import test from 'node:test';
import assert from 'node:assert/strict';
import { EMOTIONS, calcResonanceDice, matchEmotion } from './emotions.ts';
import {
  applyNoiseGate,
  calcHarmonyDiceBonus,
  performPossessionCheck,
  performResonanceCheck,
  resolvePossessionResistance,
} from './resonance.ts';
import { evaluateDice } from './dice.ts';
import type { ResonanceEmotions } from './types.ts';

const PC_EMOTIONS: ResonanceEmotions = {
  surface: '好奇心', // 欲望
  back: '不安', // 情念
  roots: '孤独', // 傷
};

test('共鳴感情は5属性・47個で重複がない', () => {
  assert.equal(EMOTIONS.length, 47);
  assert.equal(new Set(EMOTIONS.map((e) => e.name)).size, 47);
  assert.deepEqual(
    new Set(EMOTIONS.map((e) => e.category)),
    new Set(['欲望', '情念', '理想', '関係', '傷']),
  );
});

test('感情マッチング: 完全一致優先・ルーツ属性のみ+1・表裏属性のみは不一致・クイックスタート無効', () => {
  assert.equal(matchEmotion(PC_EMOTIONS, '好奇心'), 'exact');
  assert.equal(matchEmotion(PC_EMOTIONS, '不安'), 'exact');
  assert.equal(matchEmotion(PC_EMOTIONS, '孤独'), 'exact');
  assert.equal(matchEmotion(PC_EMOTIONS, '絶望'), 'roots_category');
  // 表（欲望）と裏（情念）の属性が一致するだけでは不一致
  assert.equal(matchEmotion(PC_EMOTIONS, 'スリル'), 'none');
  assert.equal(matchEmotion(PC_EMOTIONS, '恐怖'), 'none');
  assert.equal(matchEmotion(PC_EMOTIONS, '孤独', true), 'none');

  assert.equal(calcResonanceDice(2, 'exact'), 4);
  assert.equal(calcResonanceDice(2, 'roots_category'), 3);
  assert.equal(calcResonanceDice(2, 'none'), 2);
});

test('共鳴判定: 成功数による上昇・ハウリング・逸脱', () => {
  const fail = performResonanceCheck({
    pcEmotions: PC_EMOTIONS,
    targetEmotion: '正義',
    currentLevel: 2,
    strength: 5,
    increase: 2,
    rng: () => 8,
  });
  assert.equal(fail.increased, false);
  assert.equal(fail.newLevel, 2);
  assert.equal(fail.howling, false);
  assert.equal(fail.deviated, false);

  const hit = performResonanceCheck({
    pcEmotions: PC_EMOTIONS,
    targetEmotion: '絶望', // roots_category -> 2 + 1 = 3個
    currentLevel: 2,
    strength: 5,
    increase: 1,
    rng: () => 5,
  });
  assert.equal(hit.check.numDice, 3);
  assert.equal(hit.check.successes, 3);
  assert.equal(hit.increased, true);
  assert.equal(hit.newLevel, 3);
  assert.equal(hit.howling, true);
  assert.equal(hit.deviated, false);

  const deviate = performResonanceCheck({
    pcEmotions: PC_EMOTIONS,
    targetEmotion: '好奇心',
    currentLevel: 9,
    strength: 5,
    increase: 1,
    rng: () => 5,
  });
  assert.equal(deviate.newLevel, 10);
  assert.equal(deviate.deviated, true);
});

test('憑依判定: 成否に関わらず+1、ハウリングなし、抵抗判定、明け渡し可否', () => {
  const fail = performPossessionCheck({
    pcEmotions: PC_EMOTIONS,
    targetEmotion: '正義',
    currentLevel: 2,
    strength: 5,
    mental: 4,
    rng: () => 9,
  });
  assert.equal(fail.newLevel, 3);
  assert.equal(fail.howling, false);
  assert.equal(fail.needsResistanceCheck, false);
  assert.equal(fail.canVoluntarilySurrender, false);

  const strong = performPossessionCheck({
    pcEmotions: PC_EMOTIONS,
    targetEmotion: '孤独', // exact -> 2 * 2 = 4個
    currentLevel: 2,
    strength: 5,
    mental: 4,
    rng: () => 3,
  });
  assert.equal(strong.check.numDice, 4);
  assert.equal(strong.check.successes, 4);
  assert.equal(strong.newLevel, 3);
  assert.equal(strong.howling, false);
  assert.equal(strong.needsResistanceCheck, true);
  assert.equal(strong.canVoluntarilySurrender, true);

  assert.equal(resolvePossessionResistance(evaluateDice([8], 4)).possessed, true);
  assert.equal(resolvePossessionResistance(evaluateDice([4], 4)).possessed, false);
});

test('残響効果: ハーモニーとノイズゲートでの逸脱解除', () => {
  assert.equal(calcHarmonyDiceBonus(4), 4);
  const released = applyNoiseGate(10, () => 2);
  assert.equal(released.newLevel, 8);
  assert.equal(released.deviated, false);
  const still = applyNoiseGate(11, () => 1);
  assert.equal(still.newLevel, 10);
  assert.equal(still.deviated, true);
});
