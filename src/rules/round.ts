import { rollD, cryptoRng } from './dice.ts';
import type { AbilityKey, Rng, RoundParticipant, RoundState } from './types.ts';

export interface RoundParticipantInput {
  id: string;
  name: string;
  initiative: number;
  crisisSenseLevel?: number;
  reactionFocus?: boolean;
}

export function getMaxEvasions(crisisSenseLevel: number, reactionFocus: boolean): number {
  return (crisisSenseLevel > 0 ? crisisSenseLevel : 1) + (reactionFocus ? 1 : 0);
}

export function calcDefenseMitigation(successes: number, reactionFocus: boolean): number {
  return Math.max(0, successes) * (reactionFocus ? 2 : 1);
}

// イニシアチブ同値は各自1D10を振り、小さいほうを先にする
function sortByInitiativeWithTieBreak(
  list: RoundParticipant[],
  rng: Rng,
): RoundParticipant[] {
  const byInit = new Map<number, RoundParticipant[]>();
  for (const p of list) {
    const group = byInit.get(p.initiative) ?? [];
    group.push(p);
    byInit.set(p.initiative, group);
  }
  const initValues = [...byInit.keys()].sort((a, b) => b - a);
  const ordered: RoundParticipant[] = [];

  const breakTie = (group: RoundParticipant[]): RoundParticipant[] => {
    if (group.length <= 1) return group;
    const rolled = group.map((p) => {
      const value = rollD(1, 10, rng)[0]!;
      p.tieBreaker.push(value);
      return { p, value };
    });
    const byRoll = new Map<number, RoundParticipant[]>();
    for (const item of rolled) {
      const sub = byRoll.get(item.value) ?? [];
      sub.push(item.p);
      byRoll.set(item.value, sub);
    }
    const result: RoundParticipant[] = [];
    for (const rollVal of [...byRoll.keys()].sort((a, b) => a - b)) {
      result.push(...breakTie(byRoll.get(rollVal)!));
    }
    return result;
  };

  for (const init of initValues) {
    ordered.push(...breakTie(byInit.get(init)!));
  }
  return ordered;
}

export function createRound(
  inputs: readonly RoundParticipantInput[],
  options: { initiativeAbility: AbilityKey; plusSkillId?: string | null; rng?: Rng },
): RoundState {
  const rng = options.rng ?? cryptoRng;
  const participants: RoundParticipant[] = inputs.map((input) => {
    const crisisSenseLevel = input.crisisSenseLevel ?? 0;
    const reactionFocus = input.reactionFocus ?? false;
    const maxEvasions = getMaxEvasions(crisisSenseLevel, reactionFocus);
    return {
      id: input.id,
      name: input.name,
      initiative: input.initiative,
      tieBreaker: [],
      crisisSenseLevel,
      reactionFocus,
      maxEvasions,
      remainingEvasions: maxEvasions,
      state: reactionFocus ? 'reaction_focus' : 'active',
    };
  });
  const ordered = sortByInitiativeWithTieBreak(participants, rng);
  const turnOrder = ordered.filter((p) => !p.reactionFocus).map((p) => p.id);
  return {
    round: 1,
    initiativeAbility: options.initiativeAbility,
    plusSkillId: options.plusSkillId ?? null,
    participants: ordered,
    turnOrder,
    waitingOrder: [],
    currentIndex: 0,
    ended: false,
  };
}

export function currentTurnId(state: RoundState): string | null {
  if (state.ended) return null;
  if (state.currentIndex < state.turnOrder.length) {
    return state.turnOrder[state.currentIndex] ?? null;
  }
  return state.waitingOrder[state.currentIndex - state.turnOrder.length] ?? null;
}

function updateParticipant(
  participants: readonly RoundParticipant[],
  id: string,
  patch: Partial<RoundParticipant>,
): RoundParticipant[] {
  return participants.map((p) => (p.id === id ? { ...p, ...patch } : p));
}

function getParticipant(state: RoundState, id: string): RoundParticipant {
  const p = state.participants.find((x) => x.id === id);
  if (!p) throw new Error(`ラウンドに参加していないID: ${id}`);
  return p;
}

export function actTurn(state: RoundState): RoundState {
  const id = currentTurnId(state);
  if (!id) throw new Error('現在の手番がない');
  return {
    ...state,
    participants: updateParticipant(state.participants, id, { state: 'acted' }),
    currentIndex: state.currentIndex + 1,
  };
}

export function passTurn(state: RoundState): RoundState {
  const id = currentTurnId(state);
  if (!id) throw new Error('現在の手番がない');
  return {
    ...state,
    participants: updateParticipant(state.participants, id, { state: 'passed' }),
    currentIndex: state.currentIndex + 1,
  };
}

export function waitTurn(state: RoundState): RoundState {
  if (state.ended || state.currentIndex >= state.turnOrder.length) {
    throw new Error('待機できるのは通常手番だけ');
  }
  const id = state.turnOrder[state.currentIndex]!;
  const turnOrder = state.turnOrder.filter((_, idx) => idx !== state.currentIndex);
  // 待機した参加者はラウンド最後に、イニシアチブの小さい順で行動する
  const waitingOrder = [...state.waitingOrder, id].sort(
    (a, b) => getParticipant(state, a).initiative - getParticipant(state, b).initiative,
  );
  return {
    ...state,
    participants: updateParticipant(state.participants, id, { state: 'waiting' }),
    turnOrder,
    waitingOrder,
  };
}

export type RoundTurnAction = 'act' | 'pass' | 'wait' | 'focus';

// 手番の操作を適用する。今できない操作なら null を返す
export function takeTurn(state: RoundState, action: RoundTurnAction, id: string): RoundState | null {
  if (action === 'focus') {
    // リアクション専念を宣言できるのは、まだ誰も手番を使っていないラウンド開始時だけ
    const target = state.participants.find((p) => p.id === id);
    if (target?.state !== 'active') return null;
    if (state.participants.some((p) => p.state !== 'active' && p.state !== 'reaction_focus')) return null;
    const maxEvasions = getMaxEvasions(target.crisisSenseLevel, true);
    return {
      ...state,
      participants: updateParticipant(state.participants, id, {
        reactionFocus: true,
        state: 'reaction_focus',
        maxEvasions,
        remainingEvasions: maxEvasions,
      }),
      turnOrder: state.turnOrder.filter((x) => x !== id),
    };
  }
  if (currentTurnId(state) !== id) return null;
  if (action === 'act') return actTurn(state);
  if (action === 'pass') return passTurn(state);
  return state.currentIndex < state.turnOrder.length ? waitTurn(state) : null;
}

export function useEvasion(
  state: RoundState,
  participantId: string,
): { state: RoundState; allowed: boolean } {
  const p = getParticipant(state, participantId);
  if (p.remainingEvasions <= 0) {
    return { state, allowed: false };
  }
  return {
    state: {
      ...state,
      participants: updateParticipant(state.participants, participantId, {
        remainingEvasions: p.remainingEvasions - 1,
      }),
    },
    allowed: true,
  };
}

export function advanceRound(
  state: RoundState,
  reactionFocusIds: readonly string[] = [],
): RoundState {
  const focusSet = new Set(reactionFocusIds);
  const participants = state.participants.map((p) => {
    const reactionFocus = focusSet.has(p.id);
    const maxEvasions = getMaxEvasions(p.crisisSenseLevel, reactionFocus);
    return {
      ...p,
      reactionFocus,
      maxEvasions,
      remainingEvasions: maxEvasions,
      state: reactionFocus ? ('reaction_focus' as const) : ('active' as const),
    };
  });
  const turnOrder = participants.filter((p) => !p.reactionFocus).map((p) => p.id);
  return {
    ...state,
    round: state.round + 1,
    participants,
    turnOrder,
    waitingOrder: [],
    currentIndex: 0,
    ended: false,
  };
}

export function endRound(state: RoundState): RoundState {
  return { ...state, ended: true };
}
