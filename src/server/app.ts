import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { WebSocket, WebSocketServer } from 'ws';
import {
  buildCcfoliaPiece,
  calcHarmonyDiceBonus,
  calcMaxHp,
  calcMaxMp,
  calcResonanceDice,
  calcSkillThreshold,
  cryptoRng,
  getSkillCatalog,
  matchEmotion,
  performResonanceCheck,
  performSkillCheck,
  resolveSkillForCheck,
  validateCharacterCreation,
} from '../rules/index.ts';
import type {
  Abilities,
  CharacterSkill,
  Condition,
  EchoEntry,
  ResonanceEmotions,
  SkillDef,
} from '../rules/index.ts';
import {
  generateId,
  generateToken,
  hashPassphrase,
  hashToken,
  verifyPassphrase,
} from './auth.ts';
import { MAX_AVATAR_BYTES, saveAvatarImage } from './avatars.ts';
import { openDatabase } from './db.ts';
import {
  appendEvent,
  filterEventsForViewer,
  getActiveEvents,
  rebuildSessionState,
  rewindSession,
  type CheckRolledPayload,
  type MemberRole,
  type NarrationSegment,
} from './events.ts';
import { exportSessionLog } from './export.ts';

interface PlayerRow {
  id: string;
  display_name: string;
  token_hash: string;
  created_at: string;
}

interface CharacterRow {
  id: string;
  owner_id: string;
  name: string;
  profile_json: string;
  abilities_json: string;
  skills_json: string;
  emotions_json: string;
  avatar_url: string | null;
  resonance_initial: number;
  status: string;
  echoes_json: string;
  created_at: string;
  updated_at: string;
}

interface SessionRow {
  id: string;
  title: string;
  scene_title: string;
  passphrase_hash: string;
  host_player_id: string;
  scenario_id: string | null;
  state: 'prep' | 'rules' | 'playing' | 'ended';
  house_rules_json: string;
  quickstart: number;
  created_at: string;
}

interface SessionMemberRow {
  session_id: string;
  player_id: string;
  character_id: string | null;
  role: MemberRole;
  ng_topics: string;
  joined_at: string;
  display_name?: string;
}

interface ScenarioNpc {
  id: string;
  name: string;
  initial: string;
  note?: string;
  avatarUrl?: string;
}

interface SessionHandouts {
  public?: string;
  secrets?: Record<string, string>;
}

interface SocketClientMeta {
  roomId: string;
  playerId: string;
  role: MemberRole;
}

export interface AppServerOptions {
  dbPath: string;
  uploadsDir: string;
  staticDir?: string;
}

export interface AppServerHandle {
  server: ReturnType<typeof createServer>;
  db: DatabaseSync;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json),
  });
  res.end(json);
}

function sendText(res: ServerResponse, status: number, contentType: string, body: string): void {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readBuffer(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('リクエストサイズが上限を超えています'), { status: 413 });
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const buf = await readBuffer(req, 2 * 1024 * 1024);
  if (buf.length === 0) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('JSONオブジェクトが必要です');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw Object.assign(new Error('JSONの形式が不正です'), { status: 400 });
  }
}

function serializeCharacter(row: CharacterRow) {
  const abilities = JSON.parse(row.abilities_json) as Abilities;
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    profile: JSON.parse(row.profile_json) as Record<string, string>,
    abilities,
    skills: JSON.parse(row.skills_json) as CharacterSkill[],
    emotions: JSON.parse(row.emotions_json) as ResonanceEmotions,
    avatarUrl: row.avatar_url,
    resonanceInitial: row.resonance_initial,
    status: row.status,
    echoes: JSON.parse(row.echoes_json) as EchoEntry[],
    maxHp: calcMaxHp(abilities),
    maxMp: calcMaxMp(abilities),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function safeServeFile(res: ServerResponse, rootDir: string, relPath: string): boolean {
  const root = resolve(rootDir);
  const full = resolve(root, '.' + relPath);
  if (full !== root && !full.startsWith(root + sep)) return false;
  if (!existsSync(full) || !statSync(full).isFile()) return false;
  const contentType = MIME_TYPES[extname(full).toLowerCase()] ?? 'application/octet-stream';
  const data = readFileSync(full);
  res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': data.length });
  res.end(data);
  return true;
}

export function createAppServer(options: AppServerOptions): AppServerHandle {
  const db = openDatabase(options.dbPath);
  const wss = new WebSocketServer({ noServer: true });
  const wsClients = new Map<WebSocket, SocketClientMeta>();

  const findPlayerByToken = (token: string | null | undefined): PlayerRow | undefined => {
    if (!token) return undefined;
    return db
      .prepare('SELECT id, display_name, token_hash, created_at FROM players WHERE token_hash = ?')
      .get(hashToken(token)) as PlayerRow | undefined;
  };

  const getAuthPlayer = (req: IncomingMessage): PlayerRow | undefined => {
    const auth = req.headers.authorization;
    if (!auth?.startsWith('Bearer ')) return undefined;
    return findPlayerByToken(auth.slice(7).trim());
  };

  const getMember = (sessionId: string, playerId: string): SessionMemberRow | undefined => {
    return db
      .prepare(
        `SELECT sm.session_id, sm.player_id, sm.character_id, sm.role, sm.ng_topics, sm.joined_at, p.display_name
         FROM session_members sm
         JOIN players p ON p.id = sm.player_id
         WHERE sm.session_id = ? AND sm.player_id = ?`,
      )
      .get(sessionId, playerId) as SessionMemberRow | undefined;
  };

  const getSession = (sessionId: string): SessionRow | undefined => {
    return db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as SessionRow | undefined;
  };

  const buildSnapshot = (sessionId: string, viewerPlayerId: string, viewerRole: MemberRole) => {
    const session = getSession(sessionId);
    if (!session) throw new Error('セッションが見つからない');

    const rebuilt = rebuildSessionState(db, sessionId);
    const allEvents = getActiveEvents(db, sessionId);
    const visibleEvents = filterEventsForViewer(allEvents, viewerPlayerId, viewerRole);

    const memberRows = db
      .prepare(
        `SELECT sm.session_id, sm.player_id, sm.character_id, sm.role, sm.ng_topics, sm.joined_at, p.display_name
         FROM session_members sm
         JOIN players p ON p.id = sm.player_id
         WHERE sm.session_id = ?
         ORDER BY sm.joined_at ASC`,
      )
      .all(sessionId) as unknown as SessionMemberRow[];

    const scenarioRow = session.scenario_id
      ? (db
          .prepare('SELECT handouts_json, npcs_json, custom_skills_json FROM scenarios WHERE id = ?')
          .get(session.scenario_id) as
          | { handouts_json: string; npcs_json: string; custom_skills_json: string }
          | undefined)
      : undefined;

    const npcs = scenarioRow ? (JSON.parse(scenarioRow.npcs_json) as ScenarioNpc[]) : [];
    const customSkills = scenarioRow ? (JSON.parse(scenarioRow.custom_skills_json) as SkillDef[]) : [];
    const rawHandouts = scenarioRow ? (JSON.parse(scenarioRow.handouts_json) as SessionHandouts) : {};
    const handouts = {
      public: rawHandouts.public ?? '',
      secret: rawHandouts.secrets?.[viewerPlayerId] ?? null,
      allSecrets: viewerRole === 'host' ? (rawHandouts.secrets ?? {}) : undefined,
    };

    const members = memberRows.map((m) => {
      const charRow = m.character_id
        ? (db.prepare('SELECT * FROM characters WHERE id = ?').get(m.character_id) as CharacterRow | undefined)
        : undefined;
      const charState = m.character_id ? rebuilt.charStates[m.character_id] ?? null : null;
      const isSelf = m.player_id === viewerPlayerId;
      const canSeeFull = isSelf || viewerRole === 'host';

      return {
        playerId: m.player_id,
        displayName: m.display_name ?? '',
        role: m.role,
        characterId: m.character_id,
        declared: rebuilt.declarations.includes(m.player_id),
        ngTopics: canSeeFull ? m.ng_topics : undefined,
        character: charRow
          ? canSeeFull
            ? { ...serializeCharacter(charRow), state: charState }
            : {
                id: charRow.id,
                name: charRow.name,
                avatarUrl: charRow.avatar_url,
                state: charState,
              }
          : null,
      };
    });

    const visiblePending = rebuilt.pendingChecks.filter(
      (c) => viewerRole === 'host' || c.targetPlayerId === viewerPlayerId || true,
    );

    const plMembers = members.filter((m) => m.role === 'pl' || (m.role === 'host' && m.characterId));
    return {
      session: {
        id: session.id,
        title: session.title,
        sceneTitle: rebuilt.sceneTitle,
        state: session.state,
        quickstart: Boolean(session.quickstart),
        hostPlayerId: session.host_player_id,
      },
      viewer: { playerId: viewerPlayerId, role: viewerRole },
      npcs,
      customSkills,
      handouts,
      members,
      events: visibleEvents,
      pendingChecks: visiblePending,
      declarationCount: rebuilt.declarations.length,
      declarationTargetCount: plMembers.length,
      activeSpeaker: rebuilt.activeSpeaker,
      stopped: rebuilt.stopped,
      lastSeq: rebuilt.lastSeq,
    };
  };

  const broadcastSnapshot = (sessionId: string): void => {
    for (const [ws, meta] of wsClients.entries()) {
      if (meta.roomId !== sessionId || ws.readyState !== WebSocket.OPEN) continue;
      const member = getMember(sessionId, meta.playerId);
      if (!member) continue;
      meta.role = member.role;
      const snapshot = buildSnapshot(sessionId, meta.playerId, meta.role);
      ws.send(JSON.stringify({ type: 'snapshot', snapshot }));
    }
  };

  const getCustomSkillsForSession = (session: SessionRow): SkillDef[] => {
    if (!session.scenario_id) return [];
    const row = db
      .prepare('SELECT custom_skills_json FROM scenarios WHERE id = ?')
      .get(session.scenario_id) as { custom_skills_json: string } | undefined;
    return row ? (JSON.parse(row.custom_skills_json) as SkillDef[]) : [];
  };

  const handleWsMessage = (ws: WebSocket, meta: SocketClientMeta, raw: string): void => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      ws.send(JSON.stringify({ type: 'error', message: 'メッセージ形式が不正です' }));
      return;
    }

    const session = getSession(meta.roomId);
    const member = getMember(meta.roomId, meta.playerId);
    if (!session || !member) {
      ws.send(JSON.stringify({ type: 'error', message: 'ルームに所属していません' }));
      return;
    }

    const actionType = msg.type;
    const isHost = member.role === 'host';
    const isSpectator = member.role === 'spectator';
    const playerName = member.display_name ?? '';
    const ownChar = member.character_id
      ? (db.prepare('SELECT id, name FROM characters WHERE id = ?').get(member.character_id) as
          | { id: string; name: string }
          | undefined)
      : undefined;

    try {
      if (actionType === 'chat') {
        if (isSpectator) throw new Error('観戦者は発言できません');
        const kind = msg.kind;
        const text = typeof msg.text === 'string' ? msg.text.trim() : '';
        if (!text) throw new Error('メッセージが空です');
        if (kind !== 'rp' && kind !== 'action' && kind !== 'secret_to_dl' && kind !== 'rule_question') {
          throw new Error('発言の種類が不正です');
        }
        const visibleTo = kind === 'secret_to_dl' ? meta.playerId : null;
        appendEvent(
          db,
          meta.roomId,
          'chat',
          {
            playerId: meta.playerId,
            playerName,
            characterId: ownChar?.id ?? null,
            characterName: ownChar?.name ?? null,
            kind,
            text,
          },
          visibleTo,
        );
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'dl_narration') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const rawSegs = Array.isArray(msg.segments) ? msg.segments : [];
        const segments: NarrationSegment[] = rawSegs
          .map((s) => {
            const item = s as Record<string, unknown>;
            return {
              speaker: typeof item.speaker === 'string' && item.speaker.trim() ? item.speaker.trim() : 'narration',
              ...(typeof item.expression === 'string' && item.expression.trim()
                ? { expression: item.expression.trim() }
                : {}),
              text: typeof item.text === 'string' ? item.text.trim() : '',
            };
          })
          .filter((s) => s.text.length > 0);
        if (segments.length === 0) throw new Error('描写が空です');
        const sceneTitle = typeof msg.sceneTitle === 'string' && msg.sceneTitle.trim() ? msg.sceneTitle.trim() : undefined;
        appendEvent(db, meta.roomId, 'dl_narration', {
          segments,
          ...(sceneTitle ? { sceneTitle } : {}),
        });
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'dl_secret') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const targetPlayerId = typeof msg.targetPlayerId === 'string' ? msg.targetPlayerId : '';
        const text = typeof msg.text === 'string' ? msg.text.trim() : '';
        const target = getMember(meta.roomId, targetPlayerId);
        if (!target || !text) throw new Error('宛先または本文が不正です');
        appendEvent(
          db,
          meta.roomId,
          'dl_secret',
          {
            targetPlayerId,
            targetPlayerName: target.display_name ?? '',
            text,
          },
          targetPlayerId,
        );
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'request_check') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const kind = msg.kind === 'resonance' ? 'resonance' : 'skill';
        const targetPlayerId = typeof msg.targetPlayerId === 'string' ? msg.targetPlayerId : '';
        const target = getMember(meta.roomId, targetPlayerId);
        if (!target || !target.character_id) {
          throw new Error('対象プレイヤーにキャラクターが割り当てられていません');
        }
        const charRow = db.prepare('SELECT * FROM characters WHERE id = ?').get(target.character_id) as
          | CharacterRow
          | undefined;
        if (!charRow) throw new Error('キャラクターが見つかりません');

        const rebuilt = rebuildSessionState(db, meta.roomId);
        const charState = rebuilt.charStates[charRow.id];
        const abilities = JSON.parse(charRow.abilities_json) as Abilities;
        const skills = JSON.parse(charRow.skills_json) as CharacterSkill[];
        const emotions = JSON.parse(charRow.emotions_json) as ResonanceEmotions;
        const diceBonus = Number.isInteger(msg.diceBonus) ? Number(msg.diceBonus) : 0;
        const requiredSuccesses = Number.isInteger(msg.requiredSuccesses)
          ? Math.max(1, Number(msg.requiredSuccesses))
          : 1;
        const reason = typeof msg.reason === 'string' ? msg.reason.trim() : '';
        const checkId = generateId();

        if (kind === 'skill') {
          const skillId = typeof msg.skillId === 'string' ? msg.skillId : '';
          const specialty = typeof msg.specialty === 'string' && msg.specialty.trim() ? msg.specialty.trim() : undefined;
          const customSkills = getCustomSkillsForSession(session);
          const resolved = resolveSkillForCheck(skills, skillId, {
            catalog: getSkillCatalog(customSkills),
            specialty,
            quickStart: Boolean(session.quickstart),
          });
          const threshold = calcSkillThreshold(
            resolved.skillDef,
            abilities,
            resolved.level,
            resolved.chosenAbility,
          );
          appendEvent(db, meta.roomId, 'check_requested', {
            checkId,
            kind: 'skill',
            targetPlayerId,
            targetPlayerName: target.display_name ?? '',
            characterId: charRow.id,
            characterName: charRow.name,
            skillId: resolved.skillDef.id,
            skillName: resolved.specialty ? `${resolved.skillDef.name}：${resolved.specialty}` : resolved.skillDef.name,
            specialty: resolved.specialty,
            diceBonus,
            requiredSuccesses,
            usedBaseSkill: resolved.usedBaseSkill,
            numDice: resolved.level + diceBonus,
            threshold,
            reason,
          });
        } else {
          const strength = Number.isInteger(msg.strength) ? Number(msg.strength) : 5;
          const increase = Number.isInteger(msg.increase) ? Number(msg.increase) : 1;
          const emotion = typeof msg.emotion === 'string' ? msg.emotion.trim() : '';
          if (!emotion) throw new Error('共鳴感情が必要です');
          const curRes = charState?.resonanceLevel ?? charRow.resonance_initial;
          const match = matchEmotion(emotions, emotion, Boolean(session.quickstart));
          const numDice = calcResonanceDice(curRes, match, diceBonus);
          appendEvent(db, meta.roomId, 'check_requested', {
            checkId,
            kind: 'resonance',
            targetPlayerId,
            targetPlayerName: target.display_name ?? '',
            characterId: charRow.id,
            characterName: charRow.name,
            strength,
            increase,
            emotion,
            diceBonus,
            requiredSuccesses: 1,
            numDice,
            threshold: strength,
            reason,
          });
        }
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'cancel_check') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const checkId = typeof msg.checkId === 'string' ? msg.checkId : '';
        if (!checkId) throw new Error('checkId が必要です');
        appendEvent(db, meta.roomId, 'check_cancelled', {
          checkId,
          reason: typeof msg.reason === 'string' ? msg.reason.trim() : '',
        });
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'roll_check') {
        if (isSpectator) throw new Error('観戦者はダイスを振れません');
        const checkId = typeof msg.checkId === 'string' ? msg.checkId : '';
        const rebuilt = rebuildSessionState(db, meta.roomId);
        const pending = rebuilt.pendingChecks.find((c) => c.checkId === checkId);
        if (!pending) throw new Error('対象の判定待ちがありません');
        if (pending.targetPlayerId !== meta.playerId && !isHost) {
          throw new Error('この判定を振る権限がありません');
        }
        const charRow = db.prepare('SELECT * FROM characters WHERE id = ?').get(pending.characterId) as
          | CharacterRow
          | undefined;
        if (!charRow) throw new Error('キャラクターが見つかりません');

        const abilities = JSON.parse(charRow.abilities_json) as Abilities;
        const skills = JSON.parse(charRow.skills_json) as CharacterSkill[];
        const emotions = JSON.parse(charRow.emotions_json) as ResonanceEmotions;
        const charState = rebuilt.charStates[charRow.id];
        const curRes = charState?.resonanceLevel ?? charRow.resonance_initial;
        const usedHarmony = Boolean(msg.useHarmony);
        const harmonyBonus = usedHarmony ? calcHarmonyDiceBonus(curRes) : 0;
        const isProxy = pending.targetPlayerId !== meta.playerId;

        let payload: CheckRolledPayload;
        if (pending.kind === 'skill') {
          const customSkills = getCustomSkillsForSession(session);
          const { resolved, result } = performSkillCheck({
            characterSkills: skills,
            abilities,
            skillId: pending.skillId ?? 'chosa',
            specialty: pending.specialty,
            diceBonus: pending.diceBonus,
            harmonyBonus,
            requiredSuccesses: pending.requiredSuccesses,
            quickStart: Boolean(session.quickstart),
            customSkills,
            rng: cryptoRng,
          });
          payload = {
            checkId: pending.checkId,
            kind: 'skill',
            characterId: pending.characterId,
            characterName: pending.characterName,
            rolledByPlayerId: meta.playerId,
            rolledByName: playerName,
            isProxy,
            usedHarmony,
            skillName: resolved.specialty
              ? `${resolved.skillDef.name}：${resolved.specialty}`
              : resolved.skillDef.name,
            result,
          };
        } else {
          const resResult = performResonanceCheck({
            pcEmotions: emotions,
            targetEmotion: pending.emotion ?? '',
            currentLevel: curRes,
            strength: pending.strength ?? 5,
            increase: pending.increase ?? 1,
            diceBonus: pending.diceBonus,
            harmonyBonus,
            quickStart: Boolean(session.quickstart),
            rng: cryptoRng,
          });
          payload = {
            checkId: pending.checkId,
            kind: 'resonance',
            characterId: pending.characterId,
            characterName: pending.characterName,
            rolledByPlayerId: meta.playerId,
            rolledByName: playerName,
            isProxy,
            usedHarmony,
            emotion: pending.emotion,
            match: resResult.match,
            result: resResult.check,
            previousResonanceLevel: resResult.previousLevel,
            newResonanceLevel: resResult.newLevel,
            howling: resResult.howling,
            deviated: resResult.deviated,
          };
        }

        appendEvent(db, meta.roomId, 'check_rolled', payload as unknown as Record<string, unknown>);
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'adjust_stat') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const characterId = typeof msg.characterId === 'string' ? msg.characterId : '';
        const charRow = db.prepare('SELECT id, name FROM characters WHERE id = ?').get(characterId) as
          | { id: string; name: string }
          | undefined;
        if (!charRow) throw new Error('キャラクターが見つかりません');
        const rawChanges = (msg.changes ?? {}) as Record<string, unknown>;
        const changes: {
          hp?: number;
          mp?: number;
          resonanceLevel?: number;
          konjoLevel?: number;
          conditions?: Condition[];
        } = {};
        if (typeof rawChanges.hp === 'number' && Number.isInteger(rawChanges.hp)) changes.hp = rawChanges.hp;
        if (typeof rawChanges.mp === 'number' && Number.isInteger(rawChanges.mp)) changes.mp = rawChanges.mp;
        if (typeof rawChanges.resonanceLevel === 'number' && Number.isInteger(rawChanges.resonanceLevel)) {
          changes.resonanceLevel = rawChanges.resonanceLevel;
        }
        if (typeof rawChanges.konjoLevel === 'number' && Number.isInteger(rawChanges.konjoLevel)) {
          changes.konjoLevel = rawChanges.konjoLevel;
        }
        if (Array.isArray(rawChanges.conditions)) {
          changes.conditions = rawChanges.conditions.filter((c): c is Condition => typeof c === 'string');
        }
        const reason = typeof msg.reason === 'string' ? msg.reason.trim() : '';
        appendEvent(db, meta.roomId, 'stat_adjusted', {
          characterId,
          characterName: charRow.name,
          actorPlayerId: meta.playerId,
          actorName: playerName,
          changes,
          reason,
        });
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'rewind') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const targetSeq = Number(msg.targetSeq);
        if (!Number.isInteger(targetSeq) || targetSeq < 0) throw new Error('巻き戻し位置が不正です');
        rewindSession(db, meta.roomId, targetSeq);
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'advance_declarations') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        appendEvent(db, meta.roomId, 'declarations_cleared', { actorPlayerId: meta.playerId });
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'stop_signal') {
        if (isSpectator) throw new Error('観戦者は操作できません');
        // 押した人の名前はイベントに含めない（spec.md 4.10節）
        appendEvent(db, meta.roomId, 'stop_signal', {
          message: 'ストップが押されました。表現や展開を和らげて進めてください。',
        });
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'update_session_state') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const nextState = msg.state;
        if (nextState !== 'prep' && nextState !== 'rules' && nextState !== 'playing' && nextState !== 'ended') {
          throw new Error('セッション状態が不正です');
        }
        db.prepare('UPDATE sessions SET state = ? WHERE id = ?').run(nextState, meta.roomId);
        appendEvent(db, meta.roomId, 'session_state_changed', { state: nextState });
        broadcastSnapshot(meta.roomId);
        return;
      }

      throw new Error(`未対応のアクション: ${String(actionType)}`);
    } catch (err) {
      ws.send(
        JSON.stringify({
          type: 'error',
          message: err instanceof Error ? err.message : '操作に失敗しました',
        }),
      );
    }
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    try {
      if (method === 'GET' && path === '/api/health') {
        sendJson(res, 200, { status: 'ok' });
        return;
      }

      if (method === 'POST' && path === '/api/players') {
        const body = await readJsonBody(req);
        const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
        if (!displayName) {
          sendJson(res, 400, { error: '表示名を入力してください' });
          return;
        }
        const id = generateId();
        const token = generateToken();
        const now = new Date().toISOString();
        db.prepare('INSERT INTO players (id, display_name, token_hash, created_at) VALUES (?, ?, ?, ?)').run(
          id,
          displayName,
          hashToken(token),
          now,
        );
        sendJson(res, 201, { player: { id, displayName }, token });
        return;
      }

      if (method === 'POST' && path === '/api/handover/claim') {
        const body = await readJsonBody(req);
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        if (!code) {
          sendJson(res, 400, { error: '引き継ぎコードが必要です' });
          return;
        }
        const codeHash = hashToken(code);
        const row = db
          .prepare('SELECT code_hash, session_id, player_id, used FROM handover_codes WHERE code_hash = ?')
          .get(codeHash) as
          | { code_hash: string; session_id: string; player_id: string; used: number }
          | undefined;
        if (!row || row.used) {
          sendJson(res, 403, { error: '引き継ぎコードが無効または使用済みです' });
          return;
        }
        const newToken = generateToken();
        db.exec('BEGIN');
        try {
          db.prepare('UPDATE handover_codes SET used = 1 WHERE code_hash = ?').run(codeHash);
          db.prepare('UPDATE players SET token_hash = ? WHERE id = ?').run(hashToken(newToken), row.player_id);
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
        const player = db
          .prepare('SELECT id, display_name FROM players WHERE id = ?')
          .get(row.player_id) as { id: string; display_name: string };
        sendJson(res, 200, {
          player: { id: player.id, displayName: player.display_name },
          token: newToken,
          roomId: row.session_id,
        });
        return;
      }

      if (path.startsWith('/uploads/') && method === 'GET') {
        const served = safeServeFile(res, options.uploadsDir, path.slice('/uploads'.length));
        if (!served) sendJson(res, 404, { error: 'ファイルが見つかりません' });
        return;
      }

      if (path.startsWith('/api/')) {
        const player = getAuthPlayer(req);
        if (!player) {
          sendJson(res, 401, { error: '認証が必要です' });
          return;
        }

        if (method === 'GET' && path === '/api/me') {
          sendJson(res, 200, { player: { id: player.id, displayName: player.display_name } });
          return;
        }

        if (method === 'POST' && path === '/api/uploads/avatar') {
          const contentType = String(req.headers['content-type'] ?? '');
          let buffer: Buffer;
          if (contentType.includes('application/json')) {
            const body = await readJsonBody(req);
            const b64 = typeof body.dataBase64 === 'string' ? body.dataBase64 : '';
            const cleaned = b64.replace(/^data:[^;]+;base64,/, '');
            buffer = Buffer.from(cleaned, 'base64');
          } else {
            buffer = await readBuffer(req, MAX_AVATAR_BYTES + 1);
          }
          try {
            const saved = saveAvatarImage(options.uploadsDir, buffer);
            sendJson(res, 201, saved);
          } catch (err) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : '画像保存に失敗しました' });
          }
          return;
        }

        if (method === 'POST' && path === '/api/characters/roll-luck') {
          const value = cryptoRng(6);
          const rollId = generateId();
          db.prepare('INSERT INTO luck_rolls (id, player_id, value, created_at) VALUES (?, ?, ?, ?)').run(
            rollId,
            player.id,
            value,
            new Date().toISOString(),
          );
          sendJson(res, 200, { rollId, value });
          return;
        }

        if (method === 'GET' && path === '/api/characters') {
          const rows = db
            .prepare('SELECT * FROM characters WHERE owner_id = ? ORDER BY updated_at DESC')
            .all(player.id) as unknown as CharacterRow[];
          sendJson(res, 200, { characters: rows.map(serializeCharacter) });
          return;
        }

        if (method === 'POST' && (path === '/api/characters' || path === '/api/characters/import')) {
          const body = await readJsonBody(req);
          const source = path.endsWith('/import') && body.character && typeof body.character === 'object'
            ? (body.character as Record<string, unknown>)
            : body;
          const name = typeof source.name === 'string' ? source.name.trim() : '';
          if (!name) {
            sendJson(res, 400, { error: 'キャラクター名を入力してください' });
            return;
          }
          const abilities = source.abilities as Abilities;
          const skills = (Array.isArray(source.skills) ? source.skills : []) as CharacterSkill[];
          const emotions = (source.emotions ?? { surface: '', back: '', roots: '' }) as ResonanceEmotions;
          const quickStart = Boolean(source.quickStart);
          const validation = validateCharacterCreation({ abilities, skills, emotions }, { quickStart });
          if (!validation.valid) {
            sendJson(res, 400, { error: '作成ルールを満たしていません', validation });
            return;
          }
          const id = generateId();
          const now = new Date().toISOString();
          const resInit = skills.find((s) => s.skillId === 'kyomei')?.level ?? 1;
          const profile = (source.profile && typeof source.profile === 'object' ? source.profile : {}) as Record<string, string>;
          const avatarUrl = typeof source.avatarUrl === 'string' && source.avatarUrl.startsWith('/uploads/') ? source.avatarUrl : null;
          const echoes = Array.isArray(source.echoes) ? source.echoes : [];
          db.prepare(
            `INSERT INTO characters (id, owner_id, name, profile_json, abilities_json, skills_json, emotions_json, avatar_url, resonance_initial, status, echoes_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
          ).run(
            id,
            player.id,
            name,
            JSON.stringify(profile),
            JSON.stringify(abilities),
            JSON.stringify(skills),
            JSON.stringify(emotions),
            avatarUrl,
            resInit,
            JSON.stringify(echoes),
            now,
            now,
          );
          const saved = db.prepare('SELECT * FROM characters WHERE id = ?').get(id) as unknown as CharacterRow;
          sendJson(res, 201, { character: serializeCharacter(saved), warnings: validation.warnings });
          return;
        }

        const charMatch = /^\/api\/characters\/([^/]+)(?:\/(duplicate|ccfolia|export))?$/.exec(path);
        if (charMatch) {
          const charId = charMatch[1]!;
          const sub = charMatch[2];
          const row = db.prepare('SELECT * FROM characters WHERE id = ?').get(charId) as CharacterRow | undefined;
          if (!row) {
            sendJson(res, 404, { error: 'キャラクターが見つかりません' });
            return;
          }
          if (row.owner_id !== player.id) {
            sendJson(res, 403, { error: '権限がありません' });
            return;
          }

          if (method === 'GET' && !sub) {
            sendJson(res, 200, { character: serializeCharacter(row) });
            return;
          }
          if (method === 'GET' && sub === 'export') {
            sendJson(res, 200, { version: 1, character: serializeCharacter(row) });
            return;
          }
          if (method === 'GET' && sub === 'ccfolia') {
            const c = serializeCharacter(row);
            const piece = buildCcfoliaPiece(
              {
                name: c.name,
                profile: c.profile,
                abilities: c.abilities,
                skills: c.skills,
                emotions: c.emotions,
                resonanceInitial: c.resonanceInitial,
              },
              { externalUrl: `${url.origin}/characters/${c.id}` },
            );
            sendJson(res, 200, piece);
            return;
          }
          if (method === 'POST' && sub === 'duplicate') {
            const newId = generateId();
            const now = new Date().toISOString();
            db.prepare(
              `INSERT INTO characters (id, owner_id, name, profile_json, abilities_json, skills_json, emotions_json, avatar_url, resonance_initial, status, echoes_json, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
            ).run(
              newId,
              player.id,
              `${row.name}（コピー）`,
              row.profile_json,
              row.abilities_json,
              row.skills_json,
              row.emotions_json,
              row.avatar_url,
              row.resonance_initial,
              row.echoes_json,
              now,
              now,
            );
            const saved = db.prepare('SELECT * FROM characters WHERE id = ?').get(newId) as unknown as CharacterRow;
            sendJson(res, 201, { character: serializeCharacter(saved) });
            return;
          }
          if (method === 'PUT' && !sub) {
            const playing = db
              .prepare(
                `SELECT s.id FROM session_members sm
                 JOIN sessions s ON s.id = sm.session_id
                 WHERE sm.character_id = ? AND s.state = 'playing'
                 LIMIT 1`,
              )
              .get(charId);
            if (playing) {
              sendJson(res, 409, { error: 'セッション進行中のキャラクターは編集できません' });
              return;
            }
            const body = await readJsonBody(req);
            const name = typeof body.name === 'string' ? body.name.trim() : row.name;
            const abilities = (body.abilities ?? JSON.parse(row.abilities_json)) as Abilities;
            const skills = (Array.isArray(body.skills) ? body.skills : JSON.parse(row.skills_json)) as CharacterSkill[];
            const emotions = (body.emotions ?? JSON.parse(row.emotions_json)) as ResonanceEmotions;
            const validation = validateCharacterCreation({ abilities, skills, emotions });
            if (!validation.valid) {
              sendJson(res, 400, { error: '作成ルールを満たしていません', validation });
              return;
            }
            const profile = (body.profile && typeof body.profile === 'object' ? body.profile : JSON.parse(row.profile_json)) as Record<string, string>;
            const avatarUrl =
              body.avatarUrl === null
                ? null
                : typeof body.avatarUrl === 'string' && body.avatarUrl.startsWith('/uploads/')
                  ? body.avatarUrl
                  : row.avatar_url;
            const resInit = skills.find((s) => s.skillId === 'kyomei')?.level ?? 1;
            const now = new Date().toISOString();
            db.prepare(
              `UPDATE characters
               SET name = ?, profile_json = ?, abilities_json = ?, skills_json = ?, emotions_json = ?, avatar_url = ?, resonance_initial = ?, updated_at = ?
               WHERE id = ?`,
            ).run(
              name,
              JSON.stringify(profile),
              JSON.stringify(abilities),
              JSON.stringify(skills),
              JSON.stringify(emotions),
              avatarUrl,
              resInit,
              now,
              charId,
            );
            const updated = db.prepare('SELECT * FROM characters WHERE id = ?').get(charId) as unknown as CharacterRow;
            sendJson(res, 200, { character: serializeCharacter(updated), warnings: validation.warnings });
            return;
          }
          if (method === 'DELETE' && !sub) {
            db.prepare('DELETE FROM characters WHERE id = ?').run(charId);
            sendJson(res, 200, { deleted: true });
            return;
          }
        }

        if (method === 'GET' && path === '/api/rooms') {
          const rows = db
            .prepare(
              `SELECT s.id, s.title, s.scene_title, s.state, s.quickstart, s.created_at, sm.role
               FROM sessions s
               JOIN session_members sm ON sm.session_id = s.id
               WHERE sm.player_id = ?
               ORDER BY s.created_at DESC`,
            )
            .all(player.id) as unknown as Array<{
            id: string;
            title: string;
            scene_title: string;
            state: string;
            quickstart: number;
            created_at: string;
            role: MemberRole;
          }>;
          sendJson(res, 200, {
            rooms: rows.map((r) => ({
              id: r.id,
              title: r.title,
              sceneTitle: r.scene_title,
              state: r.state,
              quickstart: Boolean(r.quickstart),
              role: r.role,
              createdAt: r.created_at,
            })),
          });
          return;
        }

        if (method === 'POST' && path === '/api/rooms') {
          const body = await readJsonBody(req);
          const title = typeof body.title === 'string' ? body.title.trim() : '';
          const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
          if (!title || !passphrase) {
            sendJson(res, 400, { error: 'ルーム名と合言葉を入力してください' });
            return;
          }
          const sceneTitle = typeof body.sceneTitle === 'string' && body.sceneTitle.trim() ? body.sceneTitle.trim() : '導入';
          const quickstart = body.quickstart ? 1 : 0;
          const now = new Date().toISOString();
          const scenarioId = generateId();
          const npcs = Array.isArray(body.npcs) ? body.npcs : [];
          const customSkills = Array.isArray(body.customSkills) ? body.customSkills : [];
          const handouts: SessionHandouts = {
            public: typeof body.publicHandout === 'string' ? body.publicHandout : '',
            secrets: body.secretHandouts && typeof body.secretHandouts === 'object' ? (body.secretHandouts as Record<string, string>) : {},
          };
          db.prepare(
            `INSERT INTO scenarios (id, title, body, summary, handouts_json, npcs_json, custom_skills_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            scenarioId,
            title,
            typeof body.scenarioBody === 'string' ? body.scenarioBody : '',
            typeof body.summary === 'string' ? body.summary : '',
            JSON.stringify(handouts),
            JSON.stringify(npcs),
            JSON.stringify(customSkills),
            now,
          );
          const roomId = generateId();
          db.prepare(
            `INSERT INTO sessions (id, title, scene_title, passphrase_hash, host_player_id, scenario_id, state, quickstart, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'playing', ?, ?)`,
          ).run(roomId, title, sceneTitle, hashPassphrase(passphrase), player.id, scenarioId, quickstart, now);

          const characterId = typeof body.characterId === 'string' && body.characterId ? body.characterId : null;
          db.prepare(
            `INSERT INTO session_members (session_id, player_id, character_id, role, ng_topics, joined_at)
             VALUES (?, ?, ?, 'host', '', ?)`,
          ).run(roomId, player.id, characterId, now);
          rebuildSessionState(db, roomId);
          sendJson(res, 201, { roomId, state: buildSnapshot(roomId, player.id, 'host') });
          return;
        }

        const roomMatch = /^\/api\/rooms\/([^/]+)(?:\/(join|member|state|handover|export))?$/.exec(path);
        if (roomMatch) {
          const roomId = roomMatch[1]!;
          const sub = roomMatch[2];
          const session = getSession(roomId);
          if (!session) {
            sendJson(res, 404, { error: 'ルームが見つかりません' });
            return;
          }

          if (method === 'POST' && sub === 'join') {
            const body = await readJsonBody(req);
            const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
            if (!verifyPassphrase(passphrase, session.passphrase_hash)) {
              sendJson(res, 403, { error: '合言葉が違います' });
              return;
            }
            const existing = getMember(roomId, player.id);
            const role: MemberRole = existing?.role === 'host'
              ? 'host'
              : body.role === 'spectator'
                ? 'spectator'
                : 'pl';
            const characterId =
              role === 'spectator'
                ? null
                : typeof body.characterId === 'string' && body.characterId
                  ? body.characterId
                  : null;
            if (characterId) {
              const charRow = db.prepare('SELECT owner_id FROM characters WHERE id = ?').get(characterId) as
                | { owner_id: string }
                | undefined;
              if (!charRow || charRow.owner_id !== player.id) {
                sendJson(res, 400, { error: 'キャラクターの指定が不正です' });
                return;
              }
            }
            const ngTopics = typeof body.ngTopics === 'string' ? body.ngTopics.trim() : '';
            if (existing) {
              db.prepare(
                'UPDATE session_members SET role = ?, character_id = ?, ng_topics = ? WHERE session_id = ? AND player_id = ?',
              ).run(role, characterId, ngTopics, roomId, player.id);
            } else {
              db.prepare(
                `INSERT INTO session_members (session_id, player_id, character_id, role, ng_topics, joined_at)
                 VALUES (?, ?, ?, ?, ?, ?)`,
              ).run(roomId, player.id, characterId, role, ngTopics, new Date().toISOString());
            }
            rebuildSessionState(db, roomId);
            broadcastSnapshot(roomId);
            sendJson(res, 200, { roomId, state: buildSnapshot(roomId, player.id, role) });
            return;
          }

          const member = getMember(roomId, player.id);
          if (!member) {
            sendJson(res, 403, { error: 'このルームに参加していません' });
            return;
          }

          if (method === 'PUT' && sub === 'member') {
            const body = await readJsonBody(req);
            const characterId =
              body.characterId === null
                ? null
                : typeof body.characterId === 'string' && body.characterId
                  ? body.characterId
                  : member.character_id;
            if (characterId) {
              const charRow = db.prepare('SELECT owner_id FROM characters WHERE id = ?').get(characterId) as
                | { owner_id: string }
                | undefined;
              if (!charRow || charRow.owner_id !== player.id) {
                sendJson(res, 400, { error: 'キャラクターの指定が不正です' });
                return;
              }
            }
            const ngTopics = typeof body.ngTopics === 'string' ? body.ngTopics.trim() : member.ng_topics;
            db.prepare(
              'UPDATE session_members SET character_id = ?, ng_topics = ? WHERE session_id = ? AND player_id = ?',
            ).run(characterId, ngTopics, roomId, player.id);
            rebuildSessionState(db, roomId);
            broadcastSnapshot(roomId);
            sendJson(res, 200, { state: buildSnapshot(roomId, player.id, member.role) });
            return;
          }

          if (method === 'GET' && sub === 'state') {
            sendJson(res, 200, buildSnapshot(roomId, player.id, member.role));
            return;
          }

          if (method === 'POST' && sub === 'handover') {
            if (member.role !== 'host') {
              sendJson(res, 403, { error: 'ホストのみ引き継ぎコードを発行できます' });
              return;
            }
            const body = await readJsonBody(req);
            const targetPlayerId = typeof body.targetPlayerId === 'string' ? body.targetPlayerId : '';
            if (!getMember(roomId, targetPlayerId)) {
              sendJson(res, 404, { error: '対象プレイヤーが見つかりません' });
              return;
            }
            const code = generateToken().slice(0, 12);
            db.prepare(
              'INSERT INTO handover_codes (code_hash, session_id, player_id, used, created_at) VALUES (?, ?, ?, 0, ?)',
            ).run(hashToken(code), roomId, targetPlayerId, new Date().toISOString());
            sendJson(res, 201, { code });
            return;
          }

          if (method === 'GET' && sub === 'export') {
            const format = url.searchParams.get('format') === 'html' ? 'html' : 'txt';
            const includeSecrets = url.searchParams.get('includeSecrets') === '1';
            const visibleEvents = filterEventsForViewer(getActiveEvents(db, roomId), player.id, member.role);
            const content = exportSessionLog(session.title, visibleEvents, format, includeSecrets);
            sendText(
              res,
              200,
              format === 'html' ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
              content,
            );
            return;
          }
        }

        sendJson(res, 404, { error: 'APIが見つかりません' });
        return;
      }

      if (options.staticDir && method === 'GET') {
        const cleanPath = path === '/' ? '/index.html' : path;
        if (safeServeFile(res, options.staticDir, cleanPath)) return;
        if (safeServeFile(res, options.staticDir, '/index.html')) return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const status = typeof err === 'object' && err !== null && 'status' in err
        ? Number((err as { status: number }).status)
        : 500;
      sendJson(res, status, { error: err instanceof Error ? err.message : 'サーバーエラー' });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const roomId = url.searchParams.get('roomId') ?? '';
    const token = url.searchParams.get('token') ?? '';
    const player = findPlayerByToken(token);
    const member = player ? getMember(roomId, player.id) : undefined;
    if (!player || !member) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const meta: SocketClientMeta = { roomId, playerId: player.id, role: member.role };
      wsClients.set(ws, meta);
      ws.send(JSON.stringify({ type: 'snapshot', snapshot: buildSnapshot(roomId, player.id, member.role) }));
      ws.on('message', (data) => handleWsMessage(ws, meta, data.toString()));
      ws.on('close', () => wsClients.delete(ws));
    });
  });

  return {
    server,
    db,
    async close() {
      for (const ws of wsClients.keys()) ws.close();
      wsClients.clear();
      await new Promise<void>((res, rej) => wss.close((err) => (err ? rej(err) : res())));
      await new Promise<void>((res, rej) => server.close((err) => (err ? rej(err) : res())));
      db.close();
    },
  };
}
