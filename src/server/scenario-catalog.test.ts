import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertScenarioCatalogRules, importScenarioImages, loadScenarioCatalog, toScenarioCatalogItem } from './scenario-catalog.ts';
import { buildLlmConfigFromEnv } from './scenario-convert.ts';

test('scenario-catalog: 自己チェック・壊れたファイルの除外・メタデータのみ返す', (t) => {
  assertScenarioCatalogRules();
  const dir = mkdtempSync(join(tmpdir(), 'emoklore-catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'valid.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'valid',
      title: '有効シナリオ',
      summary: '概要',
      body: '秘密の本文',
      publicHandout: '公開導入',
      secretHandouts: { pc1: '秘匿情報' },
      npcs: [{ id: 'n1', name: '佐伯', initial: '佐' }],
      mysteries: [{ id: 'm1', name: '怪', emotion: '恐怖', resonanceTable: [] }],
      customSkills: [],
      licenseNote: 'テスト用',
    }),
  );
  writeFileSync(join(dir, 'broken.json'), '{not json');
  writeFileSync(join(dir, 'mismatch.json'), JSON.stringify({ schemaVersion: 1, id: 'other', title: 'x', body: 'y' }));

  const warnings: string[] = [];
  const entries = loadScenarioCatalog(dir, (message) => warnings.push(message));
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.id, 'valid');
  assert.equal(warnings.length, 2);

  // 画像の自動読み込み: 名前かIDで対応させ、使えないファイルは警告だけ出す
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const uploads = join(dir, 'uploads');
  assert.deepEqual(importScenarioImages(dir, entries[0]!, uploads), { npcs: entries[0]!.npcs, backgrounds: {} });
  mkdirSync(join(dir, 'valid', 'npc'), { recursive: true });
  mkdirSync(join(dir, 'valid', 'bg'));
  writeFileSync(join(dir, 'valid', 'npc', '佐伯.png'), png);
  writeFileSync(join(dir, 'valid', 'npc', '佐伯_喜.png'), png);
  writeFileSync(join(dir, 'valid', 'npc', 'n1_怒.png'), png);
  writeFileSync(join(dir, 'valid', 'npc', '別人.png'), png);
  writeFileSync(join(dir, 'valid', 'bg', '書斎.png'), png);
  writeFileSync(join(dir, 'valid', 'bg', '偽物.png'), '画像ではない');
  const imageWarnings: string[] = [];
  const images = importScenarioImages(dir, entries[0]!, uploads, (message) => imageWarnings.push(message));
  assert.match(images.npcs[0]!.avatarUrl!, /^\/uploads\//);
  assert.deepEqual(Object.keys(images.npcs[0]!.expressions!), ['喜', '怒']);
  assert.deepEqual(Object.keys(images.backgrounds), ['書斎']);
  assert.equal(imageWarnings.length, 2);

  const item = toScenarioCatalogItem(entries[0]!);
  assert.deepEqual(Object.keys(item).sort(), ['bodyLength', 'id', 'licenseNote', 'mysteryCount', 'npcCount', 'summary', 'title']);
  const serialized = JSON.stringify(item);
  assert.equal(serialized.includes('秘密の本文'), false);
  assert.equal(serialized.includes('秘匿情報'), false);
});

test('scenario-convert: LLM_MODEL 未指定はエラー、指定時は接続設定を作る', () => {
  assert.throws(() => buildLlmConfigFromEnv({}), /LLM_MODEL/);
  const config = buildLlmConfigFromEnv({ LLM_MODEL: 'strata', LLM_URL: 'http://127.0.0.1:8080/v1' });
  assert.equal(config.model, 'strata');
  assert.equal(config.sampling.presence_penalty, 0);
});
