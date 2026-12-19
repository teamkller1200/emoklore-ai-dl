import type { DatabaseSync } from 'node:sqlite';
import { createInitialStatus } from '../rules/index.ts';
import type {
  Abilities,
  CharacterSkill,
  CharacterStatus,
  CheckResult,
  Condition,
  EmotionMatch,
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
  order: Array<{ id: string; name: string; initiative: number; tieBreaker: number[] }>;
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
  pendingApproval: PendingApproval | null;
  round: RoundView | null;
  revealedHandouts: RevealedHandoutView[];
  declarations: string[];
  sceneTitle: string;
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

export function appendEvent(
  db: DatabaseSync,
  sessionId: string,
  type: string,
  payload: Record<string, unknown>,
  visibleTo: string | null = null,
): SessionEventRecord {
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
  return rows.map((r) => ({
    id: r.id,
    sessionId: r.session_id,
    seq: r.seq,
    type: r.type,
    payload: JSON.parse(r.payload_json) as Record<string, unknown>,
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

export function invalidateEventsByAiTurn(
  db: DatabaseSync,
  sessionId: string,
  aiTurnId: string,
): number {
  const rows = db
    .prepare(
      'SELECT id, payload_json FROM events WHERE session_id = ? AND invalidated = 0',
    )
    .all(sessionId) as unknown as Array<{ id: string; payload_json: string }>;
  let count = 0;
  const stmt = db.prepare('UPDATE events SET invalidated = 1 WHERE id = ?');
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      if (payload.aiTurnId === aiTurnId) {
        stmt.run(row.id);
        count++;
      }
    } catch {
      // 不正なJSONは無視する
    }
  }
  return count;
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
  const declaredSet = new Set<string>();
  const revealedHandouts: RevealedHandoutView[] = [];
  let pendingApproval: PendingApproval | null = null;
  let round: RoundView | null = null;
  let sceneTitle = sessionRow.scene_title;
  let activeSpeaker: string | null = null;
  let stopped = false;
  let lastSeq = 0;

  for (const ev of events) {
    lastSeq = ev.seq;
    const p = ev.payload;

    if (ev.type === 'chat') {
      if (p.kind === 'action' && typeof p.playerId === 'string') {
        declaredSet.add(p.playerId);
      }
    } else if (ev.type === 'dl_narration' && p.isRuleAnswer === true) {
      // \u30eb\u30fc\u30eb\u8cea\u554f\u3078\u306e\u56de\u7b54\u306f\u9032\u884c\u4e2d\u306e\u884c\u52d5\u5ba3\u8a00\u3084\u767a\u8a71\u8005\u3092\u5909\u3048\u306a\u3044
    } else if (ev.type === 'dl_narration') {
      declaredSet.clear();
      stopped = false;
      if (typeof p.sceneTitle === 'string' && p.sceneTitle.trim()) {
        sceneTitle = p.sceneTitle.trim();
      }
      if (Array.isArray(p.segments) && p.segments.length > 0) {
        const lastSeg = p.segments[p.segments.length - 1] as NarrationSegment | undefined;
        activeSpeaker = lastSeg?.speaker ?? null;
      }
    } else if (ev.type === 'scene_changed') {
      if (typeof p.sceneTitle === 'string' && p.sceneTitle.trim()) {
        sceneTitle = p.sceneTitle.trim();
      }
    } else if (ev.type === 'declarations_cleared') {
      declaredSet.clear();
    } else if (ev.type === 'stop_signal') {
      stopped = true;
    } else if (ev.type === 'check_requested' && typeof p.checkId === 'string') {
      pendingMap.set(p.checkId, {
        ...(p as unknown as Omit<PendingCheck, 'seq'>),
        seq: ev.seq,
      });
    } else if (ev.type === 'check_cancelled' && typeof p.checkId === 'string') {
      pendingMap.delete(p.checkId);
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
      round = {
        active: true,
        initiativeAbility: String(p.initiativeAbility ?? ''),
        plusSkillName: typeof p.plusSkillName === 'string' ? p.plusSkillName : null,
        endCondition: String(p.endCondition ?? ''),
        order: Array.isArray(p.order)
          ? (p.order as RoundView['order'])
          : [],
      };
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
      pendingMap.delete(p.checkId);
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
    pendingApproval,
    round,
    revealedHandouts,
    declarations: [...declaredSet],
    sceneTitle,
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
};
