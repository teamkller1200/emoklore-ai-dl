import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCcfoliaPiece } from './ccfolia.ts';

test('ココフォリア駒 JSON の形式と禁止項目の除外', () => {
  const piece = buildCcfoliaPiece(
    {
      name: '芹沢 湊',
      profile: {
        occupation: 'フリーの記者',
        appearance: '黒コート',
        history: '十年前の出来事を追う',
      },
      abilities: {
        身体: 4,
        器用: 3,
        精神: 3,
        五感: 3,
        知力: 4,
        魅力: 3,
        社会: 5,
        運勢: 4,
      },
      skills: [
        { skillId: 'kikimimi', level: 2 },
        { skillId: 'senmon_chishiki', level: 1, specialty: '民俗学' },
        { skillId: 'kyomei', level: 2 },
      ],
      emotions: {
        surface: '好奇心',
        back: '孤独',
        roots: '正義',
      },
    },
    { externalUrl: 'https://example.test/characters/abc' },
  );

  assert.equal(piece.kind, 'character');
  assert.equal(piece.data.name, '芹沢 湊');
  assert.deepEqual(piece.data.status, [
    { label: 'HP', value: 14, max: 14 },
    { label: 'MP', value: 7, max: 7 },
    { label: '〈∞共鳴〉', value: 2, max: 10 },
  ]);
  assert.equal(piece.data.params.length, 7);
  assert.deepEqual(piece.data.params[0], { label: '身体', value: '4' });
  assert.equal(piece.data.externalUrl, 'https://example.test/characters/abc');
  assert.match(piece.data.memo, /職業: フリーの記者/);
  assert.match(piece.data.memo, /表［好奇心（欲望）］/);
  assert.match(piece.data.commands, /^2DM<=5 〈聞き耳〉/m);
  assert.match(piece.data.commands, /^1DM<=5 〈専門知識：民俗学〉/m);
  assert.match(piece.data.commands, /^1DM<=3 〈＊調査〉/m);
  assert.match(piece.data.commands, /^1DM<=2 〈＊手当て〉/m);
  assert.doesNotMatch(piece.data.commands, /〈∞共鳴〉/);
  assert.equal('iconUrl' in piece.data, false);
  assert.equal('initiative' in piece.data, false);
  assert.equal('x' in piece.data, false);
  assert.equal('y' in piece.data, false);
  assert.equal('active' in piece.data, false);
});
