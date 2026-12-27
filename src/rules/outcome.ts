import type { CheckOutcome, CheckResult } from './types.ts';

export const OUTCOME_LABELS: Record<CheckOutcome, string> = {
  fumble: 'ファンブル',
  failure: '失敗',
  single: '成功',
  double: 'ダブル',
  triple: 'トリプル',
  miracle: 'ミラクル',
  catastrophe: 'カタストロフ',
};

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
