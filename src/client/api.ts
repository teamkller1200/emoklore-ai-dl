import type {
  Abilities,
  CcfoliaPiece,
  CharacterSkill,
  Condition,
  EchoEntry,
  ResonanceEmotions,
  RoundState,
  SkillDef,
} from '../rules/client.ts';

const TOKEN_KEY = 'emoklore_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearStoredToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export interface PlayerInfo {
  id: string;
  displayName: string;
}

export interface CharacterProfile {
  age?: string;
  gender?: string;
  occupation?: string;
  appearance?: string;
  personality?: string;
  history?: string;
  likesDislikes?: string;
  [key: string]: string | undefined;
}

export interface CharacterStateView {
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  resonanceLevel: number;
  konjoLevel: number;
  conditions: Condition[];
}

export interface SavedCharacter {
  id: string;
  ownerId: string;
  name: string;
  profile: CharacterProfile;
  abilities: Abilities;
  skills: CharacterSkill[];
  emotions: ResonanceEmotions;
  avatarUrl: string | null;
  resonanceInitial: number;
  status: string;
  echoes: EchoEntry[];
  maxHp: number;
  maxMp: number;
  state?: CharacterStateView | null;
}

export interface MemberSummary {
  playerId: string;
  displayName: string;
  role: 'host' | 'pl' | 'spectator';
  characterId: string | null;
  sceneTitle: string | null;
  declared: boolean;
  ngTopics?: string;
  character:
    | SavedCharacter
    | {
        id: string;
        name: string;
        avatarUrl: string | null;
        state: CharacterStateView | null;
      }
    | null;
}

export interface SessionEvent {
  id: string;
  sessionId: string;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  visibleTo: string | null;
  createdAt: string;
}

export interface PendingCheckView {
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
}

export interface PendingEchoView {
  checkId: string;
  playerId: string;
  characterId: string;
  characterName: string;
}

export interface ScenarioNpc {
  id: string;
  name: string;
  initial: string;
  note?: string;
  avatarUrl?: string;
  expressions?: Record<string, string>;
}

export interface SpeechClip {
  eventId: string;
  speaker: string;
  expression?: string;
  audio: string;
}

export interface VoiceView {
  speaker: string;
  caption: string;
  audio: string | null;
}

export interface AppSettingsView {
  ttsUrl: string;
  ttsOk: boolean;
  dlAvatarUrl: string;
}

export interface ScenarioMystery {
  id: string;
  name: string;
  emotion: string;
  resonanceTable: string[];
  possessionNote?: string;
}

export interface ScenarioCatalogItem {
  id: string;
  title: string;
  summary: string;
  npcCount: number;
  mysteryCount: number;
  bodyLength: number;
  licenseNote: string;
}

export interface LlmSampling {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  presence_penalty?: number;
}

export interface LlmPresetView {
  id: string;
  name: string;
  isDefault: boolean;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyLast4: string;
  model: string;
  sampling: LlmSampling;
  extraBody: Record<string, unknown>;
  contextLength: number;
  supportsTools: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectionTestItem {
  ok: boolean;
  skipped?: boolean;
  latencyMs: number;
  detail: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  chat: ConnectionTestItem;
  tools: ConnectionTestItem;
  gate: ConnectionTestItem;
}

export interface SessionAiConfig {
  aiDlEnabled: boolean;
  dlPresetId: string | null;
  gatePresetId: string | null;
  summaryPresetId: string | null;
  draftPresetId: string | null;
  summaryThresholdRatio: number;
  secretLeakCheck: boolean;
}

export type AiStatusView =
  | { busy: false }
  | { busy: true; stage: 'gate' | 'narration' | 'summary'; message: string };

export interface NarrationSegmentView {
  speaker: string;
  expression?: string;
  style?: string;
  text: string;
}

export interface PendingApprovalView {
  eventId: string;
  seq: number;
  aiTurnId: string;
  segments: NarrationSegmentView[];
  matchedTerms: string[];
  reason: string;
}

export interface MemoryItemView {
  id: string;
  sessionId: string;
  kind: 'summary' | 'fact' | 'npc';
  content: string;
  meta: Record<string, unknown>;
  updatedAt: string;
}

export interface RoundView {
  active: boolean;
  initiativeAbility: string;
  plusSkillName: string | null;
  endCondition: string;
  state: RoundState;
  currentId: string | null;
}

export interface RevealedHandoutView {
  id: string;
  title: string;
  text: string;
  seq: number;
}

export interface RoomSummary {
  id: string;
  title: string;
  sceneTitle: string;
  state: 'prep' | 'rules' | 'playing' | 'ended';
  quickstart: boolean;
  role: 'host' | 'pl' | 'spectator';
  createdAt: string;
}

export interface RoomSnapshot {
  session: {
    id: string;
    title: string;
    sceneTitle: string;
    backgroundUrl: string | null;
    state: 'prep' | 'rules' | 'playing' | 'ended';
    quickstart: boolean;
    hostPlayerId: string;
  };
  dlAvatarUrl: string | null;
  viewer: { playerId: string; role: 'host' | 'pl' | 'spectator' };
  aiConfig: SessionAiConfig;
  aiStatus: AiStatusView;
  pendingApproval: PendingApprovalView | null;
  memory?: MemoryItemView[];
  houseRules: string;
  scenario?: {
    id: string;
    title: string;
    summary: string;
    body: string;
    licenseNote: string;
    sceneNames: string[];
  };
  mysteries?: ScenarioMystery[];
  npcs: ScenarioNpc[];
  customSkills: SkillDef[];
  handouts: {
    public: string;
    secret: string | null;
    allSecrets?: Record<string, string>;
  };
  round: RoundView | null;
  revealedHandouts: RevealedHandoutView[];
  members: MemberSummary[];
  events: SessionEvent[];
  pendingChecks: PendingCheckView[];
  pendingEchoes: PendingEchoView[];
  declarationCount: number;
  declarationTargetCount: number;
  canProceed: boolean;
  activeSpeaker: string | null;
  stopped: boolean;
  lastSeq: number;
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; auth?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.auth !== false) {
    const token = getStoredToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  let body: BodyInit | undefined;
  if (options.body instanceof Blob || options.body instanceof ArrayBuffer) {
    body = options.body;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    body,
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  registerPlayer: (displayName: string) =>
    request<{ player: PlayerInfo; token: string }>('/api/players', {
      method: 'POST',
      body: { displayName },
      auth: false,
    }),
  claimHandover: (code: string) =>
    request<{ player: PlayerInfo; token: string; roomId: string }>('/api/handover/claim', {
      method: 'POST',
      body: { code },
      auth: false,
    }),
  me: () => request<{ player: PlayerInfo }>('/api/me'),
  listCharacters: () => request<{ characters: SavedCharacter[] }>('/api/characters'),
  rollLuck: () => request<{ rollId: string; value: number }>('/api/characters/roll-luck', { method: 'POST' }),
  createCharacter: (payload: unknown) =>
    request<{ character: SavedCharacter }>('/api/characters', { method: 'POST', body: payload }),
  updateCharacter: (id: string, payload: unknown) =>
    request<{ character: SavedCharacter }>(`/api/characters/${id}`, { method: 'PUT', body: payload }),
  duplicateCharacter: (id: string) =>
    request<{ character: SavedCharacter }>(`/api/characters/${id}/duplicate`, { method: 'POST' }),
  deleteCharacter: (id: string) =>
    request<{ deleted: boolean }>(`/api/characters/${id}`, { method: 'DELETE' }),
  getCcfolia: (id: string) => request<CcfoliaPiece>(`/api/characters/${id}/ccfolia`),
  exportCharacter: (id: string) => request<{ version: number; character: SavedCharacter }>(`/api/characters/${id}/export`),
  importCharacter: (payload: unknown) =>
    request<{ character: SavedCharacter }>('/api/characters/import', { method: 'POST', body: payload }),
  uploadAvatar: async (file: File): Promise<{ url: string }> => {
    const token = getStoredToken();
    const res = await fetch('/api/uploads/avatar', {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': file.type || 'application/octet-stream',
      },
      body: await file.arrayBuffer(),
    });
    const data = (await res.json()) as { url?: string; error?: string };
    if (!res.ok || !data.url) throw new Error(data.error ?? '画像のアップロードに失敗しました');
    return { url: data.url };
  },
  listRooms: () => request<{ rooms: RoomSummary[] }>('/api/rooms'),
  createRoom: (payload: unknown) =>
    request<{ roomId: string; state: RoomSnapshot }>('/api/rooms', { method: 'POST', body: payload }),
  joinRoom: (roomId: string, payload: unknown) =>
    request<{ roomId: string; state: RoomSnapshot }>(`/api/rooms/${roomId}/join`, { method: 'POST', body: payload }),
  checkRoomJoin: (roomId: string, passphrase: string) =>
    request<{ quickstart: boolean }>(`/api/rooms/${roomId}/join`, {
      method: 'POST',
      body: { passphrase, checkOnly: true },
    }),
  getRoomState: (roomId: string) => request<RoomSnapshot>(`/api/rooms/${roomId}/state`),
  issueHandover: (roomId: string, targetPlayerId: string) =>
    request<{ code: string }>(`/api/rooms/${roomId}/handover`, {
      method: 'POST',
      body: { targetPlayerId },
    }),
  exportRoomLog: async (roomId: string, format: 'txt' | 'html', includeSecrets: boolean): Promise<string> => {
    const token = getStoredToken();
    const res = await fetch(
      `/api/rooms/${roomId}/export?format=${format}&includeSecrets=${includeSecrets ? '1' : '0'}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (!res.ok) throw new Error('ログの書き出しに失敗しました');
    return res.text();
  },
  closeRoom: (roomId: string) => request<{ closed: boolean }>(`/api/rooms/${roomId}`, { method: 'DELETE' }),
  leaveRoom: (roomId: string) =>
    request<{ left: boolean }>(`/api/rooms/${roomId}/member`, { method: 'DELETE' }),
  updateRoomMember: (roomId: string, payload: { characterId?: string | null; ngTopics?: string }) =>
    request<{ state: RoomSnapshot }>(`/api/rooms/${roomId}/member`, { method: 'PUT', body: payload }),
  updateRoomPrep: (roomId: string, payload: Record<string, unknown>) =>
    request<{ state: RoomSnapshot }>(`/api/rooms/${roomId}/prep`, { method: 'PUT', body: payload }),
  listLlmPresets: () => request<{ presets: LlmPresetView[] }>('/api/llm/presets'),
  createLlmPreset: (payload: Record<string, unknown>) =>
    request<{ preset: LlmPresetView }>('/api/llm/presets', { method: 'POST', body: payload }),
  updateLlmPreset: (id: string, payload: Record<string, unknown>) =>
    request<{ preset: LlmPresetView }>(`/api/llm/presets/${id}`, { method: 'PUT', body: payload }),
  deleteLlmPreset: (id: string) =>
    request<{ deleted: boolean }>(`/api/llm/presets/${id}`, { method: 'DELETE' }),
  testLlmConnection: (payload: Record<string, unknown>) =>
    request<ConnectionTestResult>('/api/llm/test', { method: 'POST', body: payload }),
  getSettings: () => request<AppSettingsView>('/api/settings'),
  updateSettings: (payload: { ttsUrl?: string; dlAvatarUrl?: string }) =>
    request<AppSettingsView>('/api/settings', { method: 'PUT', body: payload }),
  listVoices: (roomId: string) => request<{ voices: VoiceView[] }>(`/api/rooms/${roomId}/voices`),
  previewVoice: (roomId: string, payload: { caption: string; text?: string; audio?: string }) =>
    request<{ audio: string; text?: string }>(`/api/rooms/${roomId}/voices`, { method: 'POST', body: payload }),
  saveVoice: (roomId: string, payload: { speaker: string; caption: string; text: string; audio: string }) =>
    request<{ voices: VoiceView[] }>(`/api/rooms/${roomId}/voices`, { method: 'PUT', body: payload }),
  listScenarios: () => request<{ scenarios: ScenarioCatalogItem[] }>('/api/scenarios'),
  addMemory: (roomId: string, payload: { kind: 'summary' | 'fact' | 'npc'; content: string }) =>
    request<{ entry: MemoryItemView; memory: MemoryItemView[] }>(`/api/rooms/${roomId}/memory`, {
      method: 'POST',
      body: payload,
    }),
  updateMemory: (roomId: string, memId: string, payload: { kind: 'summary' | 'fact' | 'npc'; content: string }) =>
    request<{ entry: MemoryItemView; memory: MemoryItemView[] }>(`/api/rooms/${roomId}/memory/${memId}`, {
      method: 'PUT',
      body: payload,
    }),
  deleteMemory: (roomId: string, memId: string) =>
    request<{ deleted: boolean; memory: MemoryItemView[] }>(`/api/rooms/${roomId}/memory/${memId}`, {
      method: 'DELETE',
    }),
  summarizeMemory: (roomId: string) =>
    request<{ summary: MemoryItemView | null; memory: MemoryItemView[] }>(`/api/rooms/${roomId}/memory/summarize`, {
      method: 'POST',
    }),
};

export function connectRoomSocket(
  roomId: string,
  token: string,
  handlers: {
    onSnapshot: (snapshot: RoomSnapshot) => void;
    onSpeech: (clip: SpeechClip) => void;
    onError: (message: string) => void;
    onStatus: (connected: boolean) => void;
    onRoomClosed: () => void;
  },
): { send: (payload: Record<string, unknown>) => void; close: () => void } {
  let ws: WebSocket | null = null;
  let closed = false;
  let timer: number | undefined;

  const open = () => {
    if (closed) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws?roomId=${encodeURIComponent(roomId)}&token=${encodeURIComponent(token)}`);
    ws.onopen = () => handlers.onStatus(true);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as { type: string; snapshot?: RoomSnapshot; clip?: SpeechClip; message?: string };
      if (msg.type === 'snapshot' && msg.snapshot) handlers.onSnapshot(msg.snapshot);
      else if (msg.type === 'speech' && msg.clip) handlers.onSpeech(msg.clip);
      else if (msg.type === 'error' && msg.message) handlers.onError(msg.message);
      else if (msg.type === 'room_closed') {
        closed = true; // 再接続しない
        handlers.onRoomClosed();
      }
    };
    ws.onclose = () => {
      handlers.onStatus(false);
      if (!closed) timer = window.setTimeout(open, 1500);
    };
    ws.onerror = () => ws?.close();
  };

  open();
  return {
    send(payload) {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
      else handlers.onError('接続が切れています。再接続を待ってから送ってください');
    },
    close() {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      ws?.close();
    },
  };
}
