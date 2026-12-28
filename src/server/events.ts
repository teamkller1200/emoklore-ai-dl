import type { DatabaseSync } from 'node:sqlite';
import { advanceRound, createInitialStatus, currentTurnId, takeTurn } from '../rules/index.ts';
import type {
  Abilities,
  AbilityKey,
  CharacterSkill,
  CharacterStatus,
  CheckResult,
  Condition,
  EchoEntry,
  EmotionMatch,
  RoundParticipant,
  RoundState,
  RoundTurnAction,
} from '../rules/index.ts';
import { generateId } from './auth.ts';

export type MemberRole = 'host' | 'pl' | 'spectator';

export interface NarrationSegment {
  speaker: string;
  expression?: string;
  style?: string;
  text: string;
}

export interface PendingCheck {
  checkId: string;
  seq: number;
  kind: 'skill' | 'resonance' | 'possession' | 'opposed';
  targetPlayerId: string;
  targetPlayerName: string;
  characterId: string;
  characterName: string;
  skillId?: string;
  skillName?: string;
  specialty?: string;
  diceBonus: number;
  requiredSuccesses: number;
  strength?: number;
  increase?: number;
  emotion?: string;
  reason?: string;
  usedBaseSkill?: boolean;
  numDice?: number;
  threshold?: number;
  opposedGroupId?: string;
  side?: 'a' | 'b';
  defender?: 'a' | 'b' | 'none';
  opponentNpc?: string;
  relatedCheckId?: string;
  harmonyApplied?: boolean;
  npcResult?: CheckResult;
}

// 判定の直後に、エコーを使うかの返事を待っている判定
export interface PendingEcho {
  checkId: string;
  playerId: string;
  characterId: string;
  characterName: string;
}

export type SessionState = 'prep' | 'rules' | 'playing' | 'ended';

interface StatusChange {
  characterId: string;
  from: string;
  to: string;
}

export interface PendingApproval {
  eventId: string;
  seq: number;
  aiTurnId: string;
  segments: NarrationSegment[];
  matchedTerms: string[];
  reason: string;
}

export interface RoundView {
  active: boolean;
  initiativeAbility: string;
  plusSkillName: string | null;
  endCondition: string;
  state: RoundState;
  currentId: string | null; // null なら全員の手番が終わり、DLの描写を待っている
}

export interface RevealedHandoutView {
  id: string;
  title: string;
  text: string;
  seq: number;
}

export interface SessionEventRecord {
  id: string;
  sessionId: string;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  visibleTo: string | null;
  createdAt: string;
}

export interface RebuiltSessionState {
  charStates: Record<string, CharacterStatus>;
  pendingChecks: PendingCheck[];
  pendingEchoes: PendingEcho[];
  pendingApproval: PendingApproval | null;
  round: RoundView | null;
  revealedHandouts: RevealedHandoutView[];
  declarations: string[];
  aiCheckRequested: boolean; // 最後の描写より後に、AI-DLが判定を依頼した
  checkRolled: boolean; // 最後の描写より後に、誰かが判定を振った
  sceneTitle: string; // 最後に切り替わった場面。PCを持たない人の画面に使う
  charScenes: Record<string, string>;
  activeSpeaker: string | null;
  stopped: boolean;
  lastSeq: number;
}

interface RawEventRow {
  id: string;
  session_id: string;
  seq: number;
  type: string;
  payload_json: string;
  visible_to: string | null;
  created_at: string;
}

interface MemberCharacterRow {
  character_id: string;
  abilities_json: string;
  skills_json: string;
  resonance_initial: number;
}

function npcNames(db: DatabaseSync, sessionId: string): string[] {
  const row = db
    .prepare('SELECT sc.npcs_json FROM sessions s JOIN scenarios sc ON sc.id = s.scenario_id WHERE s.id = ?')
    .get(sessionId) as { npcs_json: string } | undefined;
  return (JSON.parse(row?.npcs_json || '[]') as Array<{ name: string }>).map((n) => n.name);
}

// AI-DLは「鳴骸（なきがら）」を「鳴骸」と書くことがある。画像と声を名前で引くため、シナリオの表記にそろえる
function withNpcNames(payload: Record<string, unknown>, names: readonly string[]): Record<string, unknown> {
  if (!Array.isArray(payload.segments)) return payload;
  const key = (name: string): string => name.normalize('NFKC').replace(/\(.*?\)|\s/g, '') || name;
  const segments = (payload.segments as NarrationSegment[]).map((seg) => {
    if (seg.speaker === 'narration') return seg;
    const bare = seg.speaker.replace(/^npc:/i, '').trim();
    const hits = names.includes(bare) ? [bare] : names.filter((n) => key(n) === key(bare));
    return hits.length === 1 ? { ...seg, speaker: `npc:${hits[0]}` } : seg;
  });
  return { ...payload, segments };
}

export function appendEvent(
  db: DatabaseSync,
  sessionId: string,
  type: string,
  rawPayload: Record<string, unknown>,
  visibleTo: string | null = null,
): SessionEventRecord {
  const payload = withNpcNames(rawPayload, rawPayload.segments ? npcNames(db, sessionId) : []);
  const row = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM events WHERE session_id = ?')
    .get(sessionId) as { max_seq: number };
  const seq = row.max_seq + 1;
  const id = generateId();
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO events (id, session_id, seq, type, payload_json, visible_to, invalidated, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
  ).run(id, sessionId, seq, type, JSON.stringify(payload), visibleTo, createdAt);
  return { id, sessionId, seq, type, payload, visibleTo, createdAt };
}

export function getActiveEvents(db: DatabaseSync, sessionId: string): SessionEventRecord[] {
  const rows = db
    .prepare(
      `SELECT id, session_id, seq, type, payload_json, visible_to, created_at
       FROM events
       WHERE session_id = ? AND invalidated = 0
       ORDER BY seq ASC`,
    )
    .all(sessionId) as unknown as RawEventRow[];
  const names = npcNames(db, sessionId);
  return rows.map((r) => ({
    id: r.id,
    sessionId: r.session_id,
    seq: r.seq,
    type: r.type,
    payload: withNpcNames(JSON.parse(r.payload_json) as Record<string, unknown>, names),
    visibleTo: r.visible_to,
    createdAt: r.created_at,
  }));
}

export function filterEventsForViewer(
  events: readonly SessionEventRecord[],
  viewerPlayerId: string,
  viewerRole: MemberRole,
): SessionEventRecord[] {
  if (viewerRole === 'host') return [...events];
  return events.filter((ev) => ev.visibleTo === null || ev.visibleTo === viewerPlayerId);
}

// 元の dl_narration を書き換えずに編集を適用することで、巻き戻し時に編集前へ戻せる
export function applyNarrationEdits(
  events: readonly SessionEventRecord[],
): SessionEventRecord[] {
  const edits = new Map<string, NarrationSegment[]>();
  for (const ev of events) {
    if (ev.type === 'dl_narration_edited' && typeof ev.payload.targetEventId === 'string') {
      const segs = Array.isArray(ev.payload.segments)
        ? (ev.payload.segments as NarrationSegment[])
        : null;
      if (segs && segs.length > 0) edits.set(ev.payload.targetEventId, segs);
    }
  }
  return events
    .filter((ev) => ev.type !== 'dl_narration_edited' && ev.type !== 'dl_narration_pending_resolved')
    .map((ev) => {
      if (ev.type === 'dl_narration' && edits.has(ev.id)) {
        return {
          ...ev,
          payload: { ...ev.payload, segments: edits.get(ev.id)!, edited: true },
        };
      }
      return ev;
    });
}

export function readEchoes(db: DatabaseSync, characterId: string): EchoEntry[] {
  const row = db.prepare('SELECT echoes_json FROM characters WHERE id = ?').get(characterId) as
    | { echoes_json: string }
    | undefined;
  return row ? (JSON.parse(row.echoes_json) as EchoEntry[]) : [];
}

function writeEchoes(db: DatabaseSync, characterId: string, echoes: EchoEntry[]): void {
  db.prepare('UPDATE characters SET echoes_json = ? WHERE id = ?').run(JSON.stringify(echoes), characterId);
}

export function gainEcho(
  db: DatabaseSync,
  sessionId: string,
  character: { id: string; name: string },
  scenarioName: string,
  emotion: string,
): void {
  const echo: EchoEntry = { id: generateId(), scenarioName, emotion, used: false };
  writeEchoes(db, character.id, [...readEchoes(db, character.id), echo]);
  appendEvent(db, sessionId, 'echo_gained', {
    characterId: character.id,
    characterName: character.name,
    echoId: echo.id,
    scenarioName,
    emotion,
  });
}

// 残響は1つにつき生涯1回だけ使える。echoId を省くと、未使用のうち最も古いものを使う
export function consumeEcho(
  db: DatabaseSync,
  sessionId: string,
  effect: 'harmony' | 'echo' | 'noise_gate',
  character: { id: string; name: string },
  echoId: unknown,
  extra: Record<string, unknown>,
): void {
  const echoes = readEchoes(db, character.id);
  const echo = echoes.find((e) => !e.used && (!echoId || e.id === echoId));
  if (!echo) throw new Error('未使用の［∞残響］がありません');
  echo.used = true;
  writeEchoes(db, character.id, echoes);
  appendEvent(db, sessionId, 'echo_used', {
    effect,
    echoId: echo.id,
    characterId: character.id,
    characterName: character.name,
    ...extra,
  });
}

// エコー: 直前の判定結果を無効にして判定待ちへ戻す。憑依判定なら、続けて出た抵抗判定の依頼も取り消す
export function rerollWithEcho(
  db: DatabaseSync,
  sessionId: string,
  target: PendingEcho,
  echoId: unknown,
): void {
  const events = getActiveEvents(db, sessionId);
  const rolled = events.findLast((e) => e.type === 'check_rolled' && e.payload.checkId === target.checkId);
  if (!rolled) throw new Error('振り直す判定が見つかりません');
  const invalidatedEventIds = [
    rolled.id,
    ...events
      .filter((e) => e.type === 'check_requested' && e.payload.relatedCheckId === target.checkId)
      .map((e) => e.id),
  ];
  consumeEcho(db, sessionId, 'echo', { id: target.characterId, name: target.characterName }, echoId, {
    checkId: target.checkId,
    invalidatedEventIds,
    previousResult: rolled.payload.result,
    npcResult: rolled.payload.npcResult,
  });
  const stmt = db.prepare('UPDATE events SET invalidated = 1 WHERE id = ?');
  for (const id of invalidatedEventIds) stmt.run(id);
}

function applyStatusChanges(db: DatabaseSync, changes: readonly StatusChange[]): void {
  const stmt = db.prepare('UPDATE characters SET status = ? WHERE id = ?');
  for (const c of changes) stmt.run(c.to, c.characterId);
}

const invertStatusChanges = (value: unknown): StatusChange[] =>
  (Array.isArray(value) ? (value as StatusChange[]) : []).map((c) => ({ ...c, from: c.to, to: c.from }));

// 逸脱したまま終わった共鳴者はロストにする。終了を取り消したら元に戻す（spec.md 3.10節）
export function setSessionState(
  db: DatabaseSync,
  sessionId: string,
  state: SessionState,
  extra: Record<string, unknown> = {},
): void {
  const { state: from } = db.prepare('SELECT state FROM sessions WHERE id = ?').get(sessionId) as {
    state: SessionState;
  };
  if (from === state) return;
  let statusChanges: StatusChange[] = [];
  if (state === 'ended') {
    statusChanges = Object.entries(rebuildSessionState(db, sessionId).charStates)
      .filter(([, st]) => st.conditions.includes('逸脱'))
      .map(([characterId]) => ({ characterId, from: 'active', to: 'lost' }));
  } else if (from === 'ended') {
    const ended = getActiveEvents(db, sessionId).findLast(
      (e) => e.type === 'session_state_changed' && e.payload.state === 'ended',
    );
    statusChanges = invertStatusChanges(ended?.payload.statusChanges);
  }
  applyStatusChanges(db, statusChanges);
  db.prepare('UPDATE sessions SET state = ? WHERE id = ?').run(state, sessionId);
  appendEvent(db, sessionId, 'session_state_changed', { ...extra, state, from, statusChanges });
}

// 取り消すイベントのうち、events の外（characters、sessions）を書き換えたものを元に戻す
function revertSideEffects(
  db: DatabaseSync,
  sessionId: string,
  events: readonly SessionEventRecord[],
): void {
  for (const { type, payload: p } of [...events].reverse()) {
    if (type === 'session_state_changed' && typeof p.from === 'string') {
      applyStatusChanges(db, invertStatusChanges(p.statusChanges));
      db.prepare('UPDATE sessions SET state = ? WHERE id = ?').run(p.from, sessionId);
    } else if (type === 'echo_gained') {
      const charId = String(p.characterId);
      writeEchoes(db, charId, readEchoes(db, charId).filter((e) => e.id !== p.echoId));
    } else if (type === 'echo_used') {
      const charId = String(p.characterId);
      writeEchoes(
        db,
        charId,
        readEchoes(db, charId).map((e) => (e.id === p.echoId ? { ...e, used: false } : e)),
      );
      const stmt = db.prepare('UPDATE events SET invalidated = 0 WHERE id = ?');
      for (const id of Array.isArray(p.invalidatedEventIds) ? (p.invalidatedEventIds as string[]) : []) stmt.run(id);
    }
  }
}

export function invalidateEventsByAiTurn(
  db: DatabaseSync,
  sessionId: string,
  aiTurnId: string,
): number {
  const targets = getActiveEvents(db, sessionId).filter((e) => e.payload.aiTurnId === aiTurnId);
  revertSideEffects(db, sessionId, targets);
  const stmt = db.prepare('UPDATE events SET invalidated = 1 WHERE id = ?');
  for (const ev of targets) stmt.run(ev.id);
  return targets.length;
}

export function rebuildSessionState(db: DatabaseSync, sessionId: string): RebuiltSessionState {
  const sessionRow = db
    .prepare('SELECT scene_title FROM sessions WHERE id = ?')
    .get(sessionId) as { scene_title: string } | undefined;
  if (!sessionRow) throw new Error(`セッションが見つからない: ${sessionId}`);

  const memberChars = db
    .prepare(
      `SELECT sm.character_id, c.abilities_json, c.skills_json, c.resonance_initial
       FROM session_members sm
       JOIN characters c ON c.id = sm.character_id
       WHERE sm.session_id = ? AND sm.character_id IS NOT NULL`,
    )
    .all(sessionId) as unknown as MemberCharacterRow[];

  const charStates: Record<string, CharacterStatus> = {};
  for (const row of memberChars) {
    const abilities = JSON.parse(row.abilities_json) as Abilities;
    const skills = JSON.parse(row.skills_json) as CharacterSkill[];
    const konjoLevel = skills.find((s) => s.skillId === 'konjo')?.level ?? 0;
    charStates[row.character_id] = createInitialStatus(
      abilities,
      row.resonance_initial,
      konjoLevel,
    );
  }

  const events = getActiveEvents(db, sessionId);
  const pendingMap = new Map<string, PendingCheck>();
  const pendingEchoes = new Map<string, PendingEcho>();
  const dropEchoesOf = (characterId: unknown): void => {
    for (const e of pendingEchoes.values()) if (e.characterId === characterId) pendingEchoes.delete(e.checkId);
  };
  const declaredSet = new Set<string>();
  const revealedHandouts: RevealedHandoutView[] = [];
  let pendingApproval: PendingApproval | null = null;
  let round: RoundView | null = null;
  let sceneTitle = sessionRow.scene_title;
  const charScenes: Record<string, string> = {};
  // characterIds がなければ全PCが移動する
  const moveTo = (title: unknown, characterIds?: unknown): void => {
    if (typeof title !== 'string' || !title.trim()) return;
    sceneTitle = title.trim();
    for (const id of Array.isArray(characterIds) ? characterIds : Object.keys(charStates)) charScenes[String(id)] = sceneTitle;
  };
  moveTo(sessionRow.scene_title);
  let activeSpeaker: string | null = null;
  let stopped = false;
  let aiCheckRequested = false;
  let checkRolled = false;
  let lastSeq = 0;

  for (const ev of events) {
    lastSeq = ev.seq;
    const p = ev.payload;

    if (ev.type === 'chat') {
      if (p.kind === 'action' && typeof p.playerId === 'string') {
        declaredSet.add(p.playerId);
        if (round) round.state = takeTurn(round.state, 'act', String(p.characterId)) ?? round.state;
      }
    } else if (ev.type === 'dl_narration' && p.isRuleAnswer === true) {
      // \u30eb\u30fc\u30eb\u8cea\u554f\u3078\u306e\u56de\u7b54\u306f\u9032\u884c\u4e2d\u306e\u884c\u52d5\u5ba3\u8a00\u3084\u767a\u8a71\u8005\u3092\u5909\u3048\u306a\u3044
    } else if (ev.type === 'dl_narration') {
      declaredSet.clear();
      aiCheckRequested = false;
      checkRolled = false;
      pendingEchoes.clear();
      if (round && currentTurnId(round.state) === null) round.state = advanceRound(round.state);
      stopped = false;
      moveTo(p.sceneTitle);
      if (Array.isArray(p.segments) && p.segments.length > 0) {
        const lastSeg = p.segments[p.segments.length - 1] as NarrationSegment | undefined;
        activeSpeaker = lastSeg?.speaker ?? null;
      }
    } else if (ev.type === 'scene_changed') {
      moveTo(p.sceneTitle, p.characterIds);
    } else if (ev.type === 'declarations_cleared') {
      declaredSet.clear();
    } else if (ev.type === 'stop_signal') {
      stopped = true;
    } else if (ev.type === 'check_requested' && typeof p.checkId === 'string') {
      // 憑依判定に続く抵抗判定は、元の判定を依頼した側に合わせる
      if (!p.byHost && !p.relatedCheckId) aiCheckRequested = true;
      pendingMap.set(p.checkId, {
        ...(p as unknown as Omit<PendingCheck, 'seq'>),
        seq: ev.seq,
      });
    } else if (ev.type === 'check_cancelled' && typeof p.checkId === 'string') {
      pendingMap.delete(p.checkId);
    } else if (ev.type === 'echo_used' && typeof p.characterId === 'string') {
      const check = pendingMap.get(String(p.checkId ?? ''));
      if (p.effect === 'harmony' && check) check.harmonyApplied = true;
      if (p.effect === 'echo') {
        pendingEchoes.delete(String(p.checkId));
        if (check && p.npcResult) check.npcResult = p.npcResult as CheckResult;
      }
      const cur = charStates[p.characterId];
      if (p.effect === 'noise_gate' && cur && typeof p.newResonanceLevel === 'number') {
        const conditions: Condition[] = cur.conditions.filter((c) => c !== '逸脱');
        if (p.newResonanceLevel >= 10) conditions.push('逸脱');
        charStates[p.characterId] = { ...cur, resonanceLevel: p.newResonanceLevel, conditions };
      }
    } else if (ev.type === 'echo_declined') {
      pendingEchoes.delete(String(p.checkId));
    } else if (ev.type === 'dl_narration_pending') {
      pendingApproval = {
        eventId: ev.id,
        seq: ev.seq,
        aiTurnId: String(p.aiTurnId ?? ''),
        segments: Array.isArray(p.segments) ? (p.segments as NarrationSegment[]) : [],
        matchedTerms: Array.isArray(p.matchedTerms) ? (p.matchedTerms as string[]) : [],
        reason: String(p.reason ?? ''),
      };
    } else if (ev.type === 'dl_narration_pending_resolved') {
      if (pendingApproval && pendingApproval.eventId === p.targetEventId) {
        pendingApproval = null;
      }
    } else if (ev.type === 'round_started') {
      const participants = (Array.isArray(p.order) ? (p.order as RoundParticipant[]) : []).map((o) => ({
        ...o,
        state: 'active' as const,
      }));
      round = {
        active: true,
        initiativeAbility: String(p.initiativeAbility ?? ''),
        plusSkillName: typeof p.plusSkillName === 'string' ? p.plusSkillName : null,
        endCondition: String(p.endCondition ?? ''),
        state: {
          round: 1,
          initiativeAbility: String(p.initiativeAbility ?? '') as AbilityKey,
          plusSkillId: null,
          participants,
          turnOrder: participants.map((o) => o.id),
          waitingOrder: [],
          currentIndex: 0,
          ended: false,
        },
        currentId: null,
      };
    } else if (ev.type === 'round_turn') {
      // 描写の作り直しで前提が変わった操作は無視する
      if (round) round.state = takeTurn(round.state, p.action as RoundTurnAction, String(p.characterId)) ?? round.state;
    } else if (ev.type === 'round_ended') {
      round = null;
    } else if (ev.type === 'handout_revealed') {
      revealedHandouts.push({
        id: String(p.id ?? ev.id),
        title: String(p.title ?? ''),
        text: String(p.text ?? ''),
        seq: ev.seq,
      });
    } else if (ev.type === 'check_rolled' && typeof p.checkId === 'string') {
      checkRolled = true;
      const rolledCheck = pendingMap.get(p.checkId);
      pendingMap.delete(p.checkId);
      dropEchoesOf(p.characterId);
      if (p.echoAvailable && rolledCheck) {
        pendingEchoes.set(p.checkId, {
          checkId: p.checkId,
          playerId: rolledCheck.targetPlayerId,
          characterId: rolledCheck.characterId,
          characterName: rolledCheck.characterName,
        });
      }
      if (
        (p.kind === 'resonance' || p.kind === 'possession') &&
        typeof p.characterId === 'string' &&
        typeof p.newResonanceLevel === 'number'
      ) {
        const cur = charStates[p.characterId];
        if (cur) {
          const nextRes = p.newResonanceLevel;
          const conditions: Condition[] = cur.conditions.filter((c) => c !== '逸脱');
          if (nextRes >= 10) conditions.push('逸脱');
          if (p.kind === 'possession' && p.voluntarySurrender && !conditions.includes('憑依')) {
            conditions.push('憑依');
          }
          charStates[p.characterId] = {
            ...cur,
            resonanceLevel: nextRes,
            conditions,
          };
        }
      }
      // 憑依抵抗判定（自我）に失敗したら【憑依】を付与する
      if (
        p.kind === 'skill' &&
        p.isPossessionResistance &&
        typeof p.characterId === 'string' &&
        p.result &&
        typeof p.result === 'object' &&
        !(p.result as CheckResult).passed
      ) {
        const cur = charStates[p.characterId];
        if (cur && !cur.conditions.includes('憑依')) {
          charStates[p.characterId] = {
            ...cur,
            conditions: [...cur.conditions, '憑依'],
          };
        }
      }
    } else if (ev.type === 'possession_surrender' && typeof p.characterId === 'string') {
      dropEchoesOf(p.characterId);
      const cur = charStates[p.characterId];
      if (cur && !cur.conditions.includes('憑依')) {
        charStates[p.characterId] = {
          ...cur,
          conditions: [...cur.conditions, '憑依'],
        };
      }
      if (typeof p.cancelCheckId === 'string') {
        pendingMap.delete(p.cancelCheckId);
      }
    } else if (ev.type === 'stat_adjusted' && typeof p.characterId === 'string') {
      const cur = charStates[p.characterId];
      const changes = (p.changes ?? {}) as {
        hp?: number;
        mp?: number;
        resonanceLevel?: number;
        konjoLevel?: number;
        conditions?: Condition[];
      };
      if (cur) {
        const nextHp =
          typeof changes.hp === 'number' ? Math.min(cur.maxHp, changes.hp) : cur.hp;
        const nextMp =
          typeof changes.mp === 'number' ? Math.min(cur.maxMp, changes.mp) : cur.mp;
        const nextRes =
          typeof changes.resonanceLevel === 'number'
            ? Math.max(1, changes.resonanceLevel)
            : cur.resonanceLevel;
        const nextKonjo =
          typeof changes.konjoLevel === 'number'
            ? Math.max(0, changes.konjoLevel)
            : cur.konjoLevel;
        let conditions = Array.isArray(changes.conditions)
          ? [...new Set(changes.conditions)]
          : [...cur.conditions];
        if (!Array.isArray(changes.conditions) && typeof changes.resonanceLevel === 'number') {
          conditions = conditions.filter((c) => c !== '逸脱');
          if (nextRes >= 10) conditions.push('逸脱');
        }
        charStates[p.characterId] = {
          ...cur,
          hp: nextHp,
          mp: nextMp,
          resonanceLevel: nextRes,
          konjoLevel: nextKonjo,
          conditions,
        };
      }
    }
  }

  if (round) round.currentId = currentTurnId(round.state);

  db.prepare('DELETE FROM char_state WHERE session_id = ?').run(sessionId);
  const upsert = db.prepare(
    `INSERT INTO char_state (session_id, character_id, hp, mp, resonance_level, conditions_json, grit_level)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [charId, st] of Object.entries(charStates)) {
    upsert.run(
      sessionId,
      charId,
      st.hp,
      st.mp,
      st.resonanceLevel,
      JSON.stringify(st.conditions),
      st.konjoLevel,
    );
  }

  return {
    charStates,
    pendingChecks: [...pendingMap.values()],
    pendingEchoes: [...pendingEchoes.values()],
    pendingApproval,
    round,
    revealedHandouts,
    declarations: [...declaredSet],
    aiCheckRequested,
    checkRolled,
    sceneTitle,
    charScenes,
    activeSpeaker,
    stopped,
    lastSeq,
  };
}

export function rewindSession(
  db: DatabaseSync,
  sessionId: string,
  targetSeq: number,
): RebuiltSessionState {
  db.exec('BEGIN');
  try {
    revertSideEffects(db, sessionId, getActiveEvents(db, sessionId).filter((e) => e.seq > targetSeq));
    db.prepare(
      'UPDATE events SET invalidated = 1 WHERE session_id = ? AND seq > ?',
    ).run(sessionId, targetSeq);
    const rebuilt = rebuildSessionState(db, sessionId);
    db.exec('COMMIT');
    return rebuilt;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export type CheckRolledPayload = {
  checkId: string;
  kind: 'skill' | 'resonance' | 'possession' | 'opposed';
  characterId: string;
  characterName: string;
  rolledByPlayerId: string;
  rolledByName: string;
  isProxy: boolean;
  usedHarmony: boolean;
  skillName?: string;
  emotion?: string;
  match?: EmotionMatch;
  result: CheckResult;
  previousResonanceLevel?: number;
  newResonanceLevel?: number;
  howling?: boolean;
  howlingRoll?: number;
  howlingText?: string;
  deviated?: boolean;
  needsResistanceCheck?: boolean;
  voluntarySurrender?: boolean;
  isPossessionResistance?: boolean;
  opposedGroupId?: string;
  opposedOutcome?: string;
  npcResult?: CheckResult;
  echoAvailable?: boolean;
};
