import { randomInt } from 'node:crypto';
import type { CheckOutcome, CheckResult, Rng } from './types.ts';

export const OUTCOME_LABELS: Record<CheckOutcome, string> = {
  fumble: 'ファンブル',
  failure: '失敗',
  single: '成功',
  double: 'ダブル',
  triple: 'トリプル',
  miracle: 'ミラクル',
  catastrophe: 'カタストロフ',
};

export const cryptoRng: Rng = (sides) => randomInt(1, sides + 1);

export function rollD(count: number, sides: number, rng: Rng = cryptoRng): number[] {
  if (!Number.isInteger(count) || count < 0) throw new RangeError(`ダイス数が不正: ${count}`);
  if (!Number.isInteger(sides) || sides < 1) throw new RangeError(`面数が不正: ${sides}`);
  return Array.from({ length: count }, () => rng(sides));
}

export function classifyOutcome(successes: number): CheckOutcome {
  if (successes < 0) return 'fumble';
  if (successes === 0) return 'failure';
  if (successes === 1) return 'single';
  if (successes === 2) return 'double';
  if (successes === 3) return 'triple';
  if (successes <= 9) return 'miracle';
  return 'catastrophe';
}

export function evaluateDice(
  dice: number[],
  threshold: number,
  requiredSuccesses = 1,
): CheckResult {
  const criticals = dice.filter((d) => d === 1).length;
  const hits = dice.filter((d) => d <= threshold).length;
  const fumbles = dice.filter((d) => d === 10).length;
  const successes = criticals + hits - fumbles;
  const outcome = classifyOutcome(successes);
  return {
    numDice: dice.length,
    threshold,
    dice: [...dice],
    criticals,
    hits,
    fumbles,
    successes,
    outcome,
    outcomeLabel: OUTCOME_LABELS[outcome],
    requiredSuccesses,
    passed: successes >= requiredSuccesses,
    zeroDiceFumble: false,
  };
}

export function rollEmoklore(
  numDice: number,
  threshold: number,
  options: { requiredSuccesses?: number; rng?: Rng } = {},
): CheckResult {
  const requiredSuccesses = options.requiredSuccesses ?? 1;
  if (numDice <= 0) {
    return {
      numDice,
      threshold,
      dice: [],
      criticals: 0,
      hits: 0,
      fumbles: 0,
      successes: -1,
      outcome: 'fumble',
      outcomeLabel: OUTCOME_LABELS.fumble,
      requiredSuccesses,
      passed: false,
      zeroDiceFumble: true,
    };
  }
  const dice = rollD(numDice, 10, options.rng ?? cryptoRng);
  return evaluateDice(dice, threshold, requiredSuccesses);
}

// 1D3、2D6+3、1D10*10、定数などの単純なダイス式を評価する
export function rollFormula(
  formula: string,
  rng: Rng = cryptoRng,
): { rolls: number[]; total: number } {
  if (/^\s*\d+\s*$/.test(formula)) {
    return { rolls: [], total: Number(formula.trim()) };
  }
  const m = /^\s*(?:(\d+)[dD](\d+))?(?:\s*([+\-*])\s*(\d+))?\s*$/.exec(formula);
  if (!m || (!m[1] && !m[4])) throw new Error(`未対応のダイス式: ${formula}`);
  const count = m[1] ? Number(m[1]) : 0;
  const sides = m[2] ? Number(m[2]) : 0;
  const rolls = count > 0 ? rollD(count, sides, rng) : [];
  let total = rolls.reduce((sum, n) => sum + n, 0);
  if (m[3] && m[4]) {
    const rhs = Number(m[4]);
    if (m[3] === '+') total += rhs;
    else if (m[3] === '-') total -= rhs;
    else if (m[3] === '*') total *= rhs;
  } else if (!m[1] && m[4]) {
    total = Number(m[4]);
  }
  return { rolls, total };
}

// BCDice Emoklore.rb の Arithmetic.eval(..., RoundType::FLOOR) 相当（整数四則演算のみ）
function evalArithmeticFloor(expr: string): number | null {
  const tokens = expr.match(/\d+|[+\-*/]/g);
  if (!tokens || tokens.join('') !== expr) return null;
  let pos = 0;

  const parseTerm = (): number | null => {
    const head = tokens[pos++];
    if (!head || !/^\d+$/.test(head)) return null;
    let value = Number(head);
    while (pos < tokens.length && (tokens[pos] === '*' || tokens[pos] === '/')) {
      const op = tokens[pos++];
      const rhsTok = tokens[pos++];
      if (!rhsTok || !/^\d+$/.test(rhsTok)) return null;
      const rhs = Number(rhsTok);
      if (op === '/') {
        if (rhs === 0) return null;
        value = Math.floor(value / rhs);
      } else {
        value *= rhs;
      }
    }
    return value;
  };

  let total = parseTerm();
  if (total === null) return null;
  while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
    const op = tokens[pos++];
    const rhs = parseTerm();
    if (rhs === null) return null;
    total = op === '+' ? total + rhs : total - rhs;
  }
  return pos === tokens.length ? total : null;
}

export function evalBcdiceCommand(command: string, rng: Rng = cryptoRng): CheckResult | null {
  const head = command.trim().split(/\s+/)[0]?.toUpperCase();
  if (!head) return null;

  const dm = /^([+\-*/\d]+)?DM<=([+\-*/\d]+)(?:E(-?\d+))?$/.exec(head);
  if (dm) {
    const baseDice = dm[1] ? evalArithmeticFloor(dm[1]) : 1;
    const threshold = dm[2] ? evalArithmeticFloor(dm[2]) : null;
    if (baseDice === null || threshold === null) return null;
    const modifier = dm[3] ? Number(dm[3]) : 0;
    return rollEmoklore(baseDice + modifier, threshold, { rng });
  }

  const da = /^(B|\d+)?DA(\d+)(?:\+(\d+))?$/.exec(head);
  if (da) {
    const levelToken = da[1];
    const ability = Number(da[2]);
    const bonus = da[3] ? Number(da[3]) : 0;
    const baseDice = levelToken === 'B' ? 1 : levelToken ? Number(levelToken) : 1;
    const levelValue = levelToken === 'B' || !levelToken ? 0 : Number(levelToken);
    return rollEmoklore(baseDice + bonus, levelValue + ability, { rng });
  }

  return null;
}
