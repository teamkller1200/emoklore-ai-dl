import test from 'node:test';
import assert from 'node:assert/strict';
import { cryptoRng, evalBcdiceCommand } from './dice.ts';
import type { CheckOutcome, Rng } from './types.ts';

function fixedRng(values: readonly number[]): Rng {
  let idx = 0;
  return () => {
    const val = values[idx++];
    if (val === undefined) throw new Error(`固定乱数が不足（index ${idx - 1}）`);
    return val;
  };
}

interface BcdiceCase {
  input: string;
  rands: number[];
  numDice: number;
  threshold: number;
  successes: number;
  outcome: CheckOutcome;
  label: string;
  zeroDiceFumble?: boolean;
}

// BCDice test/data/Emoklore.toml の全 DM/DA ケース（1D10>=5 を除く）と照合する
const CASES: BcdiceCase[] = [
  { input: '1DM<=5', rands: [6], numDice: 1, threshold: 5, successes: 0, outcome: 'failure', label: '失敗' },
  { input: '1DM<=5', rands: [5], numDice: 1, threshold: 5, successes: 1, outcome: 'single', label: '成功' },
  { input: '1DM<=5', rands: [1], numDice: 1, threshold: 5, successes: 2, outcome: 'double', label: 'ダブル' },
  { input: 'DM<=5', rands: [1], numDice: 1, threshold: 5, successes: 2, outcome: 'double', label: 'ダブル' },
  { input: '2DM<=5', rands: [1, 6], numDice: 2, threshold: 5, successes: 2, outcome: 'double', label: 'ダブル' },
  { input: '2DM<=5', rands: [1, 1], numDice: 2, threshold: 5, successes: 4, outcome: 'miracle', label: 'ミラクル' },
  { input: '10DM<=3', rands: [4, 7, 10, 3, 6, 9, 2, 5, 8, 1], numDice: 10, threshold: 3, successes: 3, outcome: 'triple', label: 'トリプル' },
  { input: '10DM<=3', rands: [10, 10, 10, 1, 1, 1, 1, 1, 1, 1], numDice: 10, threshold: 3, successes: 11, outcome: 'catastrophe', label: 'カタストロフ' },
  { input: '10DM<=3', rands: [10, 10, 5, 1, 1, 1, 1, 1, 1, 1], numDice: 10, threshold: 3, successes: 12, outcome: 'catastrophe', label: 'カタストロフ' },
  { input: '10DM<=3', rands: [10, 10, 10, 10, 1, 1, 1, 1, 1, 1], numDice: 10, threshold: 3, successes: 8, outcome: 'miracle', label: 'ミラクル' },
  { input: '10DM<=3', rands: [10, 10, 10, 10, 1, 4, 5, 6, 7, 8], numDice: 10, threshold: 3, successes: -2, outcome: 'fumble', label: 'ファンブル' },
  { input: '1DM<=0', rands: [1], numDice: 1, threshold: 0, successes: 1, outcome: 'single', label: '成功' },
  { input: '1DM<=10', rands: [10], numDice: 1, threshold: 10, successes: 0, outcome: 'failure', label: '失敗' },
  { input: '2DA3', rands: [8, 5], numDice: 2, threshold: 5, successes: 1, outcome: 'single', label: '成功' },
  { input: '2DA3+1', rands: [8, 5, 6], numDice: 3, threshold: 5, successes: 1, outcome: 'single', label: '成功' },
  { input: 'DA3+1', rands: [8, 6], numDice: 2, threshold: 3, successes: 0, outcome: 'failure', label: '失敗' },
  { input: '1DA3', rands: [1], numDice: 1, threshold: 4, successes: 2, outcome: 'double', label: 'ダブル' },
  { input: 'bDA3', rands: [1], numDice: 1, threshold: 3, successes: 2, outcome: 'double', label: 'ダブル' },
  { input: 'bDA3+5', rands: [1, 2, 3, 4, 7, 8], numDice: 6, threshold: 3, successes: 4, outcome: 'miracle', label: 'ミラクル' },
  { input: '3DA3+5', rands: [1, 2, 3, 4, 7, 8, 9, 10], numDice: 8, threshold: 6, successes: 4, outcome: 'miracle', label: 'ミラクル' },
  { input: '3DA3+9', rands: [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10], numDice: 12, threshold: 6, successes: -12, outcome: 'fumble', label: 'ファンブル' },
  { input: '3DA3+4 (技能：調査)', rands: [10, 10, 10, 10, 10, 10, 10], numDice: 7, threshold: 6, successes: -7, outcome: 'fumble', label: 'ファンブル' },
  { input: '2+2DM<=5', rands: [3, 4, 6, 7], numDice: 4, threshold: 5, successes: 2, outcome: 'double', label: 'ダブル' },
  { input: '2*3DM<=5', rands: [1, 2, 3, 6, 7, 8], numDice: 6, threshold: 5, successes: 4, outcome: 'miracle', label: 'ミラクル' },
  { input: '2DM<=3+2', rands: [3, 6], numDice: 2, threshold: 5, successes: 1, outcome: 'single', label: '成功' },
  { input: '1+2DM<=3+2', rands: [3, 6, 7], numDice: 3, threshold: 5, successes: 1, outcome: 'single', label: '成功' },
  { input: '3-5DM<=5', rands: [], numDice: -2, threshold: 5, successes: -1, outcome: 'fumble', label: 'ファンブル', zeroDiceFumble: true },
  { input: '2DM<=5E2', rands: [3, 4, 6, 7], numDice: 4, threshold: 5, successes: 2, outcome: 'double', label: 'ダブル' },
  { input: '3DM<=5E-1', rands: [3, 6], numDice: 2, threshold: 5, successes: 1, outcome: 'single', label: '成功' },
  { input: '1DM<=5E-2', rands: [], numDice: -1, threshold: 5, successes: -1, outcome: 'fumble', label: 'ファンブル', zeroDiceFumble: true },
  { input: '1+1DM<=5E2', rands: [3, 4, 6, 7], numDice: 4, threshold: 5, successes: 2, outcome: 'double', label: 'ダブル' },
];

test('BCDice Emoklore.toml の全 DM/DA ケースと一致する', () => {
  for (const c of CASES) {
    const r = evalBcdiceCommand(c.input, fixedRng(c.rands));
    assert.ok(r, `${c.input} が評価できなかった`);
    assert.equal(r.numDice, c.numDice, `${c.input} numDice`);
    assert.equal(r.threshold, c.threshold, `${c.input} threshold`);
    assert.deepEqual(r.dice, c.rands, `${c.input} dice`);
    assert.equal(r.successes, c.successes, `${c.input} successes`);
    assert.equal(r.outcome, c.outcome, `${c.input} outcome`);
    assert.equal(r.outcomeLabel, c.label, `${c.input} label`);
    assert.equal(r.zeroDiceFumble, Boolean(c.zeroDiceFumble), `${c.input} zeroDiceFumble`);
  }
});

test('算術式で割り算は床関数で切り捨てる', () => {
  const r = evalBcdiceCommand('2DM<=5/2', fixedRng([2, 3]));
  assert.ok(r);
  assert.equal(r.threshold, 2);
  assert.equal(r.successes, 1);
});

test('cryptoRng が 1〜10 の整数を返す', () => {
  for (let i = 0; i < 200; i++) {
    const v = cryptoRng(10);
    assert.ok(Number.isInteger(v) && v >= 1 && v <= 10);
  }
});
