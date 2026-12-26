import test from 'node:test';
import assert from 'node:assert/strict';
import {
  actTurn,
  advanceRound,
  calcDefenseMitigation,
  createRound,
  currentTurnId,
  endRound,
  takeTurn,
  useEvasion,
  waitTurn,
} from './round.ts';

test('イニシアチブ降順と、同値時の1D10昇順タイブレーク（再同値含む）', () => {
  const rolls = [5, 5, 8, 2]; // 1回目は同値5/5、振り直しで8/2 → bがaより先
  let idx = 0;
  const round = createRound(
    [
      { id: 'a', name: 'A', initiative: 5 },
      { id: 'b', name: 'B', initiative: 5 },
      { id: 'c', name: 'C', initiative: 7 },
      { id: 'd', name: 'D', initiative: 3 },
    ],
    { initiativeAbility: '身体', rng: () => rolls[idx++]! },
  );
  assert.deepEqual(round.turnOrder, ['c', 'b', 'a', 'd']);
});

test('待機はラウンド末尾でイニシアチブ昇順になり、リアクション専念は手番から外れる', () => {
  let round = createRound(
    [
      { id: 'fast', name: 'Fast', initiative: 7 },
      { id: 'mid', name: 'Mid', initiative: 5, crisisSenseLevel: 2 },
      { id: 'slow', name: 'Slow', initiative: 3 },
      { id: 'guard', name: 'Guard', initiative: 6, reactionFocus: true },
    ],
    { initiativeAbility: '身体' },
  );
  // guard はリアクション専念のため通常手番に入らない
  assert.deepEqual(round.turnOrder, ['fast', 'mid', 'slow']);
  const guard = round.participants.find((p) => p.id === 'guard')!;
  assert.equal(guard.maxEvasions, 2); // 基本1 + 専念1
  assert.equal(calcDefenseMitigation(2, true), 4);
  assert.equal(calcDefenseMitigation(2, false), 2);

  // fast(7) と mid(5) が待機 → 末尾で mid(5) → fast(7) の順
  round = waitTurn(round);
  round = waitTurn(round);
  assert.equal(currentTurnId(round), 'slow');
  round = actTurn(round);
  assert.equal(currentTurnId(round), 'mid');
  round = actTurn(round);
  assert.equal(currentTurnId(round), 'fast');
  round = actTurn(round);
  assert.equal(currentTurnId(round), null);

  // 危機察知Lv2の回避上限は2回
  const e1 = useEvasion(round, 'mid');
  const e2 = useEvasion(e1.state, 'mid');
  const e3 = useEvasion(e2.state, 'mid');
  assert.equal(e1.allowed, true);
  assert.equal(e2.allowed, true);
  assert.equal(e3.allowed, false);

  // 次ラウンドでリセット
  const r2 = advanceRound(e2.state, ['slow']);
  assert.equal(r2.round, 2);
  assert.deepEqual(r2.turnOrder, ['fast', 'guard', 'mid']);
  assert.equal(r2.participants.find((p) => p.id === 'mid')!.remainingEvasions, 2);
  assert.equal(currentTurnId(endRound(r2)), null);
});

test('takeTurn: 手番以外・開始後の専念・2回目の待機は null になる', () => {
  const start = createRound(
    [
      { id: 'a', name: 'A', initiative: 7 },
      { id: 'b', name: 'B', initiative: 5 },
    ],
    { initiativeAbility: '身体' },
  );
  assert.equal(takeTurn(start, 'act', 'b'), null);
  const focused = takeTurn(start, 'focus', 'b')!;
  assert.deepEqual(focused.turnOrder, ['a']);
  assert.equal(focused.participants.find((p) => p.id === 'b')!.maxEvasions, 2);
  assert.equal(takeTurn(focused, 'focus', 'b'), null);
  const waited = takeTurn(start, 'wait', 'a')!;
  assert.equal(currentTurnId(waited), 'b');
  assert.equal(takeTurn(waited, 'focus', 'b'), null);
  const last = takeTurn(waited, 'act', 'b')!;
  assert.equal(currentTurnId(last), 'a');
  assert.equal(takeTurn(last, 'wait', 'a'), null);
  assert.equal(currentTurnId(takeTurn(last, 'pass', 'a')!), null);
});
