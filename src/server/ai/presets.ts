import type { DatabaseSync } from 'node:sqlite';
import { generateId } from '../auth.ts';
import { decryptSecret, encryptSecret, maskLast4 } from './crypto.ts';

export interface LlmSampling {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  presence_penalty?: number;
}

export interface LlmPresetRecord {
  id: string;
  name: string;
  is_default: number;
  base_url: string;
  api_key_enc: string;
  api_key_last4: string;
  model: string;
  sampling_json: string;
  extra_body_json: string;
  context_length: number;
  supports_tools: number;
  created_at: string;
  updated_at: string;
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

export interface LlmRuntimeConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  sampling: LlmSampling;
  extraBody: Record<string, unknown>;
  contextLength: number;
  supportsTools: boolean;
}

export type LlmPurpose = 'dl' | 'gate' | 'summary' | 'draft';

export interface SessionAiConfig {
  aiDlEnabled: boolean;
  dlPresetId: string | null;
  gatePresetId: string | null;
  summaryPresetId: string | null;
  draftPresetId: string | null;
  summaryThresholdRatio: number;
  secretLeakCheck: boolean;
}

export const DEFAULT_SESSION_AI_CONFIG: SessionAiConfig = {
  aiDlEnabled: false,
  dlPresetId: null,
  gatePresetId: null,
  summaryPresetId: null,
  draftPresetId: null,
  summaryThresholdRatio: 0.5,
  secretLeakCheck: true,
};

function parseSampling(raw: string): LlmSampling {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const out: LlmSampling = {};
    for (const key of ['temperature', 'top_p', 'top_k', 'presence_penalty'] as const) {
      if (typeof obj[key] === 'number' && Number.isFinite(obj[key])) {
        out[key] = obj[key];
      }
    }
    return out;
  } catch {
    return {};
  }
}

function normalizeSampling(input: unknown): LlmSampling {
  if (!input || typeof input !== 'object') return {};
  const obj = input as Record<string, unknown>;
  const out: LlmSampling = {};
  for (const key of ['temperature', 'top_p', 'top_k', 'presence_penalty'] as const) {
    const val = obj[key];
    if (val === undefined || val === null || val === '') continue;
    const num = Number(val);
    if (Number.isFinite(num)) out[key] = num;
  }
  return out;
}

function parseExtraBody(raw: string): Record<string, unknown> {
  try {
    const obj = JSON.parse(raw) as unknown;
    return obj && typeof obj === 'object' && !Array.isArray(obj)
      ? (obj as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function normalizeExtraBody(input: unknown): Record<string, unknown> {
  if (!input) return {};
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return {};
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('extra_body は JSON オブジェクトで指定してください');
    }
    return parsed as Record<string, unknown>;
  }
  if (typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  throw new Error('extra_body は JSON オブジェクトで指定してください');
}

export function normalizeSessionAiConfig(raw: unknown, fallback?: SessionAiConfig): SessionAiConfig {
  const base = fallback ?? DEFAULT_SESSION_AI_CONFIG;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...base };
  const obj = raw as Record<string, unknown>;
  const ratioRaw = obj.summaryThresholdRatio;
  const ratio =
    typeof ratioRaw === 'number' && Number.isFinite(ratioRaw)
      ? Math.min(0.9, Math.max(0.15, ratioRaw))
      : base.summaryThresholdRatio;
  const pickId = (val: unknown, prev: string | null) => {
    if (val === undefined) return prev;
    if (val === null || val === '') return null;
    return typeof val === 'string' ? val : prev;
  };
  return {
    aiDlEnabled: typeof obj.aiDlEnabled === 'boolean' ? obj.aiDlEnabled : base.aiDlEnabled,
    dlPresetId: pickId(obj.dlPresetId, base.dlPresetId),
    gatePresetId: pickId(obj.gatePresetId, base.gatePresetId),
    summaryPresetId: pickId(obj.summaryPresetId, base.summaryPresetId),
    draftPresetId: pickId(obj.draftPresetId, base.draftPresetId),
    summaryThresholdRatio: ratio,
    secretLeakCheck: typeof obj.secretLeakCheck === 'boolean' ? obj.secretLeakCheck : base.secretLeakCheck,
  };
}

export function parseSessionAiConfig(rawJson: string | null | undefined): SessionAiConfig {
  if (!rawJson) return { ...DEFAULT_SESSION_AI_CONFIG };
  try {
    return normalizeSessionAiConfig(JSON.parse(rawJson));
  } catch {
    return { ...DEFAULT_SESSION_AI_CONFIG };
  }
}

function toView(row: LlmPresetRecord): LlmPresetView {
  return {
    id: row.id,
    name: row.name,
    isDefault: Boolean(row.is_default),
    baseUrl: row.base_url,
    hasApiKey: row.api_key_enc.length > 0,
    apiKeyLast4: row.api_key_last4,
    model: row.model,
    sampling: parseSampling(row.sampling_json),
    extraBody: parseExtraBody(row.extra_body_json),
    contextLength: row.context_length,
    supportsTools: Boolean(row.supports_tools),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRuntime(db: DatabaseSync, row: LlmPresetRecord): LlmRuntimeConfig {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    apiKey: row.api_key_enc ? decryptSecret(db, row.api_key_enc) : '',
    model: row.model,
    sampling: parseSampling(row.sampling_json),
    extraBody: parseExtraBody(row.extra_body_json),
    contextLength: row.context_length,
    supportsTools: Boolean(row.supports_tools),
  };
}

export function ensureDefaultPreset(db: DatabaseSync): LlmPresetView {
  const existing = db
    .prepare('SELECT * FROM llm_presets ORDER BY is_default DESC, created_at ASC LIMIT 1')
    .get() as LlmPresetRecord | undefined;
  if (existing) return toView(existing);

  const id = generateId();
  const now = new Date().toISOString();
  const baseUrl = process.env.LLM_URL ?? 'http://127.0.0.1:8080/v1';
  // presence_penalty 1.5 は仮名・漢字の回避で誤字や英単語混入を招くため 0.0 を既定にする（spec.md 2.1節）
  const sampling: LlmSampling = {
    temperature: 0.7,
    top_p: 0.8,
    top_k: 20,
    presence_penalty: Number(process.env.PRESENCE_PENALTY ?? 0),
  };
  const extraBody = { reasoning_effort: 'none' };
  db.prepare(
    `INSERT INTO llm_presets (
       id, name, is_default, base_url, api_key_enc, api_key_last4, model,
       sampling_json, extra_body_json, context_length, supports_tools, created_at, updated_at
     ) VALUES (?, ?, 1, ?, '', '', 'strata', ?, ?, 32768, 1, ?, ?)`,
  ).run(
    id,
    'Strata (Qwen4-35B-A3B)',
    baseUrl,
    JSON.stringify(sampling),
    JSON.stringify(extraBody),
    now,
    now,
  );
  const created = db.prepare('SELECT * FROM llm_presets WHERE id = ?').get(id) as unknown as LlmPresetRecord;
  return toView(created);
}

export function listLlmPresets(db: DatabaseSync): LlmPresetView[] {
  const rows = db
    .prepare('SELECT * FROM llm_presets ORDER BY is_default DESC, created_at ASC')
    .all() as unknown as LlmPresetRecord[];
  return rows.map(toView);
}

export function getLlmPresetRuntime(db: DatabaseSync, presetId: string): LlmRuntimeConfig | null {
  const row = db.prepare('SELECT * FROM llm_presets WHERE id = ?').get(presetId) as LlmPresetRecord | undefined;
  return row ? toRuntime(db, row) : null;
}

export function resolvePresetForPurpose(
  db: DatabaseSync,
  aiConfig: SessionAiConfig,
  purpose: LlmPurpose,
): LlmRuntimeConfig {
  const candidateIds = [
    purpose === 'gate'
      ? aiConfig.gatePresetId
      : purpose === 'summary'
        ? aiConfig.summaryPresetId
        : purpose === 'draft'
          ? aiConfig.draftPresetId
          : aiConfig.dlPresetId,
    aiConfig.dlPresetId,
  ].filter((id): id is string => Boolean(id));

  for (const id of candidateIds) {
    const found = getLlmPresetRuntime(db, id);
    if (found) return found;
  }
  const fallback = db
    .prepare('SELECT * FROM llm_presets ORDER BY is_default DESC, created_at ASC LIMIT 1')
    .get() as LlmPresetRecord | undefined;
  if (fallback) return toRuntime(db, fallback);
  ensureDefaultPreset(db);
  const created = db
    .prepare('SELECT * FROM llm_presets ORDER BY is_default DESC, created_at ASC LIMIT 1')
    .get() as unknown as LlmPresetRecord;
  return toRuntime(db, created);
}

export function createLlmPreset(
  db: DatabaseSync,
  input: Record<string, unknown>,
): LlmPresetView {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  if (!name || !baseUrl || !model) {
    throw new Error('プリセット名・base_url・model は必須です');
  }
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const sampling = normalizeSampling(input.sampling);
  const extraBody = normalizeExtraBody(input.extraBody);
  const contextLength = Math.max(2048, Number(input.contextLength ?? 32768) || 32768);
  const supportsTools = input.supportsTools === undefined ? true : Boolean(input.supportsTools);
  const isDefault = Boolean(input.isDefault);
  const id = generateId();
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    if (isDefault) db.prepare('UPDATE llm_presets SET is_default = 0').run();
    db.prepare(
      `INSERT INTO llm_presets (
         id, name, is_default, base_url, api_key_enc, api_key_last4, model,
         sampling_json, extra_body_json, context_length, supports_tools, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      name,
      isDefault ? 1 : 0,
      baseUrl,
      encryptSecret(db, apiKey),
      maskLast4(apiKey),
      model,
      JSON.stringify(sampling),
      JSON.stringify(extraBody),
      contextLength,
      supportsTools ? 1 : 0,
      now,
      now,
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const row = db.prepare('SELECT * FROM llm_presets WHERE id = ?').get(id) as unknown as LlmPresetRecord;
  return toView(row);
}

export function updateLlmPreset(
  db: DatabaseSync,
  id: string,
  input: Record<string, unknown>,
): LlmPresetView {
  const existing = db.prepare('SELECT * FROM llm_presets WHERE id = ?').get(id) as LlmPresetRecord | undefined;
  if (!existing) throw Object.assign(new Error('プリセットが見つかりません'), { status: 404 });

  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : existing.name;
  const baseUrl = typeof input.baseUrl === 'string' && input.baseUrl.trim() ? input.baseUrl.trim() : existing.base_url;
  const model = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : existing.model;
  const sampling = input.sampling !== undefined ? normalizeSampling(input.sampling) : parseSampling(existing.sampling_json);
  const extraBody = input.extraBody !== undefined ? normalizeExtraBody(input.extraBody) : parseExtraBody(existing.extra_body_json);
  const contextLength =
    input.contextLength !== undefined
      ? Math.max(2048, Number(input.contextLength) || existing.context_length)
      : existing.context_length;
  const supportsTools =
    input.supportsTools !== undefined ? Boolean(input.supportsTools) : Boolean(existing.supports_tools);
  const isDefault = input.isDefault !== undefined ? Boolean(input.isDefault) : Boolean(existing.is_default);

  // apiKey が undefined なら既存値を維持し、空文字なら削除する
  let apiKeyEnc = existing.api_key_enc;
  let apiKeyLast4 = existing.api_key_last4;
  if (typeof input.apiKey === 'string') {
    const trimmed = input.apiKey.trim();
    apiKeyEnc = trimmed ? encryptSecret(db, trimmed) : '';
    apiKeyLast4 = trimmed ? maskLast4(trimmed) : '';
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    if (isDefault) db.prepare('UPDATE llm_presets SET is_default = 0').run();
    db.prepare(
      `UPDATE llm_presets
       SET name = ?, is_default = ?, base_url = ?, api_key_enc = ?, api_key_last4 = ?,
           model = ?, sampling_json = ?, extra_body_json = ?, context_length = ?,
           supports_tools = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      name,
      isDefault ? 1 : 0,
      baseUrl,
      apiKeyEnc,
      apiKeyLast4,
      model,
      JSON.stringify(sampling),
      JSON.stringify(extraBody),
      contextLength,
      supportsTools ? 1 : 0,
      now,
      id,
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = db.prepare('SELECT * FROM llm_presets WHERE id = ?').get(id) as unknown as LlmPresetRecord;
  return toView(updated);
}

export function deleteLlmPreset(db: DatabaseSync, id: string): void {
  const existing = db.prepare('SELECT * FROM llm_presets WHERE id = ?').get(id) as LlmPresetRecord | undefined;
  if (!existing) throw Object.assign(new Error('プリセットが見つかりません'), { status: 404 });
  const count = (db.prepare('SELECT COUNT(*) AS cnt FROM llm_presets').get() as { cnt: number }).cnt;
  if (count <= 1) {
    throw Object.assign(new Error('最後のプリセットは削除できません'), { status: 400 });
  }
  db.prepare('DELETE FROM llm_presets WHERE id = ?').run(id);
  if (existing.is_default) {
    const first = db.prepare('SELECT id FROM llm_presets ORDER BY created_at ASC LIMIT 1').get() as { id: string } | undefined;
    if (first) db.prepare('UPDATE llm_presets SET is_default = 1 WHERE id = ?').run(first.id);
  }
}

export function buildRuntimeConfigFromInput(
  db: DatabaseSync,
  input: Record<string, unknown>,
): LlmRuntimeConfig {
  if (typeof input.presetId === 'string' && input.presetId && !input.baseUrl) {
    const found = getLlmPresetRuntime(db, input.presetId);
    if (!found) throw Object.assign(new Error('指定されたプリセットが見つかりません'), { status: 404 });
    return found;
  }
  let apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (!apiKey && typeof input.presetId === 'string' && input.presetId) {
    const saved = getLlmPresetRuntime(db, input.presetId);
    if (saved) apiKey = saved.apiKey;
  }
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  if (!baseUrl || !model) throw new Error('base_url と model が必要です');
  return {
    id: typeof input.presetId === 'string' ? input.presetId : 'temp',
    name: typeof input.name === 'string' ? input.name : model,
    baseUrl,
    apiKey,
    model,
    sampling: normalizeSampling(input.sampling),
    extraBody: normalizeExtraBody(input.extraBody),
    contextLength: Math.max(2048, Number(input.contextLength ?? 32768) || 32768),
    supportsTools: input.supportsTools === undefined ? true : Boolean(input.supportsTools),
  };
}
