import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db.ts';
import { appendEvent, rebuildSessionState } from '../events.ts';
import { decryptSecret, encryptSecret, maskLast4 } from './crypto.ts';
import { dedupeDecisions } from './engine.ts';
import { validateGateDecision, type GateValidationContext } from './gate.ts';
import {
  detectSecretLeak,
  filterPcSegments,
  parseNarrationOutput,
  stripTtsTags,
} from './parser.ts';
import { formatRoundDirective, type PromptMember } from './prompt.ts';
import { executeNarrationTool, narrationToolDefs, searchRuleData } from './tools.ts';

function createSeededSession() {
  const db = openDatabase(':memory:');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO players (id, display_name, token_hash, created_at) VALUES (?, ?, ?, ?)').run(
    'p1',
    'Aさん',
    'h1',
    now,
  );
  const abilities = { 身体: 3, 器用: 4, 精神: 4, 五感: 5, 知力: 4, 魅力: 3, 社会: 2, 運勢: 4 };
  const skills = [{ skillId: 'konjo', level: 2 }, { skillId: 'kikimimi', level: 1 }];
  const emotions = { surface: '好奇心', back: '不安', roots: '孤独' };
  db.prepare(
    `INSERT INTO characters (id, owner_id, name, profile_json, abilities_json, skills_json, emotions_json, avatar_url, resonance_initial, status, echoes_json, created_at, updated_at)
     VALUES (?, ?, ?, '{}', ?, ?, ?, NULL, 1, 'active', '[]', ?, ?)`,
  ).run('c1', 'p1', '佐倉 遥', JSON.stringify(abilities), JSON.stringify(skills), JSON.stringify(emotions), now, now);
  db.prepare(
    `INSERT INTO sessions (id, title, scene_title, passphrase_hash, host_player_id, scenario_id, state, house_rules_json, quickstart, ai_config_json, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, 'playing', '{}', 0, '{}', ?)`,
  ).run('s1', '検証用', '書斎', 'pass', 'p1', now);
  db.prepare(
    `INSERT INTO session_members (session_id, player_id, character_id, role, ng_topics, joined_at)
     VALUES (?, ?, ?, 'pl', '', ?)`,
  ).run('s1', 'p1', 'c1', now);

  const member: PromptMember = {
    playerId: 'p1',
    displayName: 'Aさん',
    role: 'pl',
    ngTopics: '',
    character: {
      id: 'c1',
      name: '佐倉 遥',
      profile: {},
      abilities,
      skills,
      emotions,
      state: { hp: 13, maxHp: 13, mp: 8, maxMp: 8, resonanceLevel: 1, konjoLevel: 2, conditions: [] },
    },
  };
  return { db, member };
}

test('APIキー暗号化・復号・末尾4文字マスク', () => {
  const db = openDatabase(':memory:');
  const secret = 'sk-test-secret-123456';
  const enc = encryptSecret(db, secret);
  assert.notEqual(enc, secret);
  assert.equal(decryptSecret(db, enc), secret);
  assert.equal(maskLast4(secret), '3456');
  assert.equal(maskLast4('abc'), '***');
  assert.equal(maskLast4(''), '');
  assert.equal(encryptSecret(db, ''), '');
  db.close();
});

test('parseNarrationOutput・stripTtsTags・filterPcSegments・detectSecretLeak', () => {
  const strict = parseNarrationOutput('{"segments":[{"speaker":"narration","text":"風の音。"}]}');
  assert.equal(strict.parsedAsJson, true);
  assert.equal(strict.strict, true);
  assert.equal(strict.segments.length, 1);

  const fenced = parseNarrationOutput('説明\n```json\n{"segments":[{"speaker":"npc:管理人","expression":"驚","style":"小声で","text":"<whisper>誰だ</whisper>[笑い]"}]}\n```');
  assert.equal(fenced.parsedAsJson, true);
  assert.equal(fenced.strict, false);
  assert.equal(stripTtsTags(fenced.segments[0]!.text), '誰だ');

  const fallback = parseNarrationOutput('JSONではない生の描写テキスト');
  assert.equal(fallback.parsedAsJson, false);
  assert.equal(fallback.segments[0]?.speaker, 'narration');
  assert.equal(fallback.segments[0]?.text, 'JSONではない生の描写テキスト');

  const filtered = filterPcSegments(
    [
      { speaker: 'narration', text: '扉が開く。' },
      { speaker: 'npc:佐倉 遥', text: 'わっ！' },
      { speaker: 'npc:黒田', text: '待て。' },
      { speaker: 'npc:管理人', text: '入ってください。' },
    ],
    ['佐倉 遥', '黒田 誠'],
  );
  assert.equal(filtered.kept.length, 2);
  assert.equal(filtered.dropped.length, 2);

  const leaks = detectSecretLeak(
    [{ speaker: 'narration', text: '昔、水無瀬葵がここにいた。' }],
    ['担当刑事が追っていた少女「水無瀬葵」の記録。'],
    ['廃洋館を調査する。'],
  );
  assert.ok(leaks.includes('水無瀬葵'));

  const noLeak = detectSecretLeak(
    [{ speaker: 'narration', text: '廃洋館は静かだ。' }],
    ['秘密の鍵は「真鍮の鍵」。'],
    ['廃洋館を調査する。'],
  );
  assert.equal(noLeak.length, 0);
});

test('validateGateDecision は5種別を受け入れ、不正値を拒否する', () => {
  const ctx: GateValidationContext = {
    pcs: [
      { playerId: 'p1', characterId: 'c1', characterName: '佐倉 遥' },
      { playerId: 'p2', characterId: 'c2', characterName: '黒田 誠' },
    ],
    npcs: [{ id: 'n1', name: '管理人' }],
    customSkills: [],
  };

  assert.equal(validateGateDecision({ check: 'none' }, ctx).ok, true);

  const skillOk = validateGateDecision(
    { check: 'skill', character: '佐倉 遥', skills: ['聞き耳', '＊知覚'], dice_bonus: 5, required_successes: 2 },
    ctx,
  );
  assert.equal(skillOk.ok, true);
  if (skillOk.ok && skillOk.decision.check === 'skill') {
    assert.equal(skillOk.decision.diceBonus, 2);
    assert.equal(skillOk.decision.requiredSuccesses, 2);
  }

  const resOk = validateGateDecision(
    { check: 'resonance', targets: ['佐倉 遥', '黒田 誠'], strength: 5, increase: 1, emotion: '孤独（傷）' },
    ctx,
  );
  assert.equal(resOk.ok, true);

  const posOk = validateGateDecision(
    { check: 'possession', target: '黒田 誠', strength: 6, emotion: '恐怖' },
    ctx,
  );
  assert.equal(posOk.ok, true);

  const oppOk = validateGateDecision(
    {
      check: 'opposed',
      a: { name: '黒田 誠', skill: '＊格闘' },
      b: { name: '管理人', skill: '＊運動' },
      defender: 'b',
    },
    ctx,
  );
  assert.equal(oppOk.ok, true);

  // 不正値
  assert.equal(validateGateDecision({ check: 'unknown' }, ctx).ok, false);
  assert.equal(validateGateDecision({ check: 'skill', character: '未知', skills: ['聞き耳'] }, ctx).ok, false);
  assert.equal(validateGateDecision({ check: 'skill', character: '佐倉 遥', skills: ['存在しない技能'] }, ctx).ok, false);
  assert.equal(validateGateDecision({ check: 'resonance', targets: ['佐倉 遥'], strength: 15, increase: 1, emotion: '孤独' }, ctx).ok, false);
  assert.equal(validateGateDecision({ check: 'possession', target: '佐倉 遥', strength: 5, emotion: '存在しない感情' }, ctx).ok, false);
  assert.equal(
    validateGateDecision(
      { check: 'opposed', a: { name: '管理人', skill: '＊運動' }, b: { name: '影', skill: '＊運動' }, defender: 'b' },
      ctx,
    ).ok,
    false,
  );
});

test('dedupeDecisions は宣言者ごとに重複した共鳴判定とPC同士の対抗判定をまとめる', () => {
  const pc = (id: string) => ({ playerId: id, characterId: id, characterName: id });
  const side = (id: string) => ({ isPc: true, pc: pc(id), skillId: 'undo', skillName: '＊運動' });
  const resonance = (...ids: string[]) =>
    ({ check: 'resonance', targets: ids.map(pc), strength: 5, increase: 1, emotion: '孤独' }) as const;
  const skill = { check: 'skill', target: pc('a'), skillId: 'undo', skillName: '＊運動', diceBonus: 0, requiredSuccesses: 1 } as const;
  assert.deepEqual(
    dedupeDecisions([
      resonance('a', 'b'),
      resonance('b', 'c'),
      resonance('a'),
      { check: 'opposed', a: side('a'), b: side('b'), defender: 'b' },
      { check: 'opposed', a: side('b'), b: side('a'), defender: 'a' },
      skill,
    ]),
    [resonance('a', 'b'), resonance('c'), { check: 'opposed', a: side('a'), b: side('b'), defender: 'b' }, skill],
  );
});

test('executeNarrationTool はダメージ・回復・MP・状態・ラウンド・秘密・公開・記憶・検索・終了を処理する', () => {
  const { db, member } = createSeededSession();
  const baseCtx = {
    db,
    sessionId: 's1',
    aiTurnId: 't1',
    hostPlayerId: 'p1',
    members: [member],
    customSkills: [],
    scenarioBody: '書斎には古い日記がある。\n\n地下室には真鍮の鍵が隠されている。',
    publicHandout: '全員に届く導入メモ',
    scenes: [{ name: '書斎' }, { name: '地下室', note: '鍵を開けて降りたとき' }],
  };

  // 場面の切り替えは場面一覧にある場面だけ
  const changeScene = (scene: string) =>
    executeNarrationTool({ id: '0', name: 'change_scene', rawArguments: '{}', args: { scene } }, baseCtx).ok;
  assert.equal(changeScene('屋上'), false);
  assert.equal(changeScene('地下室'), true);
  assert.equal(rebuildSessionState(db, 's1').sceneTitle, '地下室');
  const sceneTool = (scenes: typeof baseCtx.scenes) => narrationToolDefs(scenes).find((t) => t.function.name === 'change_scene');
  assert.equal(sceneTool([]), undefined);
  assert.match(sceneTool(baseCtx.scenes)!.function.description ?? '', /地下室: 鍵を開けて降りたとき/);

  // 半分以上ダメージで気絶判定フラグが立つ
  const dmgHalf = executeNarrationTool(
    { id: '1', name: 'apply_damage', rawArguments: '{}', args: { character: '佐倉 遥', formula: '7', source: '落下' } },
    baseCtx,
  );
  assert.equal(dmgHalf.ok, true);
  assert.equal(dmgHalf.needsUnconsciousnessCheck, true);

  // HP0以下で〈根性〉持ちのため canUseKonjo=true
  const dmgZero = executeNarrationTool(
    { id: '2', name: 'apply_damage', rawArguments: '{}', args: { character: '佐倉 遥', formula: '10', source: '衝撃' } },
    baseCtx,
  );
  assert.equal(dmgZero.canUseKonjo, true);

  // 手当て回復
  const healed = executeNarrationTool(
    { id: '3', name: 'heal', rawArguments: '{}', args: { character: '佐倉 遥', kind: 'teate', successes: 2 } },
    baseCtx,
  );
  assert.equal(healed.ok, true);

  // 休息回復
  const rested = executeNarrationTool(
    { id: '4', name: 'heal', rawArguments: '{}', args: { character: '佐倉 遥', kind: 'rest', successes: 0 } },
    baseCtx,
  );
  assert.equal(rested.ok, true);

  // MP0以下で失神判定フラグ
  const mpRes = executeNarrationTool(
    { id: '5', name: 'change_mp', rawArguments: '{}', args: { character: '佐倉 遥', amount: -20, reason: '消耗' } },
    baseCtx,
  );
  assert.equal(mpRes.needsFaintCheck, true);

  // 状態付与・解除
  const condOn = executeNarrationTool(
    { id: '6', name: 'set_condition', rawArguments: '{}', args: { character: '佐倉 遥', condition: '気絶', on: true } },
    baseCtx,
  );
  assert.deepEqual(condOn.conditions, ['気絶']);

  // ラウンド開始・終了
  const roundStart = executeNarrationTool(
    { id: '7', name: 'start_round', rawArguments: '{}', args: { initiative_ability: '器用', end_condition: '脱出' } },
    baseCtx,
  );
  assert.equal(roundStart.ok, true);
  assert.equal(
    executeNarrationTool({ id: '7b', name: 'start_round', rawArguments: '{}', args: { initiative_ability: '器用' } }, baseCtx).ok,
    false,
  );
  const roundView = rebuildSessionState(db, 's1').round!;
  assert.match(formatRoundDirective(roundView), /終了条件: 脱出.*次の手番の「佐倉 遥」/);
  assert.match(formatRoundDirective({ ...roundView, currentId: null }), /敵やNPCの行動/);
  assert.equal(executeNarrationTool({ id: '8', name: 'end_round', rawArguments: '{}', args: {} }, baseCtx).ok, true);

  // 秘密・情報公開・記憶
  assert.equal(
    executeNarrationTool(
      { id: '9', name: 'send_secret', rawArguments: '{}', args: { player: '佐倉 遥', text: '裏のメモ' } },
      baseCtx,
    ).ok,
    true,
  );
  assert.equal(
    executeNarrationTool(
      { id: '10', name: 'reveal_handout', rawArguments: '{}', args: { id: 'h1', title: '手紙', text: '本文' } },
      baseCtx,
    ).ok,
    true,
  );
  assert.equal(
    executeNarrationTool(
      { id: '11', name: 'note_fact', rawArguments: '{}', args: { text: '鍵は地下室', kind: 'fact' } },
      baseCtx,
    ).ok,
    true,
  );

  // シナリオ検索・ルール検索・終了
  const foundSc = executeNarrationTool(
    { id: '12', name: 'search_scenario', rawArguments: '{}', args: { query: '真鍮' } },
    baseCtx,
  );
  assert.match(String(foundSc.result), /地下室/);
  assert.match(searchRuleData('聞き耳', []), /聞き耳/);
  assert.equal(
    executeNarrationTool(
      { id: '13', name: 'end_session', rawArguments: '{}', args: { outcome: '生還' } },
      baseCtx,
    ).ok,
    true,
  );

  // 公開前のダミーイベントを数えて確認
  appendEvent(db, 's1', 'chat', { kind: 'rp', text: '確認' });
  db.close();
});
