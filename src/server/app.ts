import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { WebSocket, WebSocketServer } from 'ws';
import {
  applyNoiseGate,
  buildCcfoliaPiece,
  calcHarmonyDiceBonus,
  calcMaxHp,
  calcMaxMp,
  calcResonanceDice,
  calcSkillThreshold,
  cryptoRng,
  getSkillCatalog,
  matchEmotion,
  performOpposedCheck,
  performPossessionCheck,
  performResonanceCheck,
  performSkillCheck,
  resolveSkillForCheck,
  rollHowlingTable,
  takeTurn,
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
import { startRound } from './ai/tools.ts';
import { testLlmConnection } from './ai/client.ts';
import { normalizeSegments } from './ai/parser.ts';
import { AiDlEngine } from './ai/engine.ts';
import { deleteMemory, listMemories, summarizeMemory, upsertMemory, type MemoryKind } from './ai/memory.ts';
import {
  DEFAULT_SESSION_AI_CONFIG,
  buildRuntimeConfigFromInput,
  createLlmPreset,
  deleteLlmPreset,
  ensureDefaultPreset,
  listLlmPresets,
  normalizeSessionAiConfig,
  parseSessionAiConfig,
  resolvePresetForPurpose,
  updateLlmPreset,
} from './ai/presets.ts';
import {
  generateId,
  generateToken,
  hashPassphrase,
  hashToken,
  verifyPassphrase,
} from './auth.ts';
import { MAX_AVATAR_BYTES, saveAvatarImage } from './avatars.ts';
import { getSetting, openDatabase, setSetting } from './db.ts';
import {
  appendEvent,
  applyNarrationEdits,
  filterEventsForViewer,
  consumeEcho,
  gainEcho,
  getActiveEvents,
  invalidateEventsByAiTurn,
  readEchoes,
  rebuildSessionState,
  rerollWithEcho,
  rewindSession,
  setSessionState,
  type CheckRolledPayload,
  type MemberRole,
  type NarrationSegment,
} from './events.ts';
import { exportSessionLog } from './export.ts';
import { importScenarioImages, loadScenarioCatalog, scenesOfRow, toScenarioCatalogItem } from './scenario-catalog.ts';
import { SAMPLE_TEXT, SpeechQueue, isWav, listVoices, makeSample, saveVoice, speakWith } from './tts.ts';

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
  ai_config_json: string;
  created_at: string;
}

interface ScenarioRow {
  id: string;
  title: string;
  body: string;
  summary: string;
  handouts_json: string;
  mysteries_json: string;
  npcs_json: string;
  backgrounds_json: string;
  scenes_json: string;
  custom_skills_json: string;
  license_note: string;
  owner_id: string | null;
  created_at: string;
  updated_at: string | null;
}

interface ScenarioMystery {
  id: string;
  name: string;
  emotion: string;
  resonanceTable: string[];
  possessionNote?: string;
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
  voice?: string;
  avatarUrl?: string;
  expressions?: Record<string, string>;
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
  scenarioCatalogDir?: string;
  rulebookPath?: string; // 省くと、DBと同じフォルダーの rulebook.json
  ttsUrl?: string; // 省くと、設定画面で接続先を入れるまで読み上げない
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

async function readJsonBody(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
  const buf = await readBuffer(req, maxBytes);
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

function serializeScenario(row: ScenarioRow) {
  const handouts = JSON.parse(row.handouts_json || '{}') as SessionHandouts;
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    summary: row.summary,
    publicHandout: handouts.public ?? '',
    secretHandouts: handouts.secrets ?? {},
    mysteries: JSON.parse(row.mysteries_json || '[]') as ScenarioMystery[],
    npcs: JSON.parse(row.npcs_json || '[]') as ScenarioNpc[],
    customSkills: JSON.parse(row.custom_skills_json || '[]') as SkillDef[],
    licenseNote: row.license_note,
    ownerId: row.owner_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

export function createAppServer(options: AppServerOptions): AppServerHandle {
  const db = openDatabase(options.dbPath);
  const scenarioCatalogDir = options.scenarioCatalogDir ?? join(dirname(options.dbPath), 'scenarios');
  ensureDefaultPreset(db);
  const wss = new WebSocketServer({ noServer: true });
  const wsClients = new Map<WebSocket, SocketClientMeta>();
  let aiEngine: AiDlEngine;
  const getTtsUrl = (): string => getSetting(db, 'tts_url') ?? options.ttsUrl ?? '';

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

  const characterProblem = (characterId: string, ownerId: string): string | null => {
    const row = db.prepare('SELECT owner_id, status FROM characters WHERE id = ?').get(characterId) as
      | { owner_id: string; status: string }
      | undefined;
    if (!row || row.owner_id !== ownerId) return 'キャラクターの指定が不正です';
    return row.status === 'lost' ? 'ロストした共鳴者は参加できません' : null;
  };

  const buildSnapshot = (sessionId: string, viewerPlayerId: string, viewerRole: MemberRole) => {
    const session = getSession(sessionId);
    if (!session) throw new Error('セッションが見つからない');

    const rebuilt = rebuildSessionState(db, sessionId);
    const viewerCharacterId = getMember(sessionId, viewerPlayerId)?.character_id;
    const sceneTitle = (viewerCharacterId && rebuilt.charScenes[viewerCharacterId]) || rebuilt.sceneTitle;
    const allEvents = applyNarrationEdits(getActiveEvents(db, sessionId));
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
      ? (db.prepare('SELECT * FROM scenarios WHERE id = ?').get(session.scenario_id) as ScenarioRow | undefined)
      : undefined;

    const npcs = scenarioRow ? (JSON.parse(scenarioRow.npcs_json || '[]') as ScenarioNpc[]) : [];
    const mysteries = scenarioRow ? (JSON.parse(scenarioRow.mysteries_json || '[]') as ScenarioMystery[]) : [];
    const customSkills = scenarioRow ? (JSON.parse(scenarioRow.custom_skills_json || '[]') as SkillDef[]) : [];
    const backgrounds = JSON.parse(scenarioRow?.backgrounds_json || '{}') as Record<string, string>;
    const rawHandouts = scenarioRow ? (JSON.parse(scenarioRow.handouts_json || '{}') as SessionHandouts) : {};
    const handouts = {
      public: rawHandouts.public ?? '',
      secret: rawHandouts.secrets?.[viewerPlayerId] ?? null,
      allSecrets: viewerRole === 'host' ? (rawHandouts.secrets ?? {}) : undefined,
    };
    const houseRulesObj = JSON.parse(session.house_rules_json || '{}') as { text?: string };
    const aiConfig = parseSessionAiConfig(session.ai_config_json);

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
        sceneTitle: m.character_id ? rebuilt.charScenes[m.character_id] ?? null : null,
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

    // NPCは最初のセリフが公開されるまで、PLと観戦に名前も画像も送らない
    const spoken = new Set(
      visibleEvents
        .filter((ev) => ev.type === 'dl_narration')
        .flatMap((ev) => ((ev.payload.segments ?? []) as NarrationSegment[]).map((s) => s.speaker)),
    );

    const plMembers = members.filter((m) => m.role === 'pl' || (m.role === 'host' && m.characterId));
    return {
      session: {
        id: session.id,
        title: session.title,
        sceneTitle,
        backgroundUrl: backgrounds[sceneTitle.normalize('NFC')] ?? null,
        state: session.state,
        quickstart: Boolean(session.quickstart),
        hostPlayerId: session.host_player_id,
      },
      dlAvatarUrl: getSetting(db, 'dl_avatar_url') || null,
      viewer: { playerId: viewerPlayerId, role: viewerRole },
      aiConfig,
      aiStatus: aiEngine.getStatus(sessionId),
      pendingApproval: viewerRole === 'host' ? rebuilt.pendingApproval : null,
      memory: viewerRole === 'host' ? listMemories(db, sessionId) : undefined,
      houseRules: typeof houseRulesObj.text === 'string' ? houseRulesObj.text : '',
      scenario:
        viewerRole === 'host' && scenarioRow
          ? {
              id: scenarioRow.id,
              title: scenarioRow.title,
              summary: scenarioRow.summary,
              body: scenarioRow.body,
              licenseNote: scenarioRow.license_note,
              sceneNames: scenesOfRow(scenarioRow).map((s) => s.name),
            }
          : undefined,
      // 設定メモと共鳴表は真相を含むので、PLと観戦には送らない
      mysteries: viewerRole === 'host' ? mysteries : undefined,
      npcs: viewerRole === 'host' ? npcs : npcs.filter((n) => spoken.has(`npc:${n.name}`)).map(({ note: _note, voice: _voice, ...npc }) => npc),
      customSkills,
      handouts,
      round: rebuilt.round,
      revealedHandouts: rebuilt.revealedHandouts,
      members,
      events: visibleEvents,
      pendingChecks: visiblePending,
      pendingEchoes: rebuilt.pendingEchoes,
      declarationCount: plMembers.filter((m) => m.declared).length,
      declarationTargetCount: plMembers.length,
      canProceed:
        parseSessionAiConfig(session.ai_config_json).aiDlEnabled &&
        session.state === 'playing' &&
        rebuilt.pendingChecks.length === 0 &&
        rebuilt.pendingEchoes.length === 0 &&
        !rebuilt.pendingApproval &&
        hasTurnInput(rebuilt),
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

  const speech = new SpeechQueue(
    db,
    getTtsUrl,
    (sessionId, clip) => {
      const message = JSON.stringify({ type: 'speech', clip });
      for (const [ws, meta] of wsClients.entries()) {
        // 途中で抜けた人には送らない
        if (meta.roomId === sessionId && ws.readyState === WebSocket.OPEN && getMember(sessionId, meta.playerId)) ws.send(message);
      }
    },
    (sessionId, message) => {
      appendEvent(db, sessionId, 'host_notice', { message }, getSession(sessionId)!.host_player_id);
      broadcastSnapshot(sessionId);
    },
  );
  aiEngine = new AiDlEngine(db, (sid) => broadcastSnapshot(sid), (event) => speech.enqueue(event), options.rulebookPath ?? join(dirname(options.dbPath), 'rulebook.json'));

  // 秘密メッセージとルール質問はすぐにAI-DLへ渡す。行動宣言は、全員そろうか「進める」が押されると渡す
  const maybeStartAiOnChat = (
    sessionId: string,
    kind: 'action' | 'secret_to_dl' | 'rule_question',
    sender: { playerId: string; playerName: string; characterName: string | null; text: string },
  ): void => {
    const session = getSession(sessionId);
    if (!session || session.state === 'ended') return;
    if (session.state !== 'playing' && kind !== 'rule_question') return;
    const aiConfig = parseSessionAiConfig(session.ai_config_json);
    if (!aiConfig.aiDlEnabled) return;
    const rebuilt = rebuildSessionState(db, sessionId);
    if (kind === 'rule_question') {
      void aiEngine.runTurn(sessionId, {
        skipGate: true,
        ruleQuestion: {
          playerName: sender.playerName,
          characterName: sender.characterName,
          text: sender.text,
        },
      });
      return;
    }
    if (rebuilt.pendingApproval) return;
    if (kind === 'secret_to_dl') {
      void aiEngine.runTurn(sessionId, {
        skipGate: true,
        secretReplyTo: {
          playerId: sender.playerId,
          playerName: sender.playerName,
          characterName: sender.characterName,
        },
      });
      return;
    }
    if (rebuilt.pendingChecks.length > 0 || rebuilt.pendingEchoes.length > 0) return;
    // ラウンド進行中は、全員の手番が終わるのを待つ
    const waiting = rebuilt.round
      ? rebuilt.round.currentId !== null
      : (
          db
            .prepare(
              `SELECT player_id FROM session_members
               WHERE session_id = ? AND (role = 'pl' OR (role = 'host' AND character_id IS NOT NULL))`,
            )
            .all(sessionId) as unknown as Array<{ player_id: string }>
        ).some((m) => !rebuilt.declarations.includes(m.player_id));
    if (!waiting) runPlayerTurn(sessionId, rebuilt);
  };

  // 「進める」で描写に渡すものがあるか
  const hasTurnInput = (rebuilt: ReturnType<typeof rebuildSessionState>): boolean =>
    rebuilt.declarations.length > 0 || rebuilt.checkRolled || rebuilt.round?.currentId === null;

  const runPlayerTurn = (sessionId: string, rebuilt: ReturnType<typeof rebuildSessionState>): void => {
    void aiEngine.runTurn(sessionId, { skipGate: rebuilt.declarations.length === 0, afterChecks: rebuilt.checkRolled });
  };

  const maybeStartAiAfterChecks = (sessionId: string): void => {
    const session = getSession(sessionId);
    if (!session || session.state !== 'playing') return;
    const aiConfig = parseSessionAiConfig(session.ai_config_json);
    if (!aiConfig.aiDlEnabled) return;
    const rebuilt = rebuildSessionState(db, sessionId);
    // ホストだけが依頼した判定は、続けて別の人にも依頼できるよう「進める」を待つ
    if (rebuilt.aiCheckRequested && rebuilt.pendingChecks.length === 0 && rebuilt.pendingEchoes.length === 0 && !rebuilt.pendingApproval) {
      void aiEngine.runTurn(sessionId, { skipGate: true, afterChecks: true });
    }
  };

  const getCustomSkillsForSession = (session: SessionRow): SkillDef[] => {
    if (!session.scenario_id) return [];
    const row = db
      .prepare('SELECT custom_skills_json FROM scenarios WHERE id = ?')
      .get(session.scenario_id) as { custom_skills_json: string } | undefined;
    return row ? (JSON.parse(row.custom_skills_json) as SkillDef[]) : [];
  };

  // 前の判定が残ったまま次の行動を受け付けると、その行動の判定の要否が確認されない
  const requireActionsDone = (rebuilt: ReturnType<typeof rebuildSessionState>): void => {
    if (rebuilt.pendingChecks.length > 0 || rebuilt.pendingEchoes.length > 0 || rebuilt.pendingApproval) {
      throw new Error('前の行動の処理が終わるまで待ってください');
    }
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
        if (aiEngine.getStatus(meta.roomId).busy) throw new Error('AI-DLが生成中です。終わるまで送れません');
        if (isSpectator) throw new Error('観戦者は発言できません');
        const kind = msg.kind;
        const text = typeof msg.text === 'string' ? msg.text.trim() : '';
        if (!text) throw new Error('メッセージが空です');
        if (kind !== 'action' && kind !== 'secret_to_dl' && kind !== 'rule_question') {
          throw new Error('発言の種類が不正です');
        }
        if ((session.state === 'prep' || session.state === 'rules') && kind !== 'rule_question') {
          throw new Error('セッション開始前に送れるのはルール質問だけです');
        }
        if (kind === 'action') {
          const rebuilt = rebuildSessionState(db, meta.roomId);
          if (rebuilt.round || parseSessionAiConfig(session.ai_config_json).aiDlEnabled) requireActionsDone(rebuilt);
          if (rebuilt.round) {
            if (!ownChar || rebuilt.round.currentId !== ownChar.id) {
              const current = rebuilt.round.state.participants.find((p) => p.id === rebuilt.round?.currentId);
              throw new Error(
                current
                  ? `いまは${current.name}の手番です`
                  : '全員の手番が終わりました。DLの描写を待ってください',
              );
            }
          }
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
        maybeStartAiOnChat(meta.roomId, kind, {
          playerId: meta.playerId,
          playerName,
          characterName: ownChar?.name ?? null,
          text,
        });
        return;
      }

      if (actionType === 'dl_narration') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const segments = normalizeSegments(Array.isArray(msg.segments) ? msg.segments : []);
        if (segments.length === 0) throw new Error('描写が空です');
        const sceneTitle = typeof msg.sceneTitle === 'string' && msg.sceneTitle.trim() ? msg.sceneTitle.trim() : undefined;
        speech.enqueue(
          appendEvent(db, meta.roomId, 'dl_narration', {
            segments,
            ...(sceneTitle ? { sceneTitle } : {}),
          }),
        );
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
        const kind =
          msg.kind === 'resonance' || msg.kind === 'possession' || msg.kind === 'opposed'
            ? msg.kind
            : 'skill';
        const reason = typeof msg.reason === 'string' ? msg.reason.trim() : '';
        const diceBonus = Number.isInteger(msg.diceBonus) ? Number(msg.diceBonus) : 0;
        const requiredSuccesses = Number.isInteger(msg.requiredSuccesses)
          ? Math.max(1, Number(msg.requiredSuccesses))
          : 1;

        if (kind === 'opposed') {
          const opposedGroupId = generateId();
          const targetPlayerId = typeof msg.targetPlayerId === 'string' ? msg.targetPlayerId : '';
          const opponentPlayerId = typeof msg.opponentPlayerId === 'string' ? msg.opponentPlayerId : '';
          const opponentNpc = typeof msg.opponentNpc === 'string' ? msg.opponentNpc.trim() : '';
          const defender: 'a' | 'b' | 'none' =
            msg.defender === 'a' || msg.defender === 'b' || msg.defender === 'none' ? msg.defender : 'b';
          const customSkills = getCustomSkillsForSession(session);
          const catalog = getSkillCatalog(customSkills);

          const postSide = (playerId: string, skillId: string, specialty: string | undefined, side: 'a' | 'b', oppName: string) => {
            const target = getMember(meta.roomId, playerId);
            if (!target || !target.character_id) {
              throw new Error('対象プレイヤーにキャラクターが割り当てられていません');
            }
            const charRow = db.prepare('SELECT * FROM characters WHERE id = ?').get(target.character_id) as
              | CharacterRow
              | undefined;
            if (!charRow) throw new Error('キャラクターが見つかりません');
            const abilities = JSON.parse(charRow.abilities_json) as Abilities;
            const skills = JSON.parse(charRow.skills_json) as CharacterSkill[];
            const resolved = resolveSkillForCheck(skills, skillId, {
              catalog,
              specialty,
              quickStart: Boolean(session.quickstart),
            });
            const threshold = calcSkillThreshold(resolved.skillDef, abilities, resolved.level, resolved.chosenAbility);
            appendEvent(db, meta.roomId, 'check_requested', {
              checkId: generateId(),
              kind: 'opposed',
              opposedGroupId,
              side,
              defender,
              opponentNpc: opponentPlayerId ? undefined : oppName,
              targetPlayerId: playerId,
              targetPlayerName: target.display_name ?? '',
              characterId: charRow.id,
              characterName: charRow.name,
              skillId: resolved.skillDef.id,
              skillName: resolved.specialty ? `${resolved.skillDef.name}：${resolved.specialty}` : resolved.skillDef.name,
              specialty: resolved.specialty,
              diceBonus,
              requiredSuccesses: 1,
              usedBaseSkill: resolved.usedBaseSkill,
              numDice: resolved.level + diceBonus,
              threshold,
              reason: reason || `対抗判定（相手: ${oppName}）`,
              byHost: true,
            });
          };

          const skillIdA = typeof msg.skillId === 'string' ? msg.skillId : 'undo';
          const specA = typeof msg.specialty === 'string' && msg.specialty.trim() ? msg.specialty.trim() : undefined;
          if (opponentPlayerId) {
            const oppMem = getMember(meta.roomId, opponentPlayerId);
            const oppChar = oppMem?.character_id
              ? (db.prepare('SELECT name FROM characters WHERE id = ?').get(oppMem.character_id) as { name: string } | undefined)
              : undefined;
            const mainMem = getMember(meta.roomId, targetPlayerId);
            const mainChar = mainMem?.character_id
              ? (db.prepare('SELECT name FROM characters WHERE id = ?').get(mainMem.character_id) as { name: string } | undefined)
              : undefined;
            postSide(targetPlayerId, skillIdA, specA, 'a', oppChar?.name ?? oppMem?.display_name ?? '相手');
            postSide(
              opponentPlayerId,
              typeof msg.opponentSkillId === 'string' ? msg.opponentSkillId : 'undo',
              typeof msg.opponentSpecialty === 'string' && msg.opponentSpecialty.trim() ? msg.opponentSpecialty.trim() : undefined,
              'b',
              mainChar?.name ?? mainMem?.display_name ?? '相手',
            );
          } else {
            postSide(targetPlayerId, skillIdA, specA, 'a', opponentNpc || 'NPC');
          }
          broadcastSnapshot(meta.roomId);
          return;
        }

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
            byHost: true,
          });
        } else {
          const strength = Number.isInteger(msg.strength) ? Number(msg.strength) : 5;
          const increase = kind === 'possession' ? 1 : (Number.isInteger(msg.increase) ? Number(msg.increase) : 1);
          const emotion = typeof msg.emotion === 'string' ? msg.emotion.trim() : '';
          if (!emotion) throw new Error('共鳴感情が必要です');
          const curRes = charState?.resonanceLevel ?? charRow.resonance_initial;
          const match = matchEmotion(emotions, emotion, Boolean(session.quickstart));
          const numDice = calcResonanceDice(curRes, match, diceBonus);
          appendEvent(db, meta.roomId, 'check_requested', {
            checkId,
            kind,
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
            byHost: true,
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
        // 残響は生涯1回の資源なので、ホストが代わりに振るときは使わせない
        const spendsHarmony = Boolean(msg.useHarmony) && !pending.harmonyApplied;
        if (spendsHarmony && pending.targetPlayerId !== meta.playerId) {
          throw new Error('ハーモニーは本人だけが使えます');
        }
        if (spendsHarmony && !readEchoes(db, charRow.id).some((e) => !e.used)) {
          throw new Error('未使用の［∞残響］がありません');
        }
        const usedHarmony = spendsHarmony || Boolean(pending.harmonyApplied);
        const harmonyBonus = usedHarmony ? calcHarmonyDiceBonus(curRes) : 0;
        const isProxy = pending.targetPlayerId !== meta.playerId;

        const commitRoll = (rolled: CheckRolledPayload): void => {
          if (spendsHarmony) {
            consumeEcho(db, meta.roomId, 'harmony', charRow, msg.echoId, { checkId: pending.checkId });
          }
          const echoAvailable = readEchoes(db, charRow.id).some((e) => !e.used);
          appendEvent(db, meta.roomId, 'check_rolled', { ...rolled, ...(echoAvailable ? { echoAvailable } : {}) });
        };

        let payload: CheckRolledPayload;
        if (pending.kind === 'skill' || pending.kind === 'opposed') {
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

          let opposedOutcome: string | undefined;
          let npcResult: CheckRolledPayload['npcResult'];
          if (pending.kind === 'opposed') {
            if (pending.opponentNpc) {
              const npcCheck = pending.npcResult ?? performSkillCheck({
                characterSkills: [],
                abilities: { 身体: 3, 器用: 3, 精神: 3, 五感: 3, 知力: 3, 魅力: 3, 社会: 3, 運勢: 3 },
                skillId: 'undo',
                diceBonus: 1,
                rng: cryptoRng,
              }).result;
              npcResult = npcCheck;
              const isAttacker = pending.defender !== pending.side;
              const oppRes = isAttacker
                ? performOpposedCheck(result, npcCheck, pending.defender !== 'none')
                : performOpposedCheck(npcCheck, result, pending.defender !== 'none');
              const win =
                oppRes.winner === 'draw'
                  ? '引き分け'
                  : (oppRes.winner === 'attacker') === isAttacker
                    ? `${pending.characterName}の勝利`
                    : `${pending.opponentNpc}の勝利`;
              opposedOutcome = `${pending.opponentNpc}（成功数${npcCheck.successes}）との対抗 → ${win}`;
            } else if (pending.opposedGroupId) {
              const peer = getActiveEvents(db, meta.roomId).find(
                (ev) =>
                  ev.type === 'check_rolled' &&
                  ev.payload.kind === 'opposed' &&
                  ev.payload.opposedGroupId === pending.opposedGroupId,
              );
              if (peer) {
                const peerResult = peer.payload.result as CheckRolledPayload['result'];
                const peerName = String(peer.payload.characterName ?? '相手');
                const isAttacker = pending.defender !== pending.side;
                const oppRes = isAttacker
                  ? performOpposedCheck(result, peerResult, pending.defender !== 'none')
                  : performOpposedCheck(peerResult, result, pending.defender !== 'none');
                const win =
                  oppRes.winner === 'draw'
                    ? '引き分け'
                    : (oppRes.winner === 'attacker') === isAttacker
                      ? `${pending.characterName}の勝利`
                      : `${peerName}の勝利`;
                opposedOutcome = `${peerName}（成功数${peerResult.successes}）との対抗 → ${win}`;
              } else {
                opposedOutcome = '相手の判定待ち';
              }
            }
          }

          payload = {
            checkId: pending.checkId,
            kind: pending.kind,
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
            ...(pending.reason?.includes('憑依抵抗') ? { isPossessionResistance: true } : {}),
            ...(pending.opposedGroupId ? { opposedGroupId: pending.opposedGroupId } : {}),
            ...(opposedOutcome ? { opposedOutcome } : {}),
            ...(npcResult ? { npcResult } : {}),
          };
        } else if (pending.kind === 'possession') {
          const voluntarySurrender = Boolean(msg.voluntarySurrender);
          const posResult = performPossessionCheck({
            pcEmotions: emotions,
            targetEmotion: pending.emotion ?? '',
            currentLevel: curRes,
            strength: pending.strength ?? 5,
            mental: abilities['精神'],
            diceBonus: pending.diceBonus,
            harmonyBonus,
            quickStart: Boolean(session.quickstart),
            rng: cryptoRng,
          });
          payload = {
            checkId: pending.checkId,
            kind: 'possession',
            characterId: pending.characterId,
            characterName: pending.characterName,
            rolledByPlayerId: meta.playerId,
            rolledByName: playerName,
            isProxy,
            usedHarmony,
            emotion: pending.emotion,
            match: posResult.match,
            result: posResult.check,
            previousResonanceLevel: posResult.previousLevel,
            newResonanceLevel: posResult.newLevel,
            howling: false,
            deviated: posResult.deviated,
            needsResistanceCheck: posResult.needsResistanceCheck && !voluntarySurrender,
            voluntarySurrender: voluntarySurrender && posResult.canVoluntarilySurrender,
          };
          commitRoll(payload);
          if (posResult.needsResistanceCheck && !voluntarySurrender) {
            const egoRes = resolveSkillForCheck(skills, 'jiga', {
              catalog: getSkillCatalog(getCustomSkillsForSession(session)),
              quickStart: Boolean(session.quickstart),
            });
            const egoTh = calcSkillThreshold(egoRes.skillDef, abilities, egoRes.level, egoRes.chosenAbility);
            appendEvent(db, meta.roomId, 'check_requested', {
              checkId: generateId(),
              kind: 'skill',
              targetPlayerId: pending.targetPlayerId,
              targetPlayerName: pending.targetPlayerName,
              characterId: pending.characterId,
              characterName: pending.characterName,
              skillId: 'jiga',
              skillName: '＊自我',
              diceBonus: 0,
              requiredSuccesses: 1,
              usedBaseSkill: true,
              numDice: egoRes.level,
              threshold: egoTh,
              relatedCheckId: pending.checkId,
              reason: '憑依抵抗（失敗で【憑依】）',
            });
          }
          broadcastSnapshot(meta.roomId);
          maybeStartAiAfterChecks(meta.roomId);
          return;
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
          let howlingRoll: number | undefined;
          let howlingText: string | undefined;
          if (resResult.howling) {
            howlingRoll = rollHowlingTable(cryptoRng);
            if (session.scenario_id) {
              const scRow = db
                .prepare('SELECT mysteries_json FROM scenarios WHERE id = ?')
                .get(session.scenario_id) as { mysteries_json: string } | undefined;
              const mysteries = scRow ? (JSON.parse(scRow.mysteries_json || '[]') as ScenarioMystery[]) : [];
              const targetMystery =
                mysteries.find((m) => m.emotion && pending.emotion?.includes(m.emotion)) ?? mysteries[0];
              if (targetMystery?.resonanceTable?.[howlingRoll - 1]) {
                howlingText = targetMystery.resonanceTable[howlingRoll - 1];
              }
            }
          }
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
            howlingRoll,
            howlingText,
            deviated: resResult.deviated,
          };
        }

        commitRoll(payload);
        broadcastSnapshot(meta.roomId);
        maybeStartAiAfterChecks(meta.roomId);
        return;
      }

      if (actionType === 'use_echo' || actionType === 'decline_echo') {
        if (aiEngine.getStatus(meta.roomId).busy) throw new Error('AI-DLが生成中です。終わるまで待ってください');
        const target = rebuildSessionState(db, meta.roomId).pendingEchoes.find((e) => e.checkId === msg.checkId);
        if (!target) throw new Error('エコーを使えるのは判定の直後だけです');
        if (actionType === 'use_echo') {
          if (target.playerId !== meta.playerId) throw new Error('エコーは本人だけが使えます');
          rerollWithEcho(db, meta.roomId, target, msg.echoId);
          broadcastSnapshot(meta.roomId);
          return;
        }
        if (target.playerId !== meta.playerId && !isHost) throw new Error('権限がありません');
        appendEvent(db, meta.roomId, 'echo_declined', { checkId: target.checkId });
        broadcastSnapshot(meta.roomId);
        maybeStartAiAfterChecks(meta.roomId);
        return;
      }

      if (actionType === 'use_noise_gate') {
        if (isSpectator || !ownChar) throw new Error('共鳴者が割り当てられていません');
        if (session.state !== 'playing') throw new Error('ノイズゲートはセッション中だけ使えます');
        const cur = rebuildSessionState(db, meta.roomId).charStates[ownChar.id];
        if (!cur) throw new Error('キャラクターが見つかりません');
        const gate = applyNoiseGate(cur.resonanceLevel, cryptoRng);
        consumeEcho(db, meta.roomId, 'noise_gate', ownChar, msg.echoId, {
          roll: gate.roll,
          previousResonanceLevel: gate.previousLevel,
          newResonanceLevel: gate.newLevel,
        });
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'gain_echo') {
        if (isSpectator || !ownChar) throw new Error('共鳴者が割り当てられていません');
        if (session.state !== 'ended') throw new Error('［∞残響］はセッション終了後に得られます');
        const scenarioName = typeof msg.scenarioName === 'string' ? msg.scenarioName.trim() : '';
        const emotion = typeof msg.emotion === 'string' ? msg.emotion.trim() : '';
        if (!scenarioName || !emotion) throw new Error('シナリオ名と感情を入力してください');
        const conditions = rebuildSessionState(db, meta.roomId).charStates[ownChar.id]?.conditions ?? [];
        if (conditions.includes('死亡') || conditions.includes('逸脱')) {
          throw new Error('生還した共鳴者だけが［∞残響］を得られます');
        }
        const gained = getActiveEvents(db, meta.roomId).some(
          (e) => e.type === 'echo_gained' && e.payload.characterId === ownChar.id,
        );
        if (gained) throw new Error('このセッションの［∞残響］は記入済みです');
        gainEcho(db, meta.roomId, ownChar, scenarioName, emotion);
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'possession_surrender') {
        if (isSpectator) throw new Error('観戦者は操作できません');
        const characterId = typeof msg.characterId === 'string' ? msg.characterId : ownChar?.id ?? '';
        const cancelCheckId = typeof msg.cancelCheckId === 'string' ? msg.cancelCheckId : undefined;
        if (!characterId) throw new Error('キャラクターが指定されていません');
        const charRow = db.prepare('SELECT id, name, owner_id FROM characters WHERE id = ?').get(characterId) as
          | { id: string; name: string; owner_id: string }
          | undefined;
        if (!charRow) throw new Error('キャラクターが見つかりません');
        if (charRow.owner_id !== meta.playerId && !isHost) throw new Error('権限がありません');
        appendEvent(db, meta.roomId, 'possession_surrender', {
          characterId: charRow.id,
          characterName: charRow.name,
          cancelCheckId,
        });
        broadcastSnapshot(meta.roomId);
        maybeStartAiAfterChecks(meta.roomId);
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

      if (actionType === 'set_scene') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const characterId = typeof msg.characterId === 'string' ? msg.characterId : '';
        const sceneTitle = typeof msg.sceneTitle === 'string' ? msg.sceneTitle.trim() : '';
        const charRow = db
          .prepare(
            `SELECT c.id, c.name FROM session_members sm JOIN characters c ON c.id = sm.character_id
             WHERE sm.session_id = ? AND c.id = ?`,
          )
          .get(meta.roomId, characterId) as { id: string; name: string } | undefined;
        if (!charRow || !sceneTitle) throw new Error('キャラクターまたは場面名が不正です');
        appendEvent(db, meta.roomId, 'scene_changed', {
          sceneTitle,
          characterIds: [charRow.id],
          characterNames: [charRow.name],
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

      // 行動宣言とホストが依頼した判定の結果を、まとめてAI-DLへ渡す
      if (actionType === 'proceed') {
        if (isSpectator) throw new Error('観戦者は操作できません');
        if (session.state !== 'playing') throw new Error('セッションの進行中だけ操作できます');
        if (!parseSessionAiConfig(session.ai_config_json).aiDlEnabled) throw new Error('AI-DLが無効です');
        if (aiEngine.getStatus(meta.roomId).busy) throw new Error('AI-DLが生成中です。終わるまで待ってください');
        const rebuilt = rebuildSessionState(db, meta.roomId);
        requireActionsDone(rebuilt);
        if (!hasTurnInput(rebuilt)) throw new Error('行動宣言がまだありません');
        runPlayerTurn(meta.roomId, rebuilt);
        return;
      }

      if (actionType === 'advance_declarations') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        appendEvent(db, meta.roomId, 'declarations_cleared', { actorPlayerId: meta.playerId });
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'start_round' || actionType === 'end_round') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        if (session.state !== 'playing') throw new Error('セッションの進行中だけ操作できます');
        if (aiEngine.getStatus(meta.roomId).busy) throw new Error('AI-DLが生成中です。終わるまで待ってください');
        if (actionType === 'start_round') {
          const rows = db
            .prepare(
              `SELECT c.id, c.name, c.abilities_json, c.skills_json
               FROM session_members sm JOIN characters c ON c.id = sm.character_id
               WHERE sm.session_id = ?`,
            )
            .all(meta.roomId) as unknown as Array<Pick<CharacterRow, 'id' | 'name' | 'abilities_json' | 'skills_json'>>;
          const started = startRound(
            db,
            meta.roomId,
            rows.map((r) => ({
              id: r.id,
              name: r.name,
              abilities: JSON.parse(r.abilities_json) as Abilities,
              skills: JSON.parse(r.skills_json) as CharacterSkill[],
            })),
            getCustomSkillsForSession(session),
            { ability: msg.ability, plusSkill: msg.plusSkill, endCondition: msg.endCondition },
          );
          if (!started.ok) throw new Error(started.error);
        } else {
          if (!rebuildSessionState(db, meta.roomId).round) throw new Error('ラウンド進行中ではありません');
          appendEvent(db, meta.roomId, 'round_ended', {});
        }
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'round_turn') {
        const action = msg.action;
        if (action !== 'pass' && action !== 'wait' && action !== 'focus') throw new Error('手番の操作が不正です');
        if (isSpectator) throw new Error('観戦者は操作できません');
        if (session.state !== 'playing') throw new Error('セッションの進行中だけ操作できます');
        if (aiEngine.getStatus(meta.roomId).busy) throw new Error('AI-DLが生成中です。終わるまで待ってください');
        const rebuilt = rebuildSessionState(db, meta.roomId);
        if (!rebuilt.round) throw new Error('ラウンド進行中ではありません');
        requireActionsDone(rebuilt);
        // 離席や戦闘不能で手番が止まらないよう、ホストは現在の手番を代わりに進められる
        const characterId = isHost && action !== 'focus' ? rebuilt.round.currentId : ownChar?.id;
        const next = characterId ? takeTurn(rebuilt.round.state, action, characterId) : null;
        if (!next) throw new Error('いまはその操作ができません');
        appendEvent(db, meta.roomId, 'round_turn', {
          action,
          characterId,
          characterName: next.participants.find((p) => p.id === characterId)?.name ?? '',
        });
        broadcastSnapshot(meta.roomId);
        const after = rebuildSessionState(db, meta.roomId);
        if (after.round?.currentId === null && parseSessionAiConfig(session.ai_config_json).aiDlEnabled) runPlayerTurn(meta.roomId, after);
        return;
      }

      if (actionType === 'stop_signal') {
        if (isSpectator) throw new Error('観戦者は操作できません');
        // 押した人の名前はイベントに含めない（spec.md 4.10節）
        appendEvent(db, meta.roomId, 'stop_signal', {
          message: 'ストップが押されました。表現や展開を和らげて進めてください。',
        });
        broadcastSnapshot(meta.roomId);
        const aiConfig = parseSessionAiConfig(session.ai_config_json);
        if (aiConfig.aiDlEnabled && session.state === 'playing') {
          void aiEngine.runTurn(meta.roomId, { skipGate: true, softenStop: true });
        }
        return;
      }

      if (actionType === 'trigger_ai_turn') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const skipGate = Boolean(msg.skipGate);
        const extraDirective = typeof msg.directive === 'string' && msg.directive.trim() ? msg.directive.trim() : undefined;
        void aiEngine.runTurn(meta.roomId, { skipGate, extraDirective });
        return;
      }

      if (actionType === 'regenerate_narration') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const directive = typeof msg.directive === 'string' && msg.directive.trim() ? msg.directive.trim() : undefined;
        void aiEngine.regenerateLastNarration(meta.roomId, directive);
        return;
      }

      if (actionType === 'edit_narration') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const targetEventId = typeof msg.targetEventId === 'string' ? msg.targetEventId : '';
        const segments = normalizeSegments(Array.isArray(msg.segments) ? msg.segments : []);
        if (!targetEventId || segments.length === 0) throw new Error('編集対象または本文が不正です');
        appendEvent(db, meta.roomId, 'dl_narration_edited', { targetEventId, segments });
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'dl_instruction') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const text = typeof msg.text === 'string' ? msg.text.trim() : '';
        if (!text) throw new Error('指示が空です');
        appendEvent(db, meta.roomId, 'dl_instruction', { text }, meta.playerId);
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'approve_pending_narration') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const rebuilt = rebuildSessionState(db, meta.roomId);
        const pending = rebuilt.pendingApproval;
        if (!pending) throw new Error('確認待ちの描写がありません');
        const segments = normalizeSegments(Array.isArray(msg.segments) ? msg.segments : pending.segments);
        if (segments.length === 0) throw new Error('公開する描写が空です');
        appendEvent(db, meta.roomId, 'dl_narration_pending_resolved', {
          targetEventId: pending.eventId,
          resolution: 'approved',
        });
        speech.enqueue(
          appendEvent(db, meta.roomId, 'dl_narration', {
            aiTurnId: pending.aiTurnId,
            segments,
          }),
        );
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'reject_pending_narration') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const rebuilt = rebuildSessionState(db, meta.roomId);
        const pending = rebuilt.pendingApproval;
        if (!pending) throw new Error('確認待ちの描写がありません');
        const regenerate = Boolean(msg.regenerate);
        const directive = typeof msg.directive === 'string' && msg.directive.trim()
          ? msg.directive.trim()
          : '秘匿情報に含まれる語句やほのめかしを一切含めずに書き直してください。';
        appendEvent(db, meta.roomId, 'dl_narration_pending_resolved', {
          targetEventId: pending.eventId,
          resolution: regenerate ? 'regenerated' : 'rejected',
        });
        if (pending.aiTurnId) {
          invalidateEventsByAiTurn(db, meta.roomId, pending.aiTurnId);
        }
        broadcastSnapshot(meta.roomId);
        if (regenerate) {
          void aiEngine.runTurn(meta.roomId, { skipGate: true, extraDirective: directive });
        }
        return;
      }

      if (actionType === 'update_ai_config') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const current = parseSessionAiConfig(session.ai_config_json);
        const next = normalizeSessionAiConfig(msg.aiConfig, current);
        db.prepare('UPDATE sessions SET ai_config_json = ? WHERE id = ?').run(JSON.stringify(next), meta.roomId);
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'update_session_state') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        const nextState = msg.state;
        if (nextState !== 'prep' && nextState !== 'rules' && nextState !== 'playing' && nextState !== 'ended') {
          throw new Error('セッション状態が不正です');
        }
        setSessionState(db, meta.roomId, nextState);
        broadcastSnapshot(meta.roomId);
        return;
      }

      if (actionType === 'start_session') {
        if (!isHost) throw new Error('ホストのみ操作できます');
        if (session.state !== 'prep' && session.state !== 'rules') throw new Error('セッションはすでに始まっています');
        if (aiEngine.getStatus(meta.roomId).busy) throw new Error('AI-DLが生成中です。終わってから開始してください');
        setSessionState(db, meta.roomId, 'playing');
        broadcastSnapshot(meta.roomId);
        if (parseSessionAiConfig(session.ai_config_json).aiDlEnabled) {
          void aiEngine.runTurn(meta.roomId, { skipGate: true });
        }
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

        // LLM プリセット・接続テスト
        if (method === 'GET' && path === '/api/llm/presets') {
          sendJson(res, 200, { presets: listLlmPresets(db) });
          return;
        }
        if (method === 'POST' && path === '/api/llm/presets') {
          const body = await readJsonBody(req);
          const preset = createLlmPreset(db, body);
          sendJson(res, 201, { preset });
          return;
        }
        const presetMatch = /^\/api\/llm\/presets\/([^/]+)$/.exec(path);
        if (presetMatch) {
          const presetId = presetMatch[1]!;
          if (method === 'PUT') {
            const body = await readJsonBody(req);
            const preset = updateLlmPreset(db, presetId, body);
            sendJson(res, 200, { preset });
            return;
          }
          if (method === 'DELETE') {
            deleteLlmPreset(db, presetId);
            sendJson(res, 200, { deleted: true });
            return;
          }
        }
        if (method === 'POST' && path === '/api/llm/test') {
          const body = await readJsonBody(req);
          const runtime = buildRuntimeConfigFromInput(db, body);
          const result = await testLlmConnection(runtime);
          sendJson(res, 200, result);
          return;
        }

        if (path === '/api/settings' && (method === 'GET' || method === 'PUT')) {
          if (method === 'PUT') {
            const body = await readJsonBody(req);
            const nextTtsUrl = typeof body.ttsUrl === 'string' ? body.ttsUrl.trim().replace(/\/+$/, '') : undefined;
            const nextAvatarUrl = typeof body.dlAvatarUrl === 'string' ? body.dlAvatarUrl : undefined;
            if (nextTtsUrl && !(/^https?:\/\//.test(nextTtsUrl) && URL.canParse(nextTtsUrl))) {
              sendJson(res, 400, { error: '読み上げの接続先は http:// か https:// で始まるURLにしてください' });
              return;
            }
            if (nextAvatarUrl && !nextAvatarUrl.startsWith('/uploads/')) {
              sendJson(res, 400, { error: '画像の指定が不正です' });
              return;
            }
            if (nextTtsUrl !== undefined) setSetting(db, 'tts_url', nextTtsUrl);
            if (nextAvatarUrl !== undefined) setSetting(db, 'dl_avatar_url', nextAvatarUrl);
          }
          const ttsUrl = getTtsUrl();
          const ttsOk =
            ttsUrl !== '' &&
            (await fetch(`${ttsUrl}/models`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false));
          sendJson(res, 200, { ttsUrl, ttsOk, dlAvatarUrl: getSetting(db, 'dl_avatar_url') ?? '' });
          return;
        }

        // 変換済みカタログのメタデータだけを返す（本文と秘匿ハンドアウトは含めない）
        if (method === 'GET' && path === '/api/scenarios') {
          const entries = loadScenarioCatalog(scenarioCatalogDir);
          sendJson(res, 200, { scenarios: entries.map(toScenarioCatalogItem) });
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
          const echoes: EchoEntry[] = (Array.isArray(source.echoes) ? (source.echoes as Array<Partial<EchoEntry> | null>) : [])
            .filter((e) => e !== null && typeof e === 'object')
            .map((e) => ({
              id: generateId(),
              scenarioName: String(e.scenarioName ?? ''),
              emotion: String(e.emotion ?? ''),
              used: Boolean(e.used),
            }));
          db.prepare(
            `INSERT INTO characters (id, owner_id, name, profile_json, abilities_json, skills_json, emotions_json, avatar_url, resonance_initial, status, echoes_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
            source.status === 'lost' ? 'lost' : 'active',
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
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
              row.status,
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
            const validation = validateCharacterCreation({ abilities, skills, emotions }, { quickStart: Boolean(body.quickStart) });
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
          if (!title) {
            sendJson(res, 400, { error: 'ルーム名を入力してください' });
            return;
          }
          const characterId = typeof body.characterId === 'string' && body.characterId ? body.characterId : null;
          const problem = characterId && characterProblem(characterId, player.id);
          if (problem) {
            sendJson(res, 400, { error: problem });
            return;
          }
          const quickstart = body.quickstart ? 1 : 0;
          const now = new Date().toISOString();
          const requestedScenarioId = typeof body.scenarioId === 'string' ? body.scenarioId.trim() : '';
          const catalogScenario = requestedScenarioId
            ? loadScenarioCatalog(scenarioCatalogDir).find((entry) => entry.id === requestedScenarioId)
            : undefined;
          if (!catalogScenario) {
            sendJson(res, 400, { error: '使用するシナリオを一覧から選択してください' });
            return;
          }
          const sceneTitle =
            (typeof body.sceneTitle === 'string' && body.sceneTitle.trim()) || catalogScenario.scenes[0]?.name || '導入';
          const scenarioId = generateId();
          const images = importScenarioImages(scenarioCatalogDir, catalogScenario, options.uploadsDir);
          const handouts: SessionHandouts = {
            public: catalogScenario.publicHandout,
            secrets: catalogScenario.secretHandouts,
          };
          db.prepare(
            `INSERT INTO scenarios (id, title, body, summary, handouts_json, mysteries_json, npcs_json, backgrounds_json, scenes_json, custom_skills_json, license_note, owner_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            scenarioId,
            catalogScenario.title,
            catalogScenario.body,
            catalogScenario.summary,
            JSON.stringify(handouts),
            JSON.stringify(catalogScenario.mysteries),
            JSON.stringify(images.npcs),
            JSON.stringify(images.backgrounds),
            JSON.stringify(catalogScenario.scenes),
            JSON.stringify(catalogScenario.customSkills),
            catalogScenario.licenseNote,
            player.id,
            now,
            now,
          );
          const houseRulesObj =
            typeof body.houseRules === 'string' ? { text: body.houseRules } : (body.houseRules ?? {});
          // 既存のPhase 2結合テスト互換のため、aiDlEnabled 未指定時は false を既定にする
          const aiConfig = normalizeSessionAiConfig(body.aiConfig);
          const roomId = generateId();
          db.prepare(
            `INSERT INTO sessions (id, title, scene_title, passphrase_hash, host_player_id, scenario_id, state, house_rules_json, quickstart, ai_config_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'prep', ?, ?, ?, ?)`,
          ).run(
            roomId,
            title,
            sceneTitle,
            hashPassphrase(passphrase),
            player.id,
            scenarioId,
            JSON.stringify(houseRulesObj),
            quickstart,
            JSON.stringify(aiConfig),
            now,
          );

          db.prepare(
            `INSERT INTO session_members (session_id, player_id, character_id, role, ng_topics, joined_at)
             VALUES (?, ?, ?, 'host', '', ?)`,
          ).run(roomId, player.id, characterId, now);
          rebuildSessionState(db, roomId);
          sendJson(res, 201, { roomId, state: buildSnapshot(roomId, player.id, 'host') });
          return;
        }

        const roomMatch = /^\/api\/rooms\/([^/]+)(?:\/(join|member|state|handover|export|prep|memory|voices))?(?:\/([^/]+))?$/.exec(path);
        if (roomMatch) {
          const roomId = roomMatch[1]!;
          const sub = roomMatch[2];
          const subId = roomMatch[3];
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
            // 参加せずに合言葉とクイックスタートの有無だけを確かめる（ウィザードで共鳴者を作る前の確認用）
            if (body.checkOnly === true) {
              sendJson(res, 200, { quickstart: Boolean(session.quickstart) });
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
              const problem = characterProblem(characterId, player.id);
              if (problem) {
                sendJson(res, 400, { error: problem });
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

          if (method === 'DELETE' && !sub) {
            if (member.role !== 'host') {
              sendJson(res, 403, { error: 'ホストのみ操作できます' });
              return;
            }
            // 応答生成中に消すと、AIが削除済みのルームへ書き込もうとするため
            if (aiEngine.getStatus(roomId).busy) {
              sendJson(res, 409, { error: 'AI-DLが応答中です。終わってから閉じてください' });
              return;
            }
            db.prepare('DELETE FROM sessions WHERE id = ?').run(roomId);
            for (const [ws, meta] of wsClients.entries()) {
              if (meta.roomId !== roomId) continue;
              ws.send(JSON.stringify({ type: 'room_closed' }));
              ws.close();
            }
            sendJson(res, 200, { closed: true });
            return;
          }

          if (method === 'DELETE' && sub === 'member') {
            // ホストが抜けるとルームを進行する人がいなくなるため、ホストは抜けられない
            if (member.role === 'host') {
              sendJson(res, 400, { error: 'ホストはルームから抜けられません' });
              return;
            }
            db.prepare('DELETE FROM session_members WHERE session_id = ? AND player_id = ?').run(roomId, player.id);
            rebuildSessionState(db, roomId);
            broadcastSnapshot(roomId);
            sendJson(res, 200, { left: true });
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
            // 割り当て済みのままなら、ロスト後もほかの項目を保存できる
            if (characterId && characterId !== member.character_id) {
              const problem = characterProblem(characterId, player.id);
              if (problem) {
                sendJson(res, 400, { error: problem });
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

          if (method === 'PUT' && sub === 'prep') {
            if (member.role !== 'host') {
              sendJson(res, 403, { error: 'ホストのみ準備内容を更新できます' });
              return;
            }
            const body = await readJsonBody(req);
            if (body.aiConfig !== undefined) {
              const nextAi = normalizeSessionAiConfig(body.aiConfig, parseSessionAiConfig(session.ai_config_json));
              db.prepare('UPDATE sessions SET ai_config_json = ? WHERE id = ?').run(JSON.stringify(nextAi), roomId);
            }
            if (typeof body.quickstart === 'boolean') {
              db.prepare('UPDATE sessions SET quickstart = ? WHERE id = ?').run(body.quickstart ? 1 : 0, roomId);
            }
            if (body.houseRules !== undefined) {
              const hr = typeof body.houseRules === 'string' ? { text: body.houseRules } : body.houseRules;
              db.prepare('UPDATE sessions SET house_rules_json = ? WHERE id = ?').run(JSON.stringify(hr), roomId);
            }
            if (session.scenario_id) {
              const sc = db.prepare('SELECT * FROM scenarios WHERE id = ?').get(session.scenario_id) as ScenarioRow | undefined;
              if (sc) {
                const curHandouts = JSON.parse(sc.handouts_json || '{}') as SessionHandouts;
                const nextHandouts: SessionHandouts = {
                  public: typeof body.publicHandout === 'string' ? body.publicHandout : (curHandouts.public ?? ''),
                  secrets:
                    body.secretHandouts && typeof body.secretHandouts === 'object'
                      ? (body.secretHandouts as Record<string, string>)
                      : (curHandouts.secrets ?? {}),
                };
                db.prepare(
                  `UPDATE scenarios
                   SET title = ?, body = ?, summary = ?, handouts_json = ?, mysteries_json = ?,
                       npcs_json = ?, custom_skills_json = ?, license_note = ?, updated_at = ?
                   WHERE id = ?`,
                ).run(
                  typeof body.scenarioTitle === 'string' && body.scenarioTitle.trim() ? body.scenarioTitle.trim() : sc.title,
                  typeof body.scenarioBody === 'string' ? body.scenarioBody : sc.body,
                  typeof body.summary === 'string' ? body.summary : sc.summary,
                  JSON.stringify(nextHandouts),
                  JSON.stringify(Array.isArray(body.mysteries) ? body.mysteries : JSON.parse(sc.mysteries_json || '[]')),
                  JSON.stringify(Array.isArray(body.npcs) ? body.npcs : JSON.parse(sc.npcs_json || '[]')),
                  JSON.stringify(Array.isArray(body.customSkills) ? body.customSkills : JSON.parse(sc.custom_skills_json || '[]')),
                  typeof body.licenseNote === 'string' ? body.licenseNote : sc.license_note,
                  new Date().toISOString(),
                  session.scenario_id,
                );
              }
            }
            if (Array.isArray(body.memberAssignments)) {
              for (const item of body.memberAssignments as Array<{ playerId?: string; characterId?: string | null }>) {
                if (typeof item.playerId !== 'string') continue;
                const assigned = item.characterId
                  ? (db.prepare('SELECT status FROM characters WHERE id = ?').get(item.characterId) as { status: string } | undefined)
                  : undefined;
                if (assigned?.status === 'lost') continue;
                db.prepare(
                  'UPDATE session_members SET character_id = ? WHERE session_id = ? AND player_id = ?',
                ).run(item.characterId ?? null, roomId, item.playerId);
              }
            }
            rebuildSessionState(db, roomId);
            broadcastSnapshot(roomId);
            sendJson(res, 200, { state: buildSnapshot(roomId, player.id, member.role) });
            return;
          }

          if (sub === 'voices') {
            if (member.role !== 'host') {
              sendJson(res, 403, { error: 'ホストのみ声を設定できます' });
              return;
            }
            if (method === 'GET') {
              sendJson(res, 200, { voices: listVoices(db, roomId) });
              return;
            }
            const body = await readJsonBody(req, 4 * 1024 * 1024);
            const str = (key: string): string => (typeof body[key] === 'string' ? body[key].trim() : '');
            const caption = str('caption');
            const text = str('text');
            const audio = str('audio');
            if (audio && !(text && isWav(audio))) {
              sendJson(res, 400, { error: 'WAV形式の音声と、その音声で話している言葉を指定してください' });
              return;
            }
            // 試聴用の音声を1本作る。録音を渡されたら、その声で見本の文を読む
            if (method === 'POST' && (audio || caption)) {
              const ttsUrl = getTtsUrl();
              if (!ttsUrl) {
                sendJson(res, 400, { error: '設定画面で読み上げの接続先を入力してください' });
                return;
              }
              try {
                sendJson(
                  res,
                  200,
                  audio ? { audio: await speakWith(ttsUrl, { text, audio }, SAMPLE_TEXT) } : await makeSample(ttsUrl, caption),
                );
              } catch (err) {
                sendJson(res, 502, { error: (err as Error).message });
              }
              return;
            }
            if (method === 'PUT' && audio && str('speaker')) {
              saveVoice(db, roomId, str('speaker'), { caption, text, audio });
              sendJson(res, 200, { voices: listVoices(db, roomId) });
              return;
            }
          }

          if (sub === 'memory') {
            if (member.role !== 'host') {
              sendJson(res, 403, { error: 'ホストのみ記憶を操作できます' });
              return;
            }
            if (method === 'GET' && !subId) {
              sendJson(res, 200, { memory: listMemories(db, roomId) });
              return;
            }
            if (method === 'POST' && subId === 'summarize') {
              const aiConfig = parseSessionAiConfig(session.ai_config_json);
              const preset = resolvePresetForPurpose(db, aiConfig, 'summary');
              const updated = await summarizeMemory(db, roomId, preset, true);
              broadcastSnapshot(roomId);
              sendJson(res, 200, { summary: updated, memory: listMemories(db, roomId) });
              return;
            }
            if (method === 'POST' && !subId) {
              const body = await readJsonBody(req);
              const kind: MemoryKind =
                body.kind === 'summary' || body.kind === 'npc' ? body.kind : 'fact';
              const entry = upsertMemory(db, roomId, { kind, content: String(body.content ?? '') });
              broadcastSnapshot(roomId);
              sendJson(res, 201, { entry, memory: listMemories(db, roomId) });
              return;
            }
            if (method === 'PUT' && subId) {
              const body = await readJsonBody(req);
              const kind: MemoryKind =
                body.kind === 'summary' || body.kind === 'npc' ? body.kind : 'fact';
              const entry = upsertMemory(db, roomId, {
                id: subId,
                kind,
                content: String(body.content ?? ''),
              });
              broadcastSnapshot(roomId);
              sendJson(res, 200, { entry, memory: listMemories(db, roomId) });
              return;
            }
            if (method === 'DELETE' && subId) {
              deleteMemory(db, roomId, subId);
              broadcastSnapshot(roomId);
              sendJson(res, 200, { deleted: true, memory: listMemories(db, roomId) });
              return;
            }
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
      aiEngine.dispose();
      speech.dispose();
      for (const ws of wsClients.keys()) ws.close();
      wsClients.clear();
      await new Promise<void>((res, rej) => wss.close((err) => (err ? rej(err) : res())));
      await new Promise<void>((res, rej) => server.close((err) => (err ? rej(err) : res())));
      db.close();
    },
  };
}
