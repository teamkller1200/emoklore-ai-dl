import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db.ts';
import { appendEvent, getActiveEvents, rebuildSessionState } from '../events.ts';
import { decryptSecret, encryptSecret, maskLast4 } from './crypto.ts';
import { dedupeDecisions } from './engine.ts';
import { advanceGauge, parseGauge, parseMoves, validateGateDecision, type GateValidationContext } from './gate.ts';
import {
  detectSecretLeak,
  filterPcSegments,
  findForeign,
  findRepeats,
  listResonanceMarks,
  parseNarrationOutput,
  stripTtsTags,
  takeResonanceMark,
} from './parser.ts';
import { formatGaugeDirective, formatRoundDirective, type PromptMember } from './prompt.ts';
import { executeNarrationTool, searchRuleData } from './tools.ts';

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

test('findRepeats: 直近の描写の写しを見つけ、同じ文だけを除く', () => {
  const past = ['【DL】石像の腕がゆっくりと持ち上がり、床に長い影が伸びる。 番人「なんだと！？ 石像の足が動かないではないか！」 紙の帯が足首に絡みつき、石の表面に細かなひびが走る。'];
  const copied = [
    { speaker: 'narration', text: '扉が開いた。石像の腕がゆっくりと持ち上がり、床に長い影が伸びる。\n\n紙の帯が足首に絡みつき、石の表面に細かなひびが走る。' },
    { speaker: 'npc:番人', text: '「なんだと！？ 石像の足が動かないではないか！」' },
  ];
  assert.deepEqual(findRepeats(copied, past), {
    repeated: true,
    rest: [{ speaker: 'narration', text: '扉が開いた。' }, { speaker: 'npc:番人', text: '「なんだと！？」' }],
  });
  assert.equal(findRepeats(copied, []).repeated, false);
  // 除いた文にかぎかっこの片方があっても、残った文のかっこは対になる
  const quoted = { speaker: 'npc:番人', text: `「${copied[0]!.text.slice(6)}下がれ！」` };
  assert.deepEqual(findRepeats([quoted], past).rest, [{ speaker: 'npc:番人', text: '下がれ！' }]);
  // 決まり文句が1つ重なるだけなら、くり返しとして扱わない
  const fresh = [copied[1]!, { speaker: 'narration', text: '天井の板が外れ、縄ばしごが目の前まで降りてきた。上から誰かが手招きをしている。' }];
  assert.deepEqual(findRepeats(fresh, past), { repeated: false, rest: fresh });
  // 写しが半分未満でも、40文字以上あれば除く
  const long = { speaker: 'narration', text: '天井の板が外れ、縄ばしごが目の前まで降りてきた。上から誰かが手招きをしている。足元では水が少しずつ増え、靴の先を濡らし始めた。' };
  assert.deepEqual(findRepeats([{ speaker: 'narration', text: copied[0]!.text.slice(6) }, long], past), { repeated: false, rest: [long] });
});

test('findForeign: 日本語の文に混ざった外国語だけを見つける', () => {
  assert.deepEqual(findForeign('紙の帯が石像を towards して、STONE が砕けた。', ''), ['towards', 'STONE']);
  assert.deepEqual(findForeign('前足で轻く押した。待機或者是し従だ。伏せ던クマ。', ''), ['轻', '或者', '던']);
  // 略語、シナリオやPLの発言に出た語、日本語の漢字と記号は外国語として扱わない
  assert.deepEqual(findForeign('HPが2減った。「hello」と彼が言う。那覇の海で、來客を頬杖で待つ……★①〜', 'Hello, world'), []);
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

  // 壊れたJSONからも区切りを拾う（実機で出た崩れ方: かっこの不足、かっこの余り、語のくり返しによる途切れ）
  const lines = '{"segments":[{"speaker":"narration","text":"風の音。"},{"speaker":"npc:管理人","expression":"驚","text":"\\"誰\\"だ。"';
  const salvaged = [
    { speaker: 'narration', text: '風の音。' },
    { speaker: 'npc:管理人', expression: '驚', text: '"誰"だ。' },
  ];
  assert.deepEqual(parseNarrationOutput(`${lines}]}`).segments, salvaged);
  assert.deepEqual(parseNarrationOutput(`${lines}}}]}`).segments, salvaged);
  assert.deepEqual(parseNarrationOutput(`${lines.slice(0, -1)}being being be`).segments, salvaged);
  assert.equal(parseNarrationOutput(`${lines}]}`).parsedAsJson, false);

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

  const givenName = [{ speaker: 'npc:佐伯', text: '……葵は、安らげる。' }];
  assert.deepEqual(detectSecretLeak(givenName, ['少女の名は「水無瀬 葵」。'], []), ['葵']);
  assert.deepEqual(detectSecretLeak(givenName, ['少女の名は「水無瀬 葵」。'], ['【黒田 誠】葵という子を捜していた']), []);

  const noLeak = detectSecretLeak(
    [{ speaker: 'narration', text: '廃洋館は静かだ。' }],
    ['秘密の鍵は「真鍮の鍵」。'],
    ['廃洋館を調査する。'],
  );
  assert.equal(noLeak.length, 0);
});

test('parseMoves は存在するPCと場面一覧にある名前だけを返す', () => {
  const scenes = [{ name: '書斎' }, { name: 'ガレージ' }];
  const pcs = [
    { playerId: 'p1', characterId: 'c1', characterName: '佐倉 遥' },
    { playerId: 'p2', characterId: 'c2', characterName: '黒田 誠' },
  ];
  const parse = (raw: unknown) => Object.fromEntries(parseMoves(raw, scenes, pcs));
  assert.deepEqual(parse({ move: { pcs: ['遥', '黒田 誠', '管理人', 3], to: '書斎' } }), { c1: '書斎', c2: '書斎' });
  assert.deepEqual(parse({ move: { pcs: ['佐倉 遥'], to: '屋上' } }), {});
  assert.deepEqual(parse({ move: null }), {});
  const locked = { pcs: ['佐倉 遥'], to: '書斎', after_check: true };
  assert.deepEqual(parse({ move: locked, check: 'skill' }), {});
  assert.deepEqual(parse({ move: locked, check: 'none' }), { c1: '書斎' });
  // 同じ姓のPCがいるときは、姓だけの答えを使わない
  const siblings = [...pcs, { playerId: 'p3', characterId: 'c3', characterName: '佐倉 蓮' }];
  assert.deepEqual(Object.fromEntries(parseMoves({ move: { pcs: ['佐倉', '蓮'], to: '書斎' } }, scenes, siblings)), { c3: '書斎' });
  assert.deepEqual(parse({ scenes: { '佐倉 遥': ' 書斎 ', 黒田: 'ガレージ'.normalize('NFD') } }), { c1: '書斎', c2: 'ガレージ' });
  assert.deepEqual(parse({ scenes: { '佐倉 遥': '屋上', 管理人: '書斎', '黒田 誠': 3 } }), {});
  for (const raw of [null, {}, { scenes: '書斎' }, { scenes: null }]) assert.deepEqual(parse(raw), {});
});

test('判定を重ねる数値は、判定のたびに進み、目標に届いたあとの最初の描写にだけ指示を出す', () => {
  const answer = (over: object = {}) => ({ gauge: { name: '影の共鳴レベル', start: 1, goal: 10, base: '1D3', plus_successes: true, needs_success: false, ...over } });
  const rng = () => 2;
  const start = parseGauge(answer(), [])!;
  const failed = advanceGauge(start, [0], rng);
  assert.deepEqual([failed.before, failed.after, failed.reached], [1, 3, false]); // 失敗しても怪異の分は進む
  assert.equal(advanceGauge(start, [-1], rng).after, 2);
  assert.equal(advanceGauge(parseGauge(answer({ base: '0' }), [])!, [-1], rng).after, 1); // 減らない
  assert.equal(advanceGauge(parseGauge(answer({ needs_success: true }), [])!, [0], rng).after, 1);
  // 続きの答えは、名前や開始値が違っても、いまの値から数える
  assert.equal(parseGauge(answer({ name: '怪異の共鳴レベル' }), [failed])!.after, 3);
  const reached = advanceGauge(failed, [2, 4], rng);
  assert.deepEqual([reached.after, reached.reached], [10, true]);
  assert.equal(parseGauge(answer(), [reached]), null); // 達成後に数え直さない
  for (const bad of [null, { gauge: null }, answer({ base: '9D9*9' }), answer({ goal: 0 }), answer({ name: '' }), answer({ base: '0', plus_successes: false })]) {
    assert.equal(parseGauge(bad, []), null);
  }

  const { db } = createSeededSession();
  const directive = () => formatGaugeDirective(getActiveEvents(db, 's1'));
  assert.equal(directive(), '');
  appendEvent(db, 's1', 'gauge_changed', { ...failed });
  assert.match(directive(), /3\/10/);
  appendEvent(db, 's1', 'gauge_changed', { ...reached });
  assert.match(directive(), /10に届き/);
  appendEvent(db, 's1', 'dl_narration', { segments: [] });
  assert.equal(directive(), '');
});

test('scene_changed は指定したPCだけを動かし、指定がなければ全員を動かす', () => {
  const { db } = createSeededSession();
  const scenes = () => rebuildSessionState(db, 's1').charScenes;
  assert.deepEqual(scenes(), { c1: '書斎' });
  appendEvent(db, 's1', 'scene_changed', { sceneTitle: '地下室', characterIds: ['c2'] });
  assert.equal(scenes().c1, '書斎');
  assert.equal(rebuildSessionState(db, 's1').sceneTitle, '地下室');
  appendEvent(db, 's1', 'scene_changed', { sceneTitle: '玄関' });
  assert.equal(scenes().c1, '玄関');
  db.close();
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

test('takeResonanceMark は書き写された共鳴判定の行を除き、強度と感情を読む', () => {
  const n = (text: string) => ({ speaker: 'narration', text });
  const npc = { speaker: 'npc:少女', text: '大丈夫？' };
  for (const line of [
    '★共鳴判定(強度4+@／上昇1) ∞共鳴感情：恐怖(情念)、孤独(傷)',
    '★共鳴判定が発生する。強度4+@／上昇1 ∞共鳴感情：恐怖(情念)、孤独(傷)',
    '共鳴判定（強度：４／上昇１）感情: 恐怖、孤独',
  ]) {
    const r = takeResonanceMark([n('骨を拾った。'), n(`冷たい。\n${line}`), npc]);
    assert.deepEqual([r.mark?.strength, r.mark?.increase, r.mark?.emotions], [4, 1, ['恐怖', '孤独']]);
    assert.deepEqual(r.before, [n('骨を拾った。'), n('冷たい。')]);
    assert.deepEqual(r.rest, [n('骨を拾った。'), n('冷たい。'), npc]);
  }
  const plain = [n('共鳴判定の直後、胸の奥が熱くなる。'), npc];
  assert.deepEqual(takeResonanceMark(plain), { mark: null, before: plain, rest: plain });
});

test('listResonanceMarks はシナリオ本文の共鳴判定の指定だけを、直前の文と一緒に返す', () => {
  const marks = listResonanceMarks('紙の像がある。\n共鳴判定（強度 6/ 上昇 1）共鳴感情：好奇心（欲望）\n共鳴判定終了後\n像が動く。\n★共鳴判定(強度4／上昇1)\n感情：孤独(傷)\n共鳴判定（強度3）\n感情の指定なし');
  assert.deepEqual(marks.map((m) => [m.mark.strength, m.mark.emotions]), [[6, ['好奇心']], [4, ['孤独']]]);
  assert.equal(marks[0]!.context, '紙の像がある。');
});

test('gateの dice は個数と面の数を検証し、振る前の移動先を無視する', () => {
  const pcs = [{ playerId: 'p1', characterId: 'c1', characterName: '佐倉 遥' }];
  const raw = { check: 'dice', character: '佐倉 遥', count: 1, sides: 6, move: { pcs: ['佐倉 遥'], to: '森', after_check: false } };
  const ctx: GateValidationContext = { pcs, npcs: [], customSkills: [] };
  assert.deepEqual(validateGateDecision(raw, ctx), { ok: true, decision: { check: 'dice', target: pcs[0], count: 1, sides: 6 } });
  assert.equal(parseMoves(raw, [{ name: '森' }], pcs).size, 0);
  for (const bad of [{ count: 0 }, { count: 11 }, { sides: 1 }, { sides: 'x' }, { character: 'だれか' }]) {
    assert.equal(validateGateDecision({ ...raw, ...bad }, ctx).ok, false);
  }
  const dice = { check: 'dice', target: pcs[0]!, count: 1, sides: 6 } as const;
  assert.deepEqual(dedupeDecisions([dice, dice]), [dice]);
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
  };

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
