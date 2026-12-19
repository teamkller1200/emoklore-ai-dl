import { rollD, cryptoRng } from './dice.ts';
import type { Abilities, CharacterStatus, CheckResult, Condition, Rng } from './types.ts';

export function calcMaxHp(abilities: Pick<Abilities, '身体'>): number {
  return abilities.身体 + 10;
}

export function calcMaxMp(abilities: Pick<Abilities, '精神' | '知力'>): number {
  return abilities.精神 + abilities.知力;
}

export function createInitialStatus(
  abilities: Abilities,
  resonanceLevel = 1,
  konjoLevel = 0,
): CharacterStatus {
  const maxHp = calcMaxHp(abilities);
  const maxMp = calcMaxMp(abilities);
  return {
    hp: maxHp,
    maxHp,
    mp: maxMp,
    maxMp,
    resonanceLevel,
    konjoLevel,
    conditions: resonanceLevel >= 10 ? ['逸脱'] : [],
  };
}

function addCondition(conditions: readonly Condition[], target: Condition): Condition[] {
  return conditions.includes(target) ? [...conditions] : [...conditions, target];
}

function removeCondition(conditions: readonly Condition[], target: Condition): Condition[] {
  return conditions.filter((c) => c !== target);
}

export function applyDamage(
  status: CharacterStatus,
  damage: number,
): {
  status: CharacterStatus;
  needsUnconsciousnessCheck: boolean;
  unconsciousnessSkills: string[];
  canUseKonjo: boolean;
  needsCardiacArrestRound: boolean;
  initiativeAbility: '器用' | null;
} {
  if (damage < 0) throw new RangeError(`ダメージが負数: ${damage}`);
  const hpBefore = status.hp;
  const hpAfter = hpBefore - damage;

  if (hpAfter <= 0) {
    // 〈根性〉保持者は心肺停止の前に踏みとどまり判定を選べる
    if (status.konjoLevel > 0) {
      return {
        status: { ...status, hp: hpAfter, conditions: [...status.conditions] },
        needsUnconsciousnessCheck: false,
        unconsciousnessSkills: [],
        canUseKonjo: true,
        needsCardiacArrestRound: false,
        initiativeAbility: null,
      };
    }
    return {
      status: {
        ...status,
        hp: hpAfter,
        conditions: addCondition(status.conditions, '心肺停止'),
      },
      needsUnconsciousnessCheck: false,
      unconsciousnessSkills: [],
      canUseKonjo: false,
      needsCardiacArrestRound: true,
      initiativeAbility: '器用',
    };
  }

  const needsUnconsciousnessCheck = hpBefore > 0 && damage * 2 >= hpBefore;
  return {
    status: { ...status, hp: hpAfter, conditions: [...status.conditions] },
    needsUnconsciousnessCheck,
    unconsciousnessSkills: needsUnconsciousnessCheck ? ['seizon', 'taikyu', 'konjo'] : [],
    canUseKonjo: false,
    needsCardiacArrestRound: false,
    initiativeAbility: null,
  };
}

export function resolveUnconsciousnessCheck(
  status: CharacterStatus,
  check: CheckResult,
  rng: Rng = cryptoRng,
): { status: CharacterStatus; unconscious: boolean; durationMinutes: number } {
  if (check.passed) {
    return {
      status: { ...status, conditions: [...status.conditions] },
      unconscious: false,
      durationMinutes: 0,
    };
  }
  const durationMinutes = rollD(1, 10, rng)[0]! * 10;
  return {
    status: { ...status, conditions: addCondition(status.conditions, '気絶') },
    unconscious: true,
    durationMinutes,
  };
}

export function resolveKonjoCheck(
  status: CharacterStatus,
  check: CheckResult,
): {
  status: CharacterStatus;
  survived: boolean;
  needsCardiacArrestRound: boolean;
  initiativeAbility: '器用' | null;
} {
  // 成否に関わらず〈根性〉レベルを1下げる
  const nextKonjo = Math.max(0, status.konjoLevel - 1);
  if (check.passed) {
    return {
      status: {
        ...status,
        hp: 1,
        konjoLevel: nextKonjo,
        conditions: removeCondition(status.conditions, '心肺停止'),
      },
      survived: true,
      needsCardiacArrestRound: false,
      initiativeAbility: null,
    };
  }
  return {
    status: {
      ...status,
      konjoLevel: nextKonjo,
      conditions: addCondition(status.conditions, '心肺停止'),
    },
    survived: false,
    needsCardiacArrestRound: true,
    initiativeAbility: '器用',
  };
}

export function resolveCardiacArrestDeathCheck(
  status: CharacterStatus,
  check: CheckResult,
): { status: CharacterStatus; dead: boolean } {
  if (check.passed) {
    return { status: { ...status, conditions: [...status.conditions] }, dead: false };
  }
  return {
    status: { ...status, conditions: addCondition(status.conditions, '死亡') },
    dead: true,
  };
}

export function reviveFromCardiacArrest(
  status: CharacterStatus,
  method: 'sosei' | 'teate' | 'ijutsu',
  healedHp = 0,
): CharacterStatus {
  if (method === 'sosei') {
    return {
      ...status,
      hp: Math.max(1, status.hp),
      conditions: removeCondition(status.conditions, '心肺停止'),
    };
  }
  const hp = Math.min(status.maxHp, Math.max(0, status.hp) + healedHp);
  return {
    ...status,
    hp,
    conditions: hp >= 1 ? removeCondition(status.conditions, '心肺停止') : [...status.conditions],
  };
}

export function changeMp(
  status: CharacterStatus,
  delta: number,
): { status: CharacterStatus; needsFaintCheck: boolean } {
  const nextMp = Math.min(status.maxMp, status.mp + delta);
  return {
    status: { ...status, mp: nextMp, conditions: [...status.conditions] },
    needsFaintCheck: nextMp <= 0,
  };
}

export function resolveMpZeroCheck(
  status: CharacterStatus,
  check: CheckResult,
  rng: Rng = cryptoRng,
): { status: CharacterStatus; fainted: boolean; durationMinutes: number } {
  if (check.passed) {
    return {
      status: { ...status, mp: Math.max(1, status.mp), conditions: [...status.conditions] },
      fainted: false,
      durationMinutes: 0,
    };
  }
  const durationMinutes = rollD(1, 10, rng)[0]! * 10;
  return {
    status: { ...status, conditions: addCondition(status.conditions, '失神') },
    fainted: true,
    durationMinutes,
  };
}

export function applyRest(
  status: CharacterStatus,
  ijutsuSuccesses = 0,
  rng: Rng = cryptoRng,
): {
  status: CharacterStatus;
  hpRolls: number[];
  hpHealed: number;
  mpHealed: number;
} {
  const baseRoll = rollD(1, 3, rng);
  const extraRolls = ijutsuSuccesses > 0 ? rollD(ijutsuSuccesses, 3, rng) : [];
  const hpRolls = [...baseRoll, ...extraRolls];
  const hpHealed = hpRolls.reduce((a, b) => a + b, 0);
  const mpHealed = Math.ceil(status.maxMp / 2);
  return {
    status: {
      ...status,
      hp: Math.min(status.maxHp, status.hp + hpHealed),
      mp: Math.min(status.maxMp, status.mp + mpHealed),
      conditions: [...status.conditions],
    },
    hpRolls,
    hpHealed,
    mpHealed,
  };
}

export function applyTreatment(
  status: CharacterStatus,
  successes: number,
  rng: Rng = cryptoRng,
): { status: CharacterStatus; rolls: number[]; healed: number } {
  const rolls = successes > 0 ? rollD(successes, 3, rng) : [];
  const healed = rolls.reduce((a, b) => a + b, 0);
  const nextHp = Math.min(status.maxHp, status.hp + healed);
  return {
    status: { ...status, hp: nextHp, conditions: [...status.conditions] },
    rolls,
    healed,
  };
}
