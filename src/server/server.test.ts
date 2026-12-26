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
      npcs: [{ id: 'npc1', name: '管理人・佐伯', initial: '管', note: '真相メモ' }],
      scenes: [{ name: 'シーン1 玄関', note: '開始時' }, { name: 'シーン2 廊下', note: '玄関を出たとき' }],
      mysteries: [{ id: 'm1', name: '怪', emotion: '恐怖', resonanceTable: ['共鳴表の中身', '2', '3', '4', '5', '6'] }],
      customSkills: [],
      licenseNote: 'テスト用',
    }),
  );

  const imagePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  for (const [sub, name] of [['npc', 'npc1'], ['bg', 'シーン2 廊下']] as const) {
    mkdirSync(join(scenarioCatalogDir, 'test-scenario', sub), { recursive: true });
    writeFileSync(join(scenarioCatalogDir, 'test-scenario', sub, `${name}.png`), imagePng);
  }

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
      passphrase: 'secret-word',
      scenarioId: 'test-scenario',
    },
  });
  assert.equal(roomRes.status, 201);
  const roomId = roomRes.data.roomId as string;
  const firstState = roomRes.data.state as JsonObj;
  assert.equal((firstState.session as JsonObj).backgroundUrl, null);
  assert.equal((firstState.session as JsonObj).sceneTitle, 'シーン1 玄関');
  assert.equal((await fetch(`${baseUrl}${(firstState.npcs as JsonObj[])[0]!.avatarUrl as string}`)).status, 200);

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

  assert.equal((await api(baseUrl, `/api/rooms/${roomId}/join`, { method: 'POST', token: pl1Token, body: { checkOnly: true } })).status, 403);
  app.db.prepare("UPDATE sessions SET state = 'playing' WHERE id = ?").run(roomId);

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
    sceneTitle: 'シーン2 廊下',
    segments: [
      { speaker: 'narration', text: '冷たい風が吹き抜けた。<script>alert(1)</script>' },
      { speaker: 'npc:管理人・佐伯', text: '「お待ちしていました」' },
    ],
  });
  const afterNar = await pl1Ws.next(
    (m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).session as JsonObj).sceneTitle === 'シーン2 廊下',
  );
  assert.equal((afterNar.snapshot as JsonObj).declarationCount, 0);
  assert.equal(((afterNar.snapshot as JsonObj).session as JsonObj).sceneTitle, 'シーン2 廊下');
  assert.match(String(((afterNar.snapshot as JsonObj).session as JsonObj).backgroundUrl), /^\/uploads\//);

  // 設定メモ、共鳴表、場面の一覧はホストにだけ届く
  const stateText = async (token: string) => (await api(baseUrl, `/api/rooms/${roomId}/state`, { token })).text;
  const [hostText, plText, specText] = await Promise.all([hostToken, pl1Token, specToken].map(stateText));
  for (const secret of ['真相メモ', '共鳴表の中身', 'sceneNames']) {
    assert.ok(hostText!.includes(secret));
    assert.equal(plText!.includes(secret), false);
    assert.equal(specText!.includes(secret), false);
  }
  // NPCは話すまでPLに届かない
  const npcNames = (snapshot: unknown) => ((snapshot as JsonObj).npcs as JsonObj[]).map((n) => n.name);
  assert.deepEqual(npcNames(afterAction.snapshot), ['管理人・佐伯']);
  assert.deepEqual(npcNames(pl2State.data), []);
  assert.deepEqual(npcNames(afterNar.snapshot), ['管理人・佐伯']);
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
  assert.equal(((restored.data.session as JsonObj).sceneTitle), 'シーン2 廊下');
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

test('合言葉なしのルーム、セッション開始、残響効果、ロスト', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'emoklore-echo-'));
  const scenarioCatalogDir = join(dir, 'scenarios');
  mkdirSync(scenarioCatalogDir, { recursive: true });
  writeFileSync(
    join(scenarioCatalogDir, 's.json'),
    JSON.stringify({
      schemaVersion: 1, id: 's', title: '架空の灯台', summary: '', body: '本文', publicHandout: '', secretHandouts: {},
      npcs: [], mysteries: [], customSkills: [], licenseNote: '',
    }),
  );
  const app = createAppServer({ dbPath: join(dir, 't.sqlite'), uploadsDir: join(dir, 'uploads'), scenarioCatalogDir });
  await new Promise<void>((res) => app.server.listen(0, '127.0.0.1', () => res()));
  const port = (app.server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const register = async (displayName: string) => {
    const res = await api(baseUrl, '/api/players', { method: 'POST', body: { displayName } });
    return { token: res.data.token as string, id: (res.data.player as JsonObj).id as string };
  };
  const host = await register('ホスト');
  const pl = await register('PL');
  const echo = (scenarioName: string) => ({ scenarioName, emotion: '孤独', used: false });
  const created = await api(baseUrl, '/api/characters/import', {
    method: 'POST',
    token: pl.token,
    body: {
      character: {
        name: '佐倉 遥',
        abilities: { 身体: 3, 器用: 4, 精神: 4, 五感: 5, 知力: 4, 魅力: 3, 社会: 2, 運勢: 4 },
        skills: [{ skillId: 'kikimimi', level: 1 }, { skillId: 'kyomei', level: 2 }],
        emotions: { surface: '好奇心', back: '不安', roots: '孤独' },
        echoes: [echo('一'), echo('二'), echo('三')],
      },
    },
  });
  const char = created.data.character as JsonObj;
  const charId = char.id as string;
  const echoIds = (char.echoes as JsonObj[]).map((e) => e.id);

  const room = await api(baseUrl, '/api/rooms', { method: 'POST', token: host.token, body: { title: '合言葉なし', scenarioId: 's' } });
  assert.equal(room.status, 201);
  const roomId = room.data.roomId as string;
  assert.equal((await api(baseUrl, `/api/rooms/${roomId}/join`, { method: 'POST', token: pl.token, body: { characterId: charId } })).status, 200);

  const hostWs = new WsClient(`ws://127.0.0.1:${port}/ws?roomId=${roomId}&token=${host.token}`);
  const plWs = new WsClient(`ws://127.0.0.1:${port}/ws?roomId=${roomId}&token=${pl.token}`);
  await Promise.all([hostWs.open(), plWs.open()]);
  await Promise.all([hostWs.next(), plWs.next()]);

  // 操作の結果をPL側で受け取る。エラーは操作した側だけに届く
  const act = async (ws: WsClient, msg: JsonObj): Promise<JsonObj> => {
    ws.send(msg);
    const got = (await plWs.next((m) => m.type === 'snapshot')).snapshot as JsonObj;
    return got;
  };
  const fail = async (ws: WsClient, msg: JsonObj, re: RegExp) => {
    ws.send(msg);
    assert.match(String((await ws.next((m) => m.type === 'error')).message), re);
  };
  const self = (snap: JsonObj) => (snap.members as JsonObj[]).find((m) => m.playerId === pl.id)!.character as JsonObj;
  const usedIds = (snap: JsonObj) => (self(snap).echoes as JsonObj[]).filter((e) => e.used).map((e) => e.id);
  const lastRoll = (snap: JsonObj) => (snap.events as JsonObj[]).findLast((e) => e.type === 'check_rolled')!.payload as JsonObj;
  const pendings = (snap: JsonObj) => snap.pendingChecks as JsonObj[];

  // 開始前はルール質問だけ送れる
  await fail(plWs, { type: 'chat', kind: 'action', text: '扉を開ける' }, /開始前/);
  await act(plWs, { type: 'chat', kind: 'rule_question', text: '判定とは？' });
  await fail(plWs, { type: 'start_session' }, /ホスト/);
  const started = await act(hostWs, { type: 'start_session' });
  assert.equal((started.session as JsonObj).state, 'playing');
  await fail(hostWs, { type: 'start_session' }, /すでに/);
  const startSeq = started.lastSeq as number;

  // ハーモニーは本人だけが使え、選んだ残響が消費される
  const requested = await act(hostWs, { type: 'request_check', kind: 'skill', targetPlayerId: pl.id, skillId: 'kikimimi' });
  const checkId = pendings(requested)[0]!.checkId as string;
  await fail(hostWs, { type: 'roll_check', checkId, useHarmony: true }, /本人/);
  const rolled = await act(plWs, { type: 'roll_check', checkId, useHarmony: true, echoId: echoIds[1] });
  assert.deepEqual(usedIds(rolled), [echoIds[1]]);
  assert.equal((lastRoll(rolled).result as JsonObj).numDice, 3);
  assert.equal((rolled.pendingEchoes as JsonObj[]).length, 1);

  // エコーで判定待ちに戻り、振り直しでもハーモニーのダイスが残る
  await fail(hostWs, { type: 'use_echo', checkId }, /本人/);
  const undone = await act(plWs, { type: 'use_echo', checkId });
  assert.equal(pendings(undone).length, 1);
  assert.equal((undone.events as JsonObj[]).some((e) => e.type === 'check_rolled'), false);
  const rerolled = await act(plWs, { type: 'roll_check', checkId });
  assert.equal((lastRoll(rerolled).result as JsonObj).numDice, 3);
  assert.deepEqual(usedIds(rerolled), [echoIds[0], echoIds[1]]);
  assert.equal(((await act(plWs, { type: 'decline_echo', checkId })).pendingEchoes as JsonObj[]).length, 0);
  await fail(plWs, { type: 'use_echo', checkId }, /直後/);

  // エコーより前まで巻き戻すと、元の判定結果が戻り、エコーの分だけ未使用に戻る
  const rewound = await act(hostWs, { type: 'rewind', targetSeq: rolled.lastSeq });
  assert.deepEqual(lastRoll(rewound), lastRoll(rolled));
  assert.deepEqual(usedIds(rewound), [echoIds[1]]);
  await act(plWs, { type: 'decline_echo', checkId });

  // ノイズゲートで逸脱が解ける
  await act(hostWs, { type: 'adjust_stat', characterId: charId, changes: { resonanceLevel: 10 } });
  const gated = self(await act(plWs, { type: 'use_noise_gate' })).state as JsonObj;
  assert.ok((gated.resonanceLevel as number) >= 7 && (gated.resonanceLevel as number) <= 9);
  assert.deepEqual(gated.conditions, []);
  await act(plWs, { type: 'use_noise_gate' });
  await fail(plWs, { type: 'use_noise_gate' }, /未使用/);

  // 憑依判定をエコーで振り直すと、続けて出た抵抗判定の依頼と共鳴レベルの上昇も取り消される
  app.db.prepare('UPDATE characters SET echoes_json = ? WHERE id = ?').run(JSON.stringify([{ id: 'p', ...echo('四') }]), charId);
  await act(hostWs, { type: 'adjust_stat', characterId: charId, changes: { resonanceLevel: 9 } });
  let snap = await act(hostWs, { type: 'request_check', kind: 'possession', targetPlayerId: pl.id, strength: 9, emotion: '孤独' });
  const posId = pendings(snap)[0]!.checkId as string;
  await act(plWs, { type: 'roll_check', checkId: posId });
  snap = await act(plWs, { type: 'use_echo', checkId: posId });
  assert.deepEqual(pendings(snap).map((c) => c.checkId), [posId]);
  assert.equal((self(snap).state as JsonObj).resonanceLevel, 9);

  // 最初まで巻き戻すと、開始前の状態へ戻る
  snap = await act(hostWs, { type: 'rewind', targetSeq: startSeq - 1 });
  assert.equal((snap.session as JsonObj).state, 'prep');
  await act(hostWs, { type: 'start_session' });

  // ラウンド進行: 手番のPCだけが行動でき、描写のあとに次のラウンドへ進む
  const roundOf = (s: JsonObj) => s.round as { currentId: string | null; state: { round: number; participants: JsonObj[] } } | null;
  await fail(plWs, { type: 'start_round', ability: '身体' }, /ホスト/);
  snap = await act(hostWs, { type: 'start_round', ability: '身体', endCondition: '脱出' });
  assert.equal(roundOf(snap)!.currentId, charId);
  await fail(hostWs, { type: 'start_round', ability: '身体' }, /すでに/);
  await fail(hostWs, { type: 'chat', kind: 'action', text: '割り込む' }, /佐倉 遥の手番/);
  await act(plWs, { type: 'round_turn', action: 'wait' });
  await fail(plWs, { type: 'round_turn', action: 'wait' }, /できません/);
  await fail(plWs, { type: 'round_turn', action: 'focus' }, /できません/);
  const beforeAct = snap.lastSeq;
  snap = await act(plWs, { type: 'chat', kind: 'action', text: '殴る' });
  assert.equal(roundOf(snap)!.currentId, null);
  await fail(plWs, { type: 'chat', kind: 'action', text: 'もう一度殴る' }, /描写を待って/);
  snap = await act(hostWs, { type: 'dl_narration', segments: [{ speaker: 'narration', text: '敵が反撃する。' }] });
  assert.equal(roundOf(snap)!.state.round, 2);
  assert.equal(roundOf(snap)!.currentId, charId);
  snap = await act(plWs, { type: 'round_turn', action: 'focus' });
  assert.equal(roundOf(snap)!.state.participants[0]!.maxEvasions, 2);
  // 判定が残っている間は手番を進められない
  await act(hostWs, { type: 'dl_narration', segments: [{ speaker: 'narration', text: '次のラウンド。' }] });
  snap = await act(hostWs, { type: 'request_check', kind: 'skill', targetPlayerId: pl.id, skillId: 'kikimimi' });
  await fail(plWs, { type: 'chat', kind: 'action', text: '進む' }, /前の行動/);
  await act(hostWs, { type: 'cancel_check', checkId: pendings(snap)[0]!.checkId });
  // 巻き戻すと手番も戻る
  snap = await act(hostWs, { type: 'rewind', targetSeq: beforeAct });
  assert.deepEqual([roundOf(snap)!.state.round, roundOf(snap)!.currentId], [1, charId]);
  assert.equal(roundOf(await act(hostWs, { type: 'end_round' })), null);

  // 逸脱したまま終わるとロストになり、参加できず、残響も得られない。終了を取り消すと元に戻る
  await act(hostWs, { type: 'adjust_stat', characterId: charId, changes: { resonanceLevel: 10 } });
  await fail(plWs, { type: 'gain_echo', scenarioName: '架空の灯台', emotion: '孤独' }, /終了後/);
  snap = await act(hostWs, { type: 'update_session_state', state: 'ended' });
  assert.equal(self(snap).status, 'lost');
  await fail(plWs, { type: 'gain_echo', scenarioName: '架空の灯台', emotion: '孤独' }, /生還/);
  const lostJoin = await api(baseUrl, '/api/rooms', { method: 'POST', token: pl.token, body: { title: '次の卓', scenarioId: 's', characterId: charId } });
  assert.equal(lostJoin.status, 400);
  snap = await act(hostWs, { type: 'update_session_state', state: 'playing' });
  assert.equal(self(snap).status, 'active');

  // 生還すると残響を1つだけ得る
  await act(hostWs, { type: 'adjust_stat', characterId: charId, changes: { resonanceLevel: 3 } });
  await act(hostWs, { type: 'update_session_state', state: 'ended' });
  const count = (self(await act(plWs, { type: 'gain_echo', scenarioName: '架空の灯台', emotion: '孤独' })).echoes as JsonObj[]).length;
  assert.equal(count, 2);
  await fail(plWs, { type: 'gain_echo', scenarioName: '架空の灯台', emotion: '孤独' }, /記入済み/);

  hostWs.close();
  plWs.close();
});
