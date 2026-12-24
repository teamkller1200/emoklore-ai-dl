import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findEmotion } from '../rules/index.ts';
import type { SkillDef } from '../rules/index.ts';

export interface ScenarioCatalogNpc {
  id: string;
  name: string;
  initial: string;
  note?: string;
  avatarUrl?: string;
}

export interface ScenarioCatalogMystery {
  id: string;
  name: string;
  emotion: string;
  resonanceTable: string[];
  possessionNote?: string;
}

export interface ScenarioCatalogEntry {
  schemaVersion: 1;
  id: string;
  title: string;
  summary: string;
  body: string;
  publicHandout: string;
  secretHandouts: Record<string, string>;
  npcs: ScenarioCatalogNpc[];
  mysteries: ScenarioCatalogMystery[];
  customSkills: SkillDef[];
  licenseNote: string;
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

export const SCENARIO_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

const asText = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function validateScenarioCatalog(
  raw: unknown,
  expectedId?: string,
): { entry?: ScenarioCatalogEntry; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isObject(raw)) return { errors: ['JSONオブジェクトではありません'], warnings };

  if (raw.schemaVersion !== 1) errors.push('schemaVersion は 1 にしてください');

  const id = asText(raw.id);
  if (!SCENARIO_ID_PATTERN.test(id)) {
    errors.push('id は英小文字・数字・ハイフン・アンダースコアだけで指定してください');
  } else if (expectedId && id !== expectedId) {
    errors.push(`id (${id}) がファイル名 (${expectedId}) と一致しません`);
  }

  const title = asText(raw.title);
  const body = typeof raw.body === 'string' ? raw.body : '';
  if (!title) errors.push('title が空です');
  if (!body.trim()) errors.push('body が空です');

  const summary = typeof raw.summary === 'string' ? raw.summary : '';
  const publicHandout = typeof raw.publicHandout === 'string' ? raw.publicHandout : '';
  const licenseNote = typeof raw.licenseNote === 'string' ? raw.licenseNote : '';
  if (licenseNote.trim() === '') warnings.push('licenseNote が空です');

  const secretHandouts: Record<string, string> = {};
  if (!isObject(raw.secretHandouts)) {
    errors.push('secretHandouts はオブジェクトにしてください');
  } else {
    for (const [key, value] of Object.entries(raw.secretHandouts)) {
      if (typeof value !== 'string') errors.push(`secretHandouts.${key} が文字列ではありません`);
      else secretHandouts[key] = value;
    }
  }

  const npcs: ScenarioCatalogNpc[] = [];
  if (!Array.isArray(raw.npcs)) {
    errors.push('npcs は配列にしてください');
  } else {
    raw.npcs.forEach((item, i) => {
      if (!isObject(item)) {
        errors.push(`npcs[${i}] がオブジェクトではありません`);
        return;
      }
      const npcId = asText(item.id);
      const name = asText(item.name);
      const initial = asText(item.initial);
      if (!npcId) errors.push(`npcs[${i}].id が空です`);
      if (!name) errors.push(`npcs[${i}].name が空です`);
      const note = asText(item.note);
      npcs.push({ id: npcId, name, initial, ...(note ? { note } : {}) });
    });
  }

  const mysteries: ScenarioCatalogMystery[] = [];
  if (!Array.isArray(raw.mysteries)) {
    errors.push('mysteries は配列にしてください');
  } else {
    raw.mysteries.forEach((item, i) => {
      if (!isObject(item)) {
        errors.push(`mysteries[${i}] がオブジェクトではありません`);
        return;
      }
      const mysteryId = asText(item.id);
      const name = asText(item.name);
      const emotionText = asText(item.emotion);
      const emotion = findEmotion(emotionText)?.name ?? '';
      if (!mysteryId) errors.push(`mysteries[${i}].id が空です`);
      if (!name) errors.push(`mysteries[${i}].name が空です`);
      if (!emotion) errors.push(`mysteries[${i}].emotion (${emotionText || '空'}) は存在する感情名ではありません`);
      let resonanceTable: string[] = [];
      if (!Array.isArray(item.resonanceTable)) {
        errors.push(`mysteries[${i}].resonanceTable は配列にしてください`);
      } else if (item.resonanceTable.length !== 0 && item.resonanceTable.length !== 6) {
        errors.push(`mysteries[${i}].resonanceTable は空か6要素にしてください`);
      } else {
        resonanceTable = item.resonanceTable.map((v) => (typeof v === 'string' ? v : String(v ?? '')));
      }
      const possessionNote = asText(item.possessionNote);
      mysteries.push({
        id: mysteryId,
        name,
        emotion,
        resonanceTable,
        ...(possessionNote ? { possessionNote } : {}),
      });
    });
  }

  const customSkills: SkillDef[] = [];
  if (!Array.isArray(raw.customSkills)) {
    errors.push('customSkills は配列にしてください');
  } else {
    raw.customSkills.forEach((item, i) => {
      if (!isObject(item)) {
        errors.push(`customSkills[${i}] がオブジェクトではありません`);
        return;
      }
      customSkills.push(item as unknown as SkillDef);
    });
  }

  if (errors.length > 0) return { errors, warnings };
  return {
    entry: {
      schemaVersion: 1,
      id,
      title,
      summary,
      body,
      publicHandout,
      secretHandouts,
      npcs,
      mysteries,
      customSkills,
      licenseNote,
    },
    errors,
    warnings,
  };
}

export function parseScenarioCatalogFile(
  filePath: string,
  expectedId = filePath.replace(/^.*[\\/]/, '').replace(/\.json$/i, ''),
): { entry?: ScenarioCatalogEntry; errors: string[]; warnings: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
  } catch (err) {
    return { errors: [`JSONを読み取れません: ${err instanceof Error ? err.message : String(err)}`], warnings: [] };
  }
  return validateScenarioCatalog(raw, expectedId);
}

export function loadScenarioCatalog(
  dir: string,
  warn: (message: string) => void = (message) => console.warn(message),
): ScenarioCatalogEntry[] {
  if (!existsSync(dir)) return [];
  const entries: ScenarioCatalogEntry[] = [];
  const files = readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith('.json'))
    .sort();
  for (const file of files) {
    const parsed = parseScenarioCatalogFile(join(dir, file), file.replace(/\.json$/i, ''));
    if (!parsed.entry) {
      warn(`[scenario-catalog] ${file}: ${parsed.errors.join(' / ')}`);
      continue;
    }
    entries.push(parsed.entry);
  }
  return entries.sort((a, b) => a.title.localeCompare(b.title, 'ja'));
}

export function toScenarioCatalogItem(entry: ScenarioCatalogEntry): ScenarioCatalogItem {
  return {
    id: entry.id,
    title: entry.title,
    summary: entry.summary,
    npcCount: entry.npcs.length,
    mysteryCount: entry.mysteries.length,
    bodyLength: entry.body.length,
    licenseNote: entry.licenseNote,
  };
}

// 同梱の自己チェック（テストから呼ばれる）
export function assertScenarioCatalogRules(): void {
  const base = {
    schemaVersion: 1,
    id: 'test_scenario',
    title: '試験シナリオ',
    summary: '概要',
    body: '本文',
    publicHandout: '導入',
    secretHandouts: {},
    npcs: [{ id: 'npc_1', name: '佐伯', initial: '佐' }],
    mysteries: [
      { id: 'm_1', name: '怪', emotion: '恐怖', resonanceTable: ['1', '2', '3', '4', '5', '6'] },
    ],
    customSkills: [],
    licenseNote: '試験用',
  };
  if (validateScenarioCatalog(base, 'test_scenario').errors.length !== 0) {
    throw new Error('正常なシナリオJSONが検査に通りません');
  }
  if (validateScenarioCatalog({ ...base, schemaVersion: 2 }).errors.length === 0) {
    throw new Error('schemaVersion違いを検出できません');
  }
  if (validateScenarioCatalog({ ...base, title: ' ' }).errors.length === 0) {
    throw new Error('空のtitleを検出できません');
  }
  if (validateScenarioCatalog({ ...base, mysteries: [{ ...base.mysteries[0], emotion: '存在しない感情' }] }).errors.length === 0) {
    throw new Error('不正な感情名を検出できません');
  }
  if (validateScenarioCatalog({ ...base, mysteries: [{ ...base.mysteries[0], resonanceTable: ['1', '2'] }] }).errors.length === 0) {
    throw new Error('共鳴表の長さ違いを検出できません');
  }
}
