import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SKILLS,
  calcAttackDamage,
  calcSkillThreshold,
  findSkillDef,
  performOpposedCheck,
  performSkillCheck,
  resolveSkillForCheck,
} from './skills.ts';
import { evaluateDice } from './dice.ts';
import type { Abilities, SkillDef } from './types.ts';

const ABILITIES: Abilities = {
  身体: 4,
  器用: 3,
  精神: 5,
  五感: 4,
  知力: 3,
  魅力: 3,
  社会: 3,
  運勢: 4,
};

test('技能データは49件あり、ID一意・baseSkill参照先・能力値キーが整合する', () => {
  assert.equal(DEFAULT_SKILLS.length, 49);
  const ids = new Set(DEFAULT_SKILLS.map((s) => s.id));
  assert.equal(ids.size, DEFAULT_SKILLS.length);
  const validAbilities = new Set(Object.keys(ABILITIES));
  for (const s of DEFAULT_SKILLS) {
    if (s.baseSkill !== null) {
      assert.ok(ids.has(s.baseSkill), `${s.id} の baseSkill ${s.baseSkill} がない`);
    }
    for (const a of s.abilities) {
      assert.ok(validAbilities.has(a), `${s.id} の能力値 ${a} が不正`);
    }
  }
});

test('判定値計算: 通常・ベース・切り上げ・★蘇生（レベル非加算）・∞共鳴', () => {
  assert.equal(calcSkillThreshold(findSkillDef('chosa')!, ABILITIES, 1), 3);
  assert.equal(calcSkillThreshold(findSkillDef('kikimimi')!, ABILITIES, 2), 6);
  // 奇数・偶数の切り上げ
  assert.equal(calcSkillThreshold(findSkillDef('teate')!, { ...ABILITIES, 知力: 3 }, 1), 2);
  assert.equal(calcSkillThreshold(findSkillDef('teate')!, { ...ABILITIES, 知力: 4 }, 1), 2);
  // ★蘇生はレベルが上がっても判定値に加算されない
  assert.equal(calcSkillThreshold(findSkillDef('sosei')!, { ...ABILITIES, 精神: 5 }, 3, '精神'), 3);
  assert.equal(calcSkillThreshold(findSkillDef('kyomei')!, ABILITIES, 2, undefined, 7), 7);
});

test('未取得技能はベース技能へフォールバックし、クイックスタートでは常にベース技能を使う', () => {
  const skills = [{ skillId: 'kikimimi', level: 2 }];
  const missing = resolveSkillForCheck(skills, 'kensaku');
  assert.equal(missing.skillDef.id, 'chosa');
  assert.equal(missing.level, 1);
  assert.equal(missing.usedBaseSkill, true);

  const quick = resolveSkillForCheck(skills, 'kikimimi', { quickStart: true });
  assert.equal(quick.skillDef.id, 'chikaku');
  assert.equal(quick.level, 1);
  assert.equal(quick.usedBaseSkill, true);
});

test('セッション独自のカスタム技能を追加して判定できる', () => {
  const custom: SkillDef = {
    id: 'custom_lore',
    name: '館史',
    group: '情報',
    kind: 'normal',
    abilities: ['知力'],
    formula: 'ability+level',
    named: false,
    uniquePerCharacter: false,
    baseSkill: 'chishiki',
  };
  const { resolved, result } = performSkillCheck({
    characterSkills: [{ skillId: 'custom_lore', level: 2 }],
    abilities: ABILITIES,
    skillId: 'custom_lore',
    diceBonus: 1,
    customSkills: [custom],
    rng: () => 5,
  });
  assert.equal(resolved.skillDef.id, 'custom_lore');
  assert.equal(result.numDice, 3);
  assert.equal(result.threshold, 5);
  assert.equal(result.successes, 3);
});

test('対抗判定: 同数は守備側勝利、守備側なしは引き分け', () => {
  const one = evaluateDice([5], 5);
  const two = evaluateDice([1], 5);
  assert.equal(performOpposedCheck(two, one).winner, 'attacker');
  assert.equal(performOpposedCheck(one, two).winner, 'defender');
  assert.equal(performOpposedCheck(one, one, true).winner, 'defender');
  assert.equal(performOpposedCheck(one, one, false).winner, 'draw');
});

test('攻撃ダメージ: 近接はストレングス加算、遠隔は非加算', () => {
  const melee = calcAttackDamage({
    skillDef: findSkillDef('bujutsu')!,
    successes: 2,
    weaponDamage: 1,
    strengthLevel: 2,
    rng: () => 3,
  });
  assert.deepEqual(melee.rolls, [3, 3]);
  assert.equal(melee.total, 9);

  const ogi = calcAttackDamage({
    skillDef: findSkillDef('ogi')!,
    successes: 2,
    weaponDamage: 1,
    strengthLevel: 2,
    rng: () => 4,
  });
  assert.deepEqual(ogi.rolls, [4, 4]);
  assert.equal(ogi.total, 11);

  const ranged = calcAttackDamage({
    skillDef: findSkillDef('shageki')!,
    successes: 2,
    weaponDamage: 3,
    strengthLevel: 2,
  });
  assert.deepEqual(ranged.rolls, []);
  assert.equal(ranged.total, 5);

  const miss = calcAttackDamage({
    skillDef: findSkillDef('kakuto')!,
    successes: 0,
    weaponDamage: 2,
    strengthLevel: 2,
  });
  assert.equal(miss.total, 0);
});
