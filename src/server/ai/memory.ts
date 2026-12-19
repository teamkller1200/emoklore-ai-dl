import type { DatabaseSync } from 'node:sqlite';
import { generateId } from '../auth.ts';
import { getActiveEvents } from '../events.ts';
import { requestChatCompletion } from './client.ts';
import type { LlmRuntimeConfig } from './presets.ts';
import { estimateTokens, formatEventForPrompt } from './prompt.ts';

export type MemoryKind = 'summary' | 'fact' | 'npc';

export interface MemoryRecord {
  id: string;
  sessionId: string;
  kind: MemoryKind;
  content: string;
  meta: Record<string, unknown>;
  updatedAt: string;
}

interface RawMemoryRow {
  id: string;
  session_id: string;
  kind: MemoryKind;
  content: string;
  meta_json: string | null;
  updated_at: string;
}

function toRecord(row: RawMemoryRow): MemoryRecord {
  let meta: Record<string, unknown> = {};
  if (row.meta_json) {
    try {
      const parsed = JSON.parse(row.meta_json) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        meta = parsed as Record<string, unknown>;
      }
    } catch {
      meta = {};
    }
  }
  return {
    id: row.id,
    sessionId: row.session_id,
    kind: row.kind,
    content: row.content,
    meta,
    updatedAt: row.updated_at,
  };
}

export function listMemories(db: DatabaseSync, sessionId: string): MemoryRecord[] {
  const rows = db
    .prepare(
      'SELECT id, session_id, kind, content, meta_json, updated_at FROM memory WHERE session_id = ? ORDER BY updated_at ASC',
    )
    .all(sessionId) as unknown as RawMemoryRow[];
  return rows.map(toRecord);
}

export function upsertMemory(
  db: DatabaseSync,
  sessionId: string,
  input: { id?: string; kind: MemoryKind; content: string; meta?: Record<string, unknown> },
): MemoryRecord {
  const now = new Date().toISOString();
  const content = input.content.trim();
  if (!content) throw new Error('記憶の内容が空です');
  const metaJson = JSON.stringify(input.meta ?? {});

  if (input.id) {
    const existing = db
      .prepare('SELECT id FROM memory WHERE id = ? AND session_id = ?')
      .get(input.id, sessionId) as { id: string } | undefined;
    if (!existing) throw Object.assign(new Error('記憶項目が見つかりません'), { status: 404 });
    db.prepare('UPDATE memory SET kind = ?, content = ?, meta_json = ?, updated_at = ? WHERE id = ?').run(
      input.kind,
      content,
      metaJson,
      now,
      input.id,
    );
    const updated = db
      .prepare('SELECT id, session_id, kind, content, meta_json, updated_at FROM memory WHERE id = ?')
      .get(input.id) as unknown as RawMemoryRow;
    return toRecord(updated);
  }

  // summary はセッションごとに1件だけ維持する（fact と npc は追記して削らない）
  if (input.kind === 'summary') {
    const existingSummary = db
      .prepare("SELECT id FROM memory WHERE session_id = ? AND kind = 'summary' LIMIT 1")
      .get(sessionId) as { id: string } | undefined;
    if (existingSummary) {
      db.prepare('UPDATE memory SET content = ?, meta_json = ?, updated_at = ? WHERE id = ?').run(
        content,
        metaJson,
        now,
        existingSummary.id,
      );
      const updated = db
        .prepare('SELECT id, session_id, kind, content, meta_json, updated_at FROM memory WHERE id = ?')
        .get(existingSummary.id) as unknown as RawMemoryRow;
      return toRecord(updated);
    }
  }

  const id = generateId();
  db.prepare(
    'INSERT INTO memory (id, session_id, kind, content, meta_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, sessionId, input.kind, content, metaJson, now);
  const created = db
    .prepare('SELECT id, session_id, kind, content, meta_json, updated_at FROM memory WHERE id = ?')
    .get(id) as unknown as RawMemoryRow;
  return toRecord(created);
}

export function deleteMemory(db: DatabaseSync, sessionId: string, memoryId: string): void {
  const res = db
    .prepare('DELETE FROM memory WHERE id = ? AND session_id = ?')
    .run(memoryId, sessionId);
  if (res.changes === 0) throw Object.assign(new Error('記憶項目が見つかりません'), { status: 404 });
}

function getSummaryUntilSeq(memories: readonly MemoryRecord[]): number {
  const summary = memories.find((m) => m.kind === 'summary');
  const raw = summary?.meta.untilSeq;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
}

export function shouldSummarizeMemory(
  db: DatabaseSync,
  sessionId: string,
  contextLength: number,
  thresholdRatio: number,
): boolean {
  const memories = listMemories(db, sessionId);
  const untilSeq = getSummaryUntilSeq(memories);
  const unsummarized = getActiveEvents(db, sessionId).filter((ev) => ev.seq > untilSeq);
  if (unsummarized.length <= 8) return false;
  const text = unsummarized
    .map(formatEventForPrompt)
    .filter((l): l is string => Boolean(l))
    .join('\n');
  return estimateTokens(text) > Math.floor(contextLength * thresholdRatio);
}

export async function summarizeMemory(
  db: DatabaseSync,
  sessionId: string,
  preset: LlmRuntimeConfig,
  force = false,
): Promise<MemoryRecord | null> {
  const memories = listMemories(db, sessionId);
  const untilSeq = getSummaryUntilSeq(memories);
  const existingSummary = memories.find((m) => m.kind === 'summary');
  const active = getActiveEvents(db, sessionId);
  const unsummarized = active.filter((ev) => ev.seq > untilSeq && ev.visibleTo === null);

  const keepTail = force ? 2 : 8;
  if (unsummarized.length <= keepTail) return existingSummary ?? null;
  const targetEvents = unsummarized.slice(0, unsummarized.length - keepTail);
  const newUntilSeq = targetEvents[targetEvents.length - 1]!.seq;
  const logText = targetEvents
    .map(formatEventForPrompt)
    .filter((l): l is string => Boolean(l))
    .join('\n');
  if (!logText.trim()) return existingSummary ?? null;

  const res = await requestChatCompletion(preset, {
    messages: [
      {
        role: 'system',
        content:
          'あなたはTRPGセッションの記録係です。これまでの要約と新しいログを統合し、重要な出来事・移動・手がかり・判定結果・数値変化だけを日本語の箇条書き（400〜700字程度）で要約してください。秘密メッセージの内容は書かないでください。',
      },
      {
        role: 'user',
        content: `${existingSummary ? `## これまでの要約\n${existingSummary.content}\n\n` : ''}## 追加するログ\n${logText}\n\n統合した要約だけを出力してください。`,
      },
    ],
    maxTokens: 700,
    timeoutMs: 45_000,
  });

  const summaryText = res.content.trim();
  if (!summaryText) return existingSummary ?? null;
  // summary のみ更新し、fact と npc の行には触れない（spec.md 6.4節）
  return upsertMemory(db, sessionId, {
    kind: 'summary',
    content: summaryText,
    meta: { untilSeq: newUntilSeq },
  });
}
