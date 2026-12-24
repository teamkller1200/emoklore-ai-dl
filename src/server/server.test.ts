import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createAppServer } from './app.ts';
import type { SessionEventRecord } from './events.ts';
import { exportSessionLog } from './export.ts';

interface JsonObj {
  [key: string]: unknown;
}

class WsClient {
  ws: WebSocket;
  queue: JsonObj[] = [];
  waiters: Array<(msg: JsonObj) => void> = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as JsonObj;
      const waiter = this.waiters.shift();
      if (waiter) waiter(msg);
      else this.queue.push(msg);
    });
  }

  async open(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((res, rej) => {
      this.ws.once('open', () => res());
      this.ws.once('error', (err) => rej(err));
    });
  }

  async next(predicate?: (msg: JsonObj) => boolean): Promise<JsonObj> {
    while (true) {
      let msg: JsonObj;
      if (this.queue.length > 0) {
        msg = this.queue.shift()!;
      } else {
        msg = await new Promise<JsonObj>((res, rej) => {
          const timer = setTimeout(() => rej(new Error('WSメッセージ待ちタイムアウト')), 4000);
          this.waiters.push((m) => {
            clearTimeout(timer);
            res(m);
          });
        });
      }
      if (!predicate || predicate(msg)) return msg;
    }
  }

  send(payload: JsonObj): void {
    this.ws.send(JSON.stringify(payload));
  }

  close(): void {
    this.ws.close();
  }
}

async function api(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let body: BodyInit | undefined;
  if (options.body instanceof Buffer) {
    body = new Uint8Array(options.body);
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body,
  });
  const text = await res.text();
  const isJson = res.headers.get('content-type')?.includes('application/json');
  return { status: res.status, data: isJson ? (JSON.parse(text) as JsonObj) : ({} as JsonObj), text };
}

test('HTTP + WebSocket + SQLite 結合テスト', async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), 'emoklore-test-'));
  const dbPath = join(tempDir, 'test.sqlite');
  const uploadsDir = join(tempDir, 'uploads');
  const scenarioCatalogDir = join(tempDir, 'scenarios');
  mkdirSync(scenarioCatalogDir, { recursive: true });
  writeFileSync(
    join(scenarioCatalogDir, 'test-scenario.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'test-scenario',
      title: 'テスト館',
      summary: 'テスト用',
      body: 'テスト本文',
      publicHandout: '全員用ハンドアウト',
      secretHandouts: {},
      npcs: [{ id: 'npc1', name: '管理人・佐伯', initial: '管' }],
      mysteries: [],
      customSkills: [],
      licenseNote: 'テスト用',
    }),
  );

  let app = createAppServer({ dbPath, uploadsDir, scenarioCatalogDir });
  await new Promise<void>((res) => app.server.listen(0, '127.0.0.1', () => res()));
  let port = (app.server.address() as AddressInfo).port;
  let baseUrl = `http://127.0.0.1:${port}`;
  let wsBase = `ws://127.0.0.1:${port}/ws`;

  t.after(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  // プレイヤー登録と認証
  const hostReg = await api(baseUrl, '/api/players', { method: 'POST', body: { displayName: 'ホスト' } });
  const pl1Reg = await api(baseUrl, '/api/players', { method: 'POST', body: { displayName: 'PL1' } });
  const pl2Reg = await api(baseUrl, '/api/players', { method: 'POST', body: { displayName: 'PL2' } });
  const specReg = await api(baseUrl, '/api/players', { method: 'POST', body: { displayName: '観戦' } });
  assert.equal(hostReg.status, 201);
  const hostToken = hostReg.data.token as string;
  const pl1Token = pl1Reg.data.token as string;
  const pl2Token = pl2Reg.data.token as string;
  const specToken = specReg.data.token as string;
  const pl1Id = (pl1Reg.data.player as JsonObj).id as string;
  const pl2Id = (pl2Reg.data.player as JsonObj).id as string;

  assert.equal((await api(baseUrl, '/api/characters')).status, 401);

  // 運勢ロールとアバターアップロード検証
  const luckRes = await api(baseUrl, '/api/characters/roll-luck', { method: 'POST', token: pl1Token });
  assert.equal(luckRes.status, 200);
  const luck = luckRes.data.value as number;
  assert.ok(luck >= 1 && luck <= 6);

  const validPng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  const badUpload = await api(baseUrl, '/api/uploads/avatar', {
    method: 'POST',
    token: pl1Token,
    headers: { 'Content-Type': 'image/svg+xml' },
    body: Buffer.from('<svg></svg>'),
  });
  assert.equal(badUpload.status, 400);

  const overUpload = await api(baseUrl, '/api/uploads/avatar', {
    method: 'POST',
    token: pl1Token,
    headers: { 'Content-Type': 'image/png' },
    body: Buffer.alloc(5 * 1024 * 1024 + 10, 0),
  });
  assert.ok(overUpload.status === 400 || overUpload.status === 413);

  const okUpload = await api(baseUrl, '/api/uploads/avatar', {
    method: 'POST',
    token: pl1Token,
    headers: { 'Content-Type': 'image/png' },
    body: validPng,
  });
  assert.equal(okUpload.status, 201);
  const avatarUrl = okUpload.data.url as string;
  assert.equal((await fetch(`${baseUrl}${avatarUrl}`)).status, 200);

  // キャラクター作成・複製・JSON書き出し・読み込み・ココフォリア・削除
  const charInput = {
    name: '芹沢 湊',
    profile: { age: '27', occupation: '記者' },
    abilities: { 身体: 4, 器用: 3, 精神: 3, 五感: 3, 知力: 4, 魅力: 3, 社会: 5, 運勢: luck },
    skills: [
      { skillId: 'kikimimi', level: 2 },
      { skillId: 'kensaku', level: 2 },
      { skillId: 'kyomei', level: 2 },
    ],
    emotions: { surface: '好奇心', back: '孤独', roots: '正義' },
    avatarUrl,
  };
  const created = await api(baseUrl, '/api/characters', { method: 'POST', token: pl1Token, body: charInput });
  assert.equal(created.status, 201);
  const char1Id = (created.data.character as JsonObj).id as string;

  const dup = await api(baseUrl, `/api/characters/${char1Id}/duplicate`, { method: 'POST', token: pl1Token });
  assert.equal(dup.status, 201);
  const dupId = (dup.data.character as JsonObj).id as string;

  const ccfolia = await api(baseUrl, `/api/characters/${char1Id}/ccfolia`, { token: pl1Token });
  assert.equal(ccfolia.status, 200);
  assert.equal(ccfolia.data.kind, 'character');

  const exportedChar = await api(baseUrl, `/api/characters/${char1Id}/export`, { token: pl1Token });
  const imported = await api(baseUrl, '/api/characters/import', {
    method: 'POST',
    token: pl2Token,
    body: { ...exportedChar.data, character: { ...(exportedChar.data.character as JsonObj), name: '水無瀬 灯' } },
  });
  assert.equal(imported.status, 201);
  const char2Id = (imported.data.character as JsonObj).id as string;

  const delDup = await api(baseUrl, `/api/characters/${dupId}`, { method: 'DELETE', token: pl1Token });
  assert.equal(delDup.status, 200);

  // ルーム作成・参加（誤合言葉拒否）
  const roomRes = await api(baseUrl, '/api/rooms', {
    method: 'POST',
    token: hostToken,
    body: {
      title: 'テスト館',
      sceneTitle: 'シーン1 ／ 玄関',
      passphrase: 'secret-word',
      scenarioId: 'test-scenario',
    },
  });
  assert.equal(roomRes.status, 201);
  const roomId = roomRes.data.roomId as string;

  const wrongJoin = await api(baseUrl, `/api/rooms/${roomId}/join`, {
    method: 'POST',
    token: pl1Token,
    body: { passphrase: 'wrong', characterId: char1Id },
  });
  assert.equal(wrongJoin.status, 403);

  assert.equal(
    (await api(baseUrl, `/api/rooms/${roomId}/join`, {
      method: 'POST',
      token: pl1Token,
      body: { passphrase: 'secret-word', characterId: char1Id, ngTopics: '虫' },
    })).status,
    200,
  );
  assert.equal(
    (await api(baseUrl, `/api/rooms/${roomId}/join`, {
      method: 'POST',
      token: pl2Token,
      body: { passphrase: 'secret-word', characterId: char2Id },
    })).status,
    200,
  );
  assert.equal(
    (await api(baseUrl, `/api/rooms/${roomId}/join`, {
      method: 'POST',
      token: specToken,
      body: { passphrase: 'secret-word', role: 'spectator' },
    })).status,
    200,
  );

  // 参加前の確認・退室・ルーム削除
  const joinBody = { passphrase: 'secret-word', role: 'spectator' };
  assert.equal((await api(baseUrl, `/api/rooms/${roomId}/join`, { method: 'POST', token: pl1Token, body: { passphrase: 'wrong', checkOnly: true } })).status, 403);
  const check = await api(baseUrl, `/api/rooms/${roomId}/join`, { method: 'POST', token: pl1Token, body: { passphrase: 'secret-word', checkOnly: true } });
  assert.equal(check.data.quickstart, false);
  assert.equal((await api(baseUrl, `/api/rooms/${roomId}/member`, { method: 'DELETE', token: hostToken })).status, 400);
  assert.equal((await api(baseUrl, `/api/rooms/${roomId}/member`, { method: 'DELETE', token: specToken })).status, 200);
  assert.equal((await api(baseUrl, `/api/rooms/${roomId}/state`, { token: specToken })).status, 403);
  assert.equal((await api(baseUrl, `/api/rooms/${roomId}/join`, { method: 'POST', token: specToken, body: joinBody })).status, 200);
  assert.equal((await api(baseUrl, `/api/rooms/${roomId}`, { method: 'DELETE', token: pl1Token })).status, 403);
  const tmpRoom = await api(baseUrl, '/api/rooms', { method: 'POST', token: hostToken, body: { title: '閉じる館', sceneTitle: 'x', passphrase: 'p', scenarioId: 'test-scenario' } });
  const tmpId = tmpRoom.data.roomId as string;
  assert.equal((await api(baseUrl, `/api/rooms/${tmpId}`, { method: 'DELETE', token: hostToken })).status, 200);
  assert.equal((await api(baseUrl, `/api/rooms/${tmpId}/state`, { token: hostToken })).status, 404);

  // セッション進行中はキャラ編集不可（409）
  const editBlocked = await api(baseUrl, `/api/characters/${char1Id}`, {
    method: 'PUT',
    token: pl1Token,
    body: { name: '変更不可' },
  });
  assert.equal(editBlocked.status, 409);

  // 秘密ハンドアウトと他PLシート項目の分離
  const pl2State = await api(baseUrl, `/api/rooms/${roomId}/state`, { token: pl2Token });
  assert.equal((pl2State.data.handouts as JsonObj).secret, null);
  const pl1InPl2 = (pl2State.data.members as JsonObj[]).find((m) => m.playerId === pl1Id)!;
  assert.equal('abilities' in (pl1InPl2.character as JsonObj), false);
  assert.equal(pl1InPl2.ngTopics, undefined);

  // WebSocket リアルタイム通信
  const hostWs = new WsClient(`${wsBase}?roomId=${roomId}&token=${hostToken}`);
  const pl1Ws = new WsClient(`${wsBase}?roomId=${roomId}&token=${pl1Token}`);
  const pl2Ws = new WsClient(`${wsBase}?roomId=${roomId}&token=${pl2Token}`);
  const specWs = new WsClient(`${wsBase}?roomId=${roomId}&token=${specToken}`);
  await Promise.all([hostWs.open(), pl1Ws.open(), pl2Ws.open(), specWs.open()]);
  await Promise.all([hostWs.next(), pl1Ws.next(), pl2Ws.next(), specWs.next()]);

  // 観戦者の発言は拒否
  specWs.send({ type: 'chat', kind: 'action', text: '割り込み' });
  const specErr = await specWs.next((m) => m.type === 'error');
  assert.match(String(specErr.message), /観戦者/);

  // 秘密メッセージは PL2 に見えない
  pl1Ws.send({ type: 'chat', kind: 'secret_to_dl', text: 'PL1からの秘密' });
  const hostGotSecret = await hostWs.next((m) => m.type === 'snapshot');
  const pl1GotSecret = await pl1Ws.next((m) => m.type === 'snapshot');
  const pl2GotSecret = await pl2Ws.next((m) => m.type === 'snapshot');
  assert.ok(((hostGotSecret.snapshot as JsonObj).events as JsonObj[]).some((e) => e.type === 'chat'));
  assert.ok(((pl1GotSecret.snapshot as JsonObj).events as JsonObj[]).some((e) => e.type === 'chat'));
  assert.equal(((pl2GotSecret.snapshot as JsonObj).events as JsonObj[]).some((e) => e.type === 'chat'), false);

  // 行動宣言カウントとDL描写
  pl1Ws.send({ type: 'chat', kind: 'action', text: '扉に耳を当てます' });
  const afterAction = await hostWs.next((m) => m.type === 'snapshot' && (m.snapshot as JsonObj).declarationCount === 1);
  assert.equal((afterAction.snapshot as JsonObj).declarationCount, 1);

  hostWs.send({
    type: 'dl_narration',
    sceneTitle: 'シーン2 ／ 廊下',
    segments: [{ speaker: 'narration', text: '冷たい風が吹き抜けた。<script>alert(1)</script>' }],
  });
  const afterNar = await pl1Ws.next(
    (m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).session as JsonObj).sceneTitle === 'シーン2 ／ 廊下',
  );
  assert.equal((afterNar.snapshot as JsonObj).declarationCount, 0);
  assert.equal(((afterNar.snapshot as JsonObj).session as JsonObj).sceneTitle, 'シーン2 ／ 廊下');
  const seqBeforeChecks = (afterNar.snapshot as JsonObj).lastSeq as number;

  // 技能判定依頼とPLロール
  hostWs.send({
    type: 'request_check',
    kind: 'skill',
    targetPlayerId: pl1Id,
    skillId: 'kikimimi',
    diceBonus: 1,
    reason: '扉の奥の音',
  });
  const reqSnap = await pl1Ws.next(
    (m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).pendingChecks as JsonObj[]).length === 1,
  );
  const pending1 = ((reqSnap.snapshot as JsonObj).pendingChecks as JsonObj[])[0]!;
  assert.equal(pending1.numDice, 3);
  assert.equal(pending1.threshold, 5);

  pl1Ws.send({ type: 'roll_check', checkId: pending1.checkId });
  const rolledSnap = await hostWs.next(
    (m) =>
      m.type === 'snapshot' &&
      ((m.snapshot as JsonObj).events as JsonObj[]).some(
        (e) => e.type === 'check_rolled' && (e.payload as JsonObj).checkId === pending1.checkId,
      ),
  );
  assert.equal(((rolledSnap.snapshot as JsonObj).pendingChecks as JsonObj[]).length, 0);

  // ホスト代理ロール（PL2の共鳴判定）
  hostWs.send({
    type: 'request_check',
    kind: 'resonance',
    targetPlayerId: pl2Id,
    strength: 10,
    increase: 2,
    emotion: '好奇心',
    reason: '怪異を目撃',
  });
  const resReqSnap = await hostWs.next(
    (m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).pendingChecks as JsonObj[]).length === 1,
  );
  const pendingRes = ((resReqSnap.snapshot as JsonObj).pendingChecks as JsonObj[])[0]!;
  hostWs.send({ type: 'roll_check', checkId: pendingRes.checkId });
  const resRolledSnap = await hostWs.next(
    (m) =>
      m.type === 'snapshot' &&
      ((m.snapshot as JsonObj).events as JsonObj[]).some(
        (e) => e.type === 'check_rolled' && (e.payload as JsonObj).checkId === pendingRes.checkId,
      ),
  );
  const pl2RollEv = ((resRolledSnap.snapshot as JsonObj).events as JsonObj[]).findLast((e) => e.type === 'check_rolled')!;
  assert.equal((pl2RollEv.payload as JsonObj).isProxy, true);

  // 数値の手修正（HPと共鳴）と匿名ストップ
  hostWs.send({
    type: 'adjust_stat',
    characterId: char1Id,
    changes: { hp: 9, resonanceLevel: 10 },
    reason: 'ダメージと共鳴テスト',
  });
  const adjSnap = await hostWs.next(
    (m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).events as JsonObj[]).some((e) => e.type === 'stat_adjusted'),
  );
  const pl1Member = ((adjSnap.snapshot as JsonObj).members as JsonObj[]).find((m) => m.playerId === pl1Id)!;
  const pl1StateAfterAdj = (pl1Member.character as JsonObj).state as JsonObj;
  assert.equal(pl1StateAfterAdj.hp, 9);
  assert.equal(pl1StateAfterAdj.resonanceLevel, 10);
  assert.ok((pl1StateAfterAdj.conditions as string[]).includes('逸脱'));

  pl1Ws.send({ type: 'stop_signal' });
  const stopSnap = await pl2Ws.next((m) => m.type === 'snapshot' && (m.snapshot as JsonObj).stopped === true);
  assert.equal((stopSnap.snapshot as JsonObj).stopped, true);
  const stopEv = ((stopSnap.snapshot as JsonObj).events as JsonObj[]).findLast((e) => e.type === 'stop_signal')!;
  assert.doesNotMatch(JSON.stringify(stopEv.payload), /PL1|芹沢/);

  // 巻き戻しで判定と数値修正が取り消される
  hostWs.send({ type: 'rewind', targetSeq: seqBeforeChecks });
  const rewSnap = await hostWs.next(
    (m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).lastSeq as number) === seqBeforeChecks,
  );
  const pl1AfterRew = ((rewSnap.snapshot as JsonObj).members as JsonObj[]).find((m) => m.playerId === pl1Id)!;
  const rewState = (pl1AfterRew.character as JsonObj).state as JsonObj;
  assert.equal(rewState.hp, 14);
  assert.equal(rewState.resonanceLevel, 2);
  assert.deepEqual(rewState.conditions, []);
  assert.equal((rewSnap.snapshot as JsonObj).stopped, false);

  // ログ書き出し（秘密あり・なし、HTMLエスケープ）
  const htmlExport = await api(baseUrl, `/api/rooms/${roomId}/export?format=html&includeSecrets=0`, { token: hostToken });
  assert.equal(htmlExport.status, 200);
  assert.match(htmlExport.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(htmlExport.text, /<p class="kind-action">[^<]*扉に耳を当てます<\/p>/);
  assert.doesNotMatch(htmlExport.text, /PL1からの秘密/);

  const pl2SecretExport = await api(baseUrl, `/api/rooms/${roomId}/export?format=txt&includeSecrets=1`, { token: pl2Token });
  assert.doesNotMatch(pl2SecretExport.text, /PL1からの秘密/);

  // ブラウザ引き継ぎ（handover -> claim）
  const handover = await api(baseUrl, `/api/rooms/${roomId}/handover`, {
    method: 'POST',
    token: hostToken,
    body: { targetPlayerId: pl1Id },
  });
  assert.equal(handover.status, 201);
  const claim = await api(baseUrl, '/api/handover/claim', {
    method: 'POST',
    body: { code: handover.data.code },
  });
  assert.equal(claim.status, 200);
  const newPl1Token = claim.data.token as string;
  assert.notEqual(newPl1Token, pl1Token);
  assert.equal((await api(baseUrl, '/api/me', { token: pl1Token })).status, 401);
  assert.equal((await api(baseUrl, '/api/me', { token: newPl1Token })).status, 200);

  hostWs.close();
  pl1Ws.close();
  pl2Ws.close();
  specWs.close();

  // サーバー再起動後も SQLite から復元される
  await app.close();
  app = createAppServer({ dbPath, uploadsDir, scenarioCatalogDir });
  await new Promise<void>((res) => app.server.listen(0, '127.0.0.1', () => res()));
  port = (app.server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}/ws`;

  const restored = await api(baseUrl, `/api/rooms/${roomId}/state`, { token: hostToken });
  assert.equal(restored.status, 200);
  assert.equal(((restored.data.session as JsonObj).sceneTitle), 'シーン2 ／ 廊下');
  assert.equal((restored.data.events as JsonObj[]).length > 0, true);
});

test('exportSessionLog applies message kind classes in HTML and keeps TXT plain', () => {
  const mk = (
    seq: number,
    type: string,
    payload: Record<string, unknown>,
    visibleTo: string | null = null,
  ): SessionEventRecord => ({
    id: `ev-${seq}`,
    sessionId: 's1',
    seq,
    type,
    payload,
    visibleTo,
    createdAt: '2026-12-19T00:00:00.000Z',
  });

  const events: SessionEventRecord[] = [
    mk(1, 'chat', { characterName: '水無瀬 灯', kind: 'rp', text: '「こちらへ」' }),
    mk(2, 'chat', { characterName: '水無瀬 灯', kind: 'action', text: '鍵穴をのぞく' }),
    mk(3, 'chat', { characterName: '水無瀬 灯', kind: 'rule_question', text: '共鳴判定の目標値は？' }),
    mk(4, 'chat', { characterName: '水無瀬 灯', kind: 'secret_to_dl', text: '懐中電灯を隠す' }, 'pl1'),
    mk(5, 'dl_secret', { targetPlayerName: '水無瀬 灯', text: '足音が一つ多い' }, 'pl1'),
    mk(6, 'chat', { characterName: '水無瀬 灯', kind: 'unknown', text: '未知種別はRP扱い' }),
  ];

  const htmlAll = exportSessionLog('色分け確認', events, 'html', true);
  assert.match(htmlAll, /\.kind-rp\{color:#ededed\}/);
  assert.match(htmlAll, /\.kind-action\{color:#f3ce84\}/);
  assert.match(htmlAll, /\.kind-rule_question\{color:#9cd0ee\}/);
  assert.match(htmlAll, /\.kind-secret_to_dl\{color:#e2b6f5\}/);
  assert.match(htmlAll, /<p class="kind-rp">水無瀬 灯（RP）: 「こちらへ」<\/p>/);
  assert.match(htmlAll, /<p class="kind-action">水無瀬 灯（行動宣言）: 鍵穴をのぞく<\/p>/);
  assert.match(htmlAll, /<p class="kind-rule_question">水無瀬 灯（ルール質問）: 共鳴判定の目標値は？<\/p>/);
  assert.match(htmlAll, /<p class="kind-secret_to_dl">\[秘密\] 水無瀬 灯（DLへ秘密）: 懐中電灯を隠す<\/p>/);
  assert.match(htmlAll, /<p class="kind-secret_to_dl">\[秘密\] DL -&gt; 水無瀬 灯: 足音が一つ多い<\/p>/);
  assert.match(htmlAll, /<p class="kind-rp">水無瀬 灯（RP）: 未知種別はRP扱い<\/p>/);

  const htmlPublic = exportSessionLog('色分け確認', events, 'html', false);
  assert.doesNotMatch(htmlPublic, /懐中電灯を隠す/);
  assert.doesNotMatch(htmlPublic, /足音が一つ多い/);

  const txtAll = exportSessionLog('色分け確認', events, 'txt', true);
  assert.doesNotMatch(txtAll, /class="/);
  assert.match(txtAll, /水無瀬 灯（RP）: 「こちらへ」/);
  assert.match(txtAll, /水無瀬 灯（行動宣言）: 鍵穴をのぞく/);
  assert.match(txtAll, /水無瀬 灯（ルール質問）: 共鳴判定の目標値は？/);
  assert.match(txtAll, /\[秘密\] 水無瀬 灯（DLへ秘密）: 懐中電灯を隠す/);
  assert.match(txtAll, /\[秘密\] DL -> 水無瀬 灯: 足音が一つ多い/);
});
