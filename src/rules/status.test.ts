import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDamage,
  applyRest,
  applyTreatment,
  calcMaxHp,
  calcMaxMp,
  changeMp,
  createInitialStatus,
  resolveCardiacArrestDeathCheck,
  resolveKonjoCheck,
  resolveMpZeroCheck,
  resolveUnconsciousnessCheck,
  reviveFromCardiacArrest,
} from './status.ts';
import { evaluateDice } from './dice.ts';
import type { Abilities } from './types.ts';

const ABILITIES: Abilities = {
  身体: 2, // maxHp 12
  器用: 4,
  精神: 3,
  五感: 4,
  知力: 4, // maxMp 7
  魅力: 4,
  社会: 4,
  運勢: 3,
};

test('HP/MP最大値と気絶判定の半分境界', () => {
  assert.equal(calcMaxHp(ABILITIES), 12);
  assert.equal(calcMaxMp(ABILITIES), 7);

  const s12 = createInitialStatus(ABILITIES, 1, 0);
  assert.equal(applyDamage(s12, 5).needsUnconsciousnessCheck, false);
  const hit6 = applyDamage(s12, 6);
  assert.equal(hit6.needsUnconsciousnessCheck, true);
  assert.deepEqual(hit6.unconsciousnessSkills, ['seizon', 'taikyu', 'konjo']);

  const unc = resolveUnconsciousnessCheck(hit6.status, evaluateDice([8], 2), () => 4);
  assert.equal(unc.unconscious, true);
  assert.equal(unc.durationMinutes, 40);
  assert.ok(unc.status.conditions.includes('気絶'));

  // 奇数HP（13）: 6は半分未満、7は半分以上
  const s13 = createInitialStatus({ ...ABILITIES, 身体: 3 }, 1, 0);
  assert.equal(applyDamage(s13, 6).needsUnconsciousnessCheck, false);
  assert.equal(applyDamage(s13, 7).needsUnconsciousnessCheck, true);
});

test('HP0以下: 根性なしは心肺停止、根性ありは成否問わずレベル-1', () => {
  const noKonjo = createInitialStatus(ABILITIES, 1, 0);
  const arrest = applyDamage(noKonjo, 12);
  assert.equal(arrest.canUseKonjo, false);
  assert.equal(arrest.needsCardiacArrestRound, true);
  assert.equal(arrest.initiativeAbility, '器用');
  assert.ok(arrest.status.conditions.includes('心肺停止'));

  const death = resolveCardiacArrestDeathCheck(arrest.status, evaluateDice([8], 2));
  assert.equal(death.dead, true);
  assert.ok(death.status.conditions.includes('死亡'));

  const revived = reviveFromCardiacArrest(arrest.status, 'sosei');
  assert.equal(revived.hp, 1);
  assert.ok(!revived.conditions.includes('心肺停止'));

  const revivedHeal = reviveFromCardiacArrest(arrest.status, 'ijutsu', 3);
  assert.equal(revivedHeal.hp, 3);
  assert.ok(!revivedHeal.conditions.includes('心肺停止'));

  const withKonjo = createInitialStatus(ABILITIES, 1, 2);
  const lethal = applyDamage(withKonjo, 15);
  assert.equal(lethal.canUseKonjo, true);
  assert.ok(!lethal.status.conditions.includes('心肺停止'));

  const saved = resolveKonjoCheck(lethal.status, evaluateDice([2], 5));
  assert.equal(saved.survived, true);
  assert.equal(saved.status.hp, 1);
  assert.equal(saved.status.konjoLevel, 1);

  const failed = resolveKonjoCheck(lethal.status, evaluateDice([9], 5));
  assert.equal(failed.survived, false);
  assert.equal(failed.status.konjoLevel, 1);
  assert.equal(failed.needsCardiacArrestRound, true);
  assert.ok(failed.status.conditions.includes('心肺停止'));
});

test('MP0以下と回復の上限クランプ', () => {
  const s = createInitialStatus(ABILITIES, 1, 0);
  const zero = changeMp(s, -7);
  assert.equal(zero.needsFaintCheck, true);

  const kept = resolveMpZeroCheck(zero.status, evaluateDice([2], 3));
  assert.equal(kept.fainted, false);
  assert.equal(kept.status.mp, 1);

  const faint = resolveMpZeroCheck(zero.status, evaluateDice([8], 3), () => 6);
  assert.equal(faint.fainted, true);
  assert.equal(faint.durationMinutes, 60);
  assert.ok(faint.status.conditions.includes('失神'));

  const low = { ...s, hp: 5, mp: 1 };
  const rested = applyRest(low, 2, () => 3);
  assert.equal(rested.hpHealed, 9);
  assert.equal(rested.status.hp, 12); // maxHp で上限
  assert.equal(rested.mpHealed, 4); // ceil(7/2)
  assert.equal(rested.status.mp, 5);

  const treated = applyTreatment({ ...s, hp: 4 }, 2, () => 2);
  assert.equal(treated.healed, 4);
  assert.equal(treated.status.hp, 8);
});
