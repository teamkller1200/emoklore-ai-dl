import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCharacterCreation } from './character.ts';
import type { Abilities, ResonanceEmotions } from './types.ts';

const VALID_ABILITIES: Abilities = {
  身体: 4,
  器用: 4,
  精神: 4,
  五感: 4,
  知力: 3,
  魅力: 3,
  社会: 3, // 合計 25
  運勢: 3,
};

const VALID_EMOTIONS: ResonanceEmotions = {
  surface: '好奇心',
  back: '不安',
  roots: '孤独',
};

test('正常作成: 技能ポイント30点ちょうど、警告なし', () => {
  const res = validateCharacterCreation({
    abilities: VALID_ABILITIES,
    skills: [
      { skillId: 'kikimimi', level: 3 }, // 15
      { skillId: 'kansatsugan', level: 2 }, // 5
      { skillId: 'senmon_chishiki', level: 1, specialty: '民俗学' }, // 1
      { skillId: 'senmon_chishiki', level: 1, specialty: '考古学' }, // 1（別分野OK）
      { skillId: 'kyomei', level: 2 }, // 5
      { skillId: 'reikan', level: 1, chosenAbility: '精神' }, // EX 2
      { skillId: 'kensaku', level: 1 }, // 1 -> 計 30
    ],
    emotions: VALID_EMOTIONS,
  });
  assert.equal(res.valid, true);
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 0);
  assert.equal(res.spentSkillPoints, 30);
  assert.equal(res.remainingSkillPoints, 0);
  assert.equal(res.maxHp, 14);
  assert.equal(res.maxMp, 7);
});

test('技能ポイントが余ると警告を出し、31点以上はエラー', () => {
  const spare = validateCharacterCreation({
    abilities: VALID_ABILITIES,
    skills: [{ skillId: 'kikimimi', level: 1 }],
    emotions: VALID_EMOTIONS,
  });
  assert.equal(spare.valid, true);
  assert.equal(spare.remainingSkillPoints, 29);
  assert.equal(spare.warnings.length, 1);

  const over = validateCharacterCreation({
    abilities: VALID_ABILITIES,
    skills: [
      { skillId: 'reikan', level: 3, chosenAbility: '運勢' }, // EX 30
      { skillId: 'kensaku', level: 1 }, // +1 = 31
    ],
    emotions: VALID_EMOTIONS,
  });
  assert.equal(over.valid, false);
  assert.ok(over.errors.some((e) => e.message.includes('31点')));
});

test('能力値と運勢の境界値エラー', () => {
  for (const bad of [
    { ...VALID_ABILITIES, 身体: 0, 器用: 8 },
    { ...VALID_ABILITIES, 身体: 3 }, // 合計24
    { ...VALID_ABILITIES, 身体: 5 }, // 合計26
    { ...VALID_ABILITIES, 運勢: 0 },
    { ...VALID_ABILITIES, 運勢: 7 },
  ]) {
    const res = validateCharacterCreation({
      abilities: bad,
      skills: [],
      emotions: VALID_EMOTIONS,
    });
    assert.equal(res.valid, false);
  }
});

test('EX・∞共鳴・ベース技能・選択能力値・分野名・★奥義上限・感情重複の制約', () => {
  // EX Lv2 = 10、∞共鳴 Lv3 = 15、∞共鳴 Lv1 = 0
  const ok = validateCharacterCreation({
    abilities: VALID_ABILITIES,
    skills: [
      { skillId: 'shageki', level: 2, chosenAbility: '器用', specialty: '拳銃' }, // 10
      { skillId: 'kyomei', level: 3 }, // 15
      { skillId: 'chosa', level: 1 }, // base 0
    ],
    emotions: VALID_EMOTIONS,
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.spentSkillPoints, 25);

  const bad = validateCharacterCreation({
    abilities: VALID_ABILITIES,
    skills: [
      { skillId: 'chosa', level: 2 }, // ベース変更不可
      { skillId: 'mapping', level: 1, chosenAbility: '身体' }, // 選択肢外
      { skillId: 'senmon_chishiki', level: 1, specialty: ' ' }, // 分野名空
      { skillId: 'senmon_chishiki', level: 1, specialty: '歴史' },
      { skillId: 'senmon_chishiki', level: 1, specialty: '歴史' }, // 重複
      { skillId: 'ogi', level: 1, chosenAbility: '身体', specialty: '抜刀' },
      { skillId: 'ogi', level: 1, chosenAbility: '精神', specialty: '合気' }, // ★奥義2つ不可
    ],
    emotions: { surface: '孤独', back: '孤独', roots: '存在しない感情' },
  });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 6);
});

test('クイックスタートでは技能と感情を検証しない', () => {
  const res = validateCharacterCreation(
    {
      abilities: VALID_ABILITIES,
      skills: [],
      emotions: { surface: '', back: '', roots: '' },
    },
    { quickStart: true },
  );
  assert.equal(res.valid, true);
  assert.equal(res.warnings.length, 0);
});
