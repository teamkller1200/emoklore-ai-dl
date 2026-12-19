import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeScenarioDraft } from './scenario-draft.ts';

test('normalizeScenarioDraft: 型の崩れと未知の感情名を取り除く', () => {
  const d = normalizeScenarioDraft(
    {
      title: ' 古い洋館 ',
      summary: 5,
      npcs: [{ name: '管理人', note: '無口' }, { name: '' }, 'x'],
      mysteries: [
        { name: '鏡の少女', emotion: '孤独', resonanceTable: ['a', 'b'] },
        { name: '感情不明', emotion: 'でたらめ' },
      ],
    },
    'file',
  );
  assert.equal(d.title, '古い洋館');
  assert.equal(d.summary, '');
  assert.deepEqual(d.npcs, [{ id: 'npc_1', name: '管理人', initial: '管', note: '無口' }]);
  assert.equal(d.mysteries.length, 1);
  assert.deepEqual(d.mysteries[0]?.resonanceTable, ['a', 'b', '', '', '', '']);
});

test('normalizeScenarioDraft: オブジェクトでない入力はファイル名のタイトルにする', () => {
  const d = normalizeScenarioDraft(['x'], 'file');
  assert.equal(d.title, 'file');
  assert.deepEqual(d.npcs, []);
});
