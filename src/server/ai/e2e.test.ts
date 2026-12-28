import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createAppServer } from '../app.ts';

interface JsonObj {
  [key: string]: unknown;
}

class WsClient {
  ws: WebSocket;
  queue: JsonObj[] = [];
  waiters: Array<{ pred: (m: JsonObj) => boolean; resolve: (m: JsonObj) => void }> = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as JsonObj;
      const idx = this.waiters.findIndex((w) => w.pred(msg));
      if (idx >= 0) {
        const [waiter] = this.waiters.splice(idx, 1);
        waiter!.resolve(msg);
      } else {
        this.queue.push(msg);
      }
    });
  }

  async open(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((res, rej) => {
      this.ws.once('open', () => res());
      this.ws.once('error', rej);
    });
  }

  async next(pred: (m: JsonObj) => boolean = () => true, timeoutMs = 6000): Promise<JsonObj> {
    const idx = this.queue.findIndex(pred);
    if (idx >= 0) {
      const [item] = this.queue.splice(idx, 1);
      return item!;
    }
    return new Promise<JsonObj>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS待機タイムアウト')), timeoutMs);
      this.waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  }

  send(data: JsonObj): void {
    this.ws.send(JSON.stringify(data));
  }

  close(): void {
    this.ws.close();
  }
}

type MockReply = { content?: string; toolCalls?: Array<{ id: string; name: string; args: JsonObj }> };

function startMockLlm(): Promise<{
  server: Server;
  url: string;
  setHandler: (fn: (body: JsonObj, callNo: number) => MockReply | Promise<MockReply>) => void;
  resetCount: () => void;
  requests: JsonObj[];
}> {
  let count = 0;
  const requests: JsonObj[] = [];
  let handler = (_body: JsonObj, _n: number): MockReply | Promise<MockReply> => ({
    content: '{"segments":[{"speaker":"narration","text":"テスト描写。"}]}',
  });

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonObj;
    requests.push(body);
    count++;
    const reply = await handler(body, count);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
    });
    const send = (obj: unknown) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    if (reply.toolCalls?.length) {
      send({
        choices: [
          {
            delta: {
              content: reply.content ?? '',
              tool_calls: reply.toolCalls.map((tc, index) => ({
                index,
                id: tc.id,
                type: 'function',
                function: { name: tc.name, arguments: JSON.stringify(tc.args) },
              })),
            },
            finish_reason: 'tool_calls',
          },
        ],
      });
    } else {
      send({
        choices: [
          {
            delta: { content: reply.content ?? '' },
            finish_reason: 'stop',
          },
        ],
      });
    }
    send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } });
    res.write('data: [DONE]\n\n');
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        server,
        url: `http://127.0.0.1:${port}/v1`,
        setHandler: (fn) => {
          handler = fn;
        },
        resetCount: () => {
          count = 0;
        },
        requests,
      });
    });
  });
}

function writeCatalogScenario(dir: string, id: string, patch: JsonObj = {}): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${id}.json`),
    JSON.stringify({
      schemaVersion: 1,
      id,
      title: '試験シナリオ',
      summary: '試験用の概要',
      body: '試験用の本文',
      publicHandout: '',
      secretHandouts: {},
      npcs: [],
      mysteries: [],
      customSkills: [],
      licenseNote: 'テスト用',
      ...patch,
    }),
  );
  return id;
}

async function api(baseUrl: string, path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, data: (await res.json()) as JsonObj };
}

test('AI-DL E2E: プリセット・接続テスト・gate再試行・ツール・PC除外・秘密漏れ・作り直し・書き換え・ストップ・要約', async (t) => {
  const mock = await startMockLlm();
  const dir = mkdtempSync(join(tmpdir(), 'emoklore-ai-e2e-'));
  const scenarioCatalogDir = join(dir, 'scenarios');
  const app = createAppServer({
    dbPath: join(dir, 'test.sqlite'),
    uploadsDir: join(dir, 'uploads'),
    scenarioCatalogDir,
  });
  await new Promise<void>((res) => app.server.listen(0, '127.0.0.1', () => res()));
  const baseUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const wsBase = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;

  t.after(async () => {
    await app.close();
    await new Promise<void>((res) => mock.server.close(() => res()));
    rmSync(dir, { recursive: true, force: true });
  });

  // プレイヤー作成
  const hostReg = await api(baseUrl, '/api/players', { method: 'POST', body: { displayName: 'ホスト' } });
  const plReg = await api(baseUrl, '/api/players', { method: 'POST', body: { displayName: 'Aさん' } });
  const hostToken = hostReg.data.token as string;
  const plToken = plReg.data.token as string;
  const plId = (plReg.data.player as JsonObj).id as string;

  // LLMプリセット作成とAPIキー秘匿確認
  const presetRes = await api(baseUrl, '/api/llm/presets', {
    method: 'POST',
    token: hostToken,
    body: {
      name: 'MockLLM',
      baseUrl: mock.url,
      model: 'mock-model',
      apiKey: 'sk-my-secret-9876',
      sampling: { temperature: 0.7, presence_penalty: 0 },
      extraBody: { reasoning_effort: 'none' },
      supportsTools: true,
      isDefault: true,
    },
  });
  assert.equal(presetRes.status, 201);
  const presetView = presetRes.data.preset as JsonObj;
  assert.equal(presetView.hasApiKey, true);
  assert.equal(presetView.apiKeyLast4, '9876');
  assert.equal('apiKey' in presetView, false);
  const presetId = presetView.id as string;

  // 3項目接続テスト
  mock.setHandler((body) => {
    const tools = body.tools as unknown[] | undefined;
    if (tools && tools.length > 0) {
      return { toolCalls: [{ id: 'tc1', name: 'ping_tool', args: { note: 'ok' } }] };
    }
    const sys = String(((body.messages as JsonObj[])[0] ?? {}).content ?? '');
    if (sys.includes('判定係')) return { content: '{"check":"none"}' };
    return { content: '接続確認完了' };
  });
  const testRes = await api(baseUrl, '/api/llm/test', {
    method: 'POST',
    token: hostToken,
    body: { presetId },
  });
  assert.equal(testRes.status, 200);
  assert.equal(testRes.data.ok, true);

  // キャラクター作成
  const charRes = await api(baseUrl, '/api/characters', {
    method: 'POST',
    token: plToken,
    body: {
      name: '佐倉 遥',
      abilities: { 身体: 3, 器用: 4, 精神: 4, 五感: 5, 知力: 4, 魅力: 3, 社会: 2, 運勢: 4 },
      skills: [{ skillId: 'kikimimi', level: 1 }],
      emotions: { surface: '好奇心', back: '不安', roots: '孤独' },
    },
  });
  assert.equal(charRes.status, 201);
  const charId = (charRes.data.character as JsonObj).id as string;

  // 変換済みシナリオをカタログに配置
  const scenarioId = writeCatalogScenario(scenarioCatalogDir, 'mansion', {
    title: '架空の洋館',
    summary: '廃洋館を調査する',
    body: '書斎には古い日記がある。鏡の間に入ると共鳴判定が発生する。',
    publicHandout: '洋館を調べに来ている。',
    scenes: [{ name: '廊下' }, { name: '書斎', note: '書斎の前に来たとき' }],
    npcs: [{ id: 'n1', name: '管理人', initial: '管', note: '無口' }],
    mysteries: [
      {
        id: 'm1',
        name: '鏡の少女',
        emotion: '孤独',
        resonanceTable: ['目線1', '目線2', '目線3', '目線4', '目線5', '目線6'],
      },
    ],
  });

  // ルーム作成（AI-DL有効）と参加
  const roomRes = await api(baseUrl, '/api/rooms', {
    method: 'POST',
    token: hostToken,
    body: {
      title: '検証卓',
      passphrase: 'pass',
      scenarioId,
      aiConfig: { aiDlEnabled: true, dlPresetId: presetId, secretLeakCheck: true },
    },
  });
  assert.equal(roomRes.status, 201);
  const roomId = roomRes.data.roomId as string;

  await api(baseUrl, `/api/rooms/${roomId}/join`, {
    method: 'POST',
    token: plToken,
    body: { passphrase: 'pass', role: 'pl', characterId: charId, ngTopics: '閉所' },
  });

  // 秘匿ハンドアウトを準備更新で設定
  const prepRes = await api(baseUrl, `/api/rooms/${roomId}/prep`, {
    method: 'PUT',
    token: hostToken,
    body: { secretHandouts: { [plId]: '秘密キーワード: 蒼い鍵\n実は過去に訪れた。' } },
  });
  assert.equal(prepRes.status, 200);

  const hostWs = new WsClient(`${wsBase}?roomId=${roomId}&token=${hostToken}`);
  const plWs = new WsClient(`${wsBase}?roomId=${roomId}&token=${plToken}`);
  await Promise.all([hostWs.open(), plWs.open()]);
  await Promise.all([hostWs.next(), plWs.next()]);

  app.db.prepare("UPDATE sessions SET state = 'playing' WHERE id = ?").run(roomId);

  // 1) gate 1回目不正JSON -> 2回目 skill -> 判定待ち
  let gateCalls = 0;
  mock.setHandler((body) => {
    const sys = String(((body.messages as JsonObj[])[0] ?? {}).content ?? '');
    if (sys.includes('判定係')) {
      gateCalls++;
      if (gateCalls === 1) return { content: '{"check":"bad"}' };
      assert.match(sys, /- 書斎: 書斎の前に来たとき/);
      return { content: '{"move":{"pcs":["佐倉 遥"],"to":"書斎"},"check":"skill","character":"佐倉 遥","skills":["聞き耳","＊知覚"]}' };
    }
    return { content: '{"segments":[{"speaker":"narration","text":"扉の奥から音がした。"}]}' };
  });

  plWs.send({ type: 'chat', kind: 'action', text: '扉に耳を当てて音を聞きます' });
  const pendingSnap = await hostWs.next(
    (m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).pendingChecks as JsonObj[]).length === 1,
  );
  assert.equal(gateCalls, 2);
  const pending = ((pendingSnap.snapshot as JsonObj).pendingChecks as JsonObj[])[0]!;
  assert.equal(pending.skillId, 'kikimimi');
  assert.equal(((pendingSnap.snapshot as JsonObj).session as JsonObj).sceneTitle, '書斎');

  // 2) PLがロール -> ツール(note_fact + apply_damage) -> PC代弁除外 + 秘密漏れ確認パネルへ
  let narPhase = 0;
  mock.setHandler((body) => {
    const msgs = body.messages as JsonObj[];
    // 秘匿ハンドアウトの中身は全体向けの描写に渡さない
    assert.equal(String(msgs[0]?.content).includes('蒼い鍵'), false);
    if (String(msgs[0]?.content).includes('場面係')) return { content: '{"scenes":{"佐倉 遥":"書斎"}}' };
    if (String(msgs[0]?.content).includes('進行係')) return { content: '{"gauge":null}' };
    const lastRole = String(msgs[msgs.length - 1]?.role ?? '');
    if (lastRole === 'tool') {
      return {
        content: JSON.stringify({
          segments: [
            { speaker: 'narration', text: '突風が吹き、蒼い鍵の噂が頭をよぎった。' },
            { speaker: 'npc:佐倉 遥', text: '「きゃっ！」' },
          ],
        }),
      };
    }
    narPhase++;
    if (narPhase === 1) {
      return {
        toolCalls: [
          { id: 't1', name: 'apply_damage', args: { character: '佐倉 遥', formula: '2', source: '衝撃' } },
          { id: 't2', name: 'note_fact', args: { text: '扉の奥に風がある' } },
          { id: 't3', name: 'reveal_handout', args: { id: 'key', text: '蒼い鍵は少女のもの' } },
        ],
      };
    }
    return {
      content: JSON.stringify({
        segments: [{ speaker: 'narration', text: 'やり直し後の静かな描写。' }],
      }),
    };
  });

  plWs.send({ type: 'roll_check', checkId: pending.checkId });
  const approvalSnap = await hostWs.next(
    (m) => m.type === 'snapshot' && (m.snapshot as JsonObj).pendingApproval !== null,
  );
  const approval = (approvalSnap.snapshot as JsonObj).pendingApproval as JsonObj;
  assert.ok((approval.matchedTerms as string[]).includes('蒼い鍵'));
  // PCの代弁が除外された通知が届いていること
  const hostEvents = (approvalSnap.snapshot as JsonObj).events as JsonObj[];
  assert.ok(hostEvents.some((e) => e.type === 'host_notice' && String((e.payload as JsonObj).message).includes('除外')));
  assert.ok(hostEvents.some((e) => e.type === 'stat_adjusted'));
  assert.equal(hostEvents.some((e) => e.type === 'handout_revealed'), false);

  // 3) 承認して公開
  hostWs.send({ type: 'approve_pending_narration' });
  const approvedSnap = await plWs.next(
    (m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).events as JsonObj[]).some((e) => e.type === 'dl_narration'),
  );
  const narEv = ((approvedSnap.snapshot as JsonObj).events as JsonObj[]).find((e) => e.type === 'dl_narration')!;

  // 4) 書き換え（元イベントは残し、編集後テキストが配信される）
  hostWs.send({
    type: 'edit_narration',
    targetEventId: narEv.id,
    segments: [{ speaker: 'narration', text: 'ホストが手直しした描写。' }],
  });
  const editedSnap = await plWs.next(
    (m) =>
      m.type === 'snapshot' &&
      JSON.stringify((m.snapshot as JsonObj).events).includes('ホストが手直しした描写。'),
  );
  assert.ok(editedSnap);

  // 5) 作り直し（判定結果は残し、同ターンのツール効果を取り消す）
  hostWs.send({ type: 'regenerate_narration', directive: 'もっと穏やかに' });
  const regenSnap = await plWs.next(
    (m) =>
      m.type === 'snapshot' &&
      JSON.stringify((m.snapshot as JsonObj).events).includes('やり直し後の静かな描写。'),
  );
  const regenEvents = (regenSnap.snapshot as JsonObj).events as JsonObj[];
  assert.ok(regenEvents.some((e) => e.type === 'check_rolled'));
  assert.equal(regenEvents.some((e) => e.type === 'stat_adjusted'), false);

  // 6) ストップボタンで無記名イベント＋和らげた言い直し
  mock.setHandler(() => ({
    content: '{"segments":[{"speaker":"narration","text":"穏やかな光が部屋を満たした。"}]}',
  }));
  plWs.send({ type: 'stop_signal' });
  const softenedSnap = await plWs.next(
    (m) =>
      m.type === 'snapshot' &&
      JSON.stringify((m.snapshot as JsonObj).events).includes('穏やかな光が部屋を満たした。'),
  );
  const stopEv = ((softenedSnap.snapshot as JsonObj).events as JsonObj[]).find((e) => e.type === 'stop_signal')!;
  assert.equal(JSON.stringify(stopEv).includes('Aさん'), false);

  // 7) 記憶の手動要約（fact は残ること）
  mock.setHandler(() => ({ content: '・書斎で扉の音を調べた\n・穏やかな光が差した' }));
  const sumRes = await api(baseUrl, `/api/rooms/${roomId}/memory/summarize`, {
    method: 'POST',
    token: hostToken,
  });
  assert.equal(sumRes.status, 200);
  const memList = sumRes.data.memory as JsonObj[];
  assert.ok(memList.some((m) => m.kind === 'summary'));
  assert.ok(memList.some((m) => m.kind === 'fact' && m.content === '扉の奥に風がある'));

  hostWs.close();
  plWs.close();
});

test('AI-DL E2E: チャット送信でAI-DLへ渡り、生成中は受け付けない', async (t) => {
  const mock = await startMockLlm();
  const dir = mkdtempSync(join(tmpdir(), 'emoklore-ai-chat-'));
  const scenarioCatalogDir = join(dir, 'scenarios');
  const scenarioId = writeCatalogScenario(scenarioCatalogDir, 'chat-test', { scenes: [{ name: '廊下' }, { name: '右の部屋' }, { name: '左の部屋' }] });
  const app = createAppServer({
    dbPath: join(dir, 'test.sqlite'),
    uploadsDir: join(dir, 'uploads'),
    scenarioCatalogDir,
  });
  await new Promise<void>((res) => app.server.listen(0, '127.0.0.1', () => res()));
  const port = (app.server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBase = `ws://127.0.0.1:${port}/ws`;

  t.after(async () => {
    await app.close();
    await new Promise<void>((res) => mock.server.close(() => res()));
    rmSync(dir, { recursive: true, force: true });
  });

  const hostReg = await api(baseUrl, '/api/players', { method: 'POST', body: { displayName: 'ホスト' } });
  const pl1Reg = await api(baseUrl, '/api/players', { method: 'POST', body: { displayName: 'Aさん' } });
  const pl2Reg = await api(baseUrl, '/api/players', { method: 'POST', body: { displayName: 'Bさん' } });
  const hostToken = hostReg.data.token as string;
  const pl1Token = pl1Reg.data.token as string;
  const pl2Token = pl2Reg.data.token as string;

  const presetRes = await api(baseUrl, '/api/llm/presets', {
    method: 'POST',
    token: hostToken,
    body: { name: 'MockLLM', baseUrl: mock.url, model: 'mock-model', supportsTools: false, isDefault: true, sampling: { temperature: 0.7 } },
  });
  const presetId = (presetRes.data.preset as JsonObj).id as string;

  const mkChar = async (token: string, name: string) => {
    const res = await api(baseUrl, '/api/characters', {
      method: 'POST',
      token,
      body: {
        name,
        abilities: { 身体: 3, 器用: 4, 精神: 4, 五感: 5, 知力: 4, 魅力: 3, 社会: 2, 運勢: 4 },
        skills: [{ skillId: 'kikimimi', level: 1 }],
        emotions: { surface: '好奇心', back: '不安', roots: '孤独' },
      },
    });
    return (res.data.character as JsonObj).id as string;
  };
  const char1 = await mkChar(pl1Token, '佐倉 遥');
  const char2 = await mkChar(pl2Token, '黒田 誠');

  const roomRes = await api(baseUrl, '/api/rooms', {
    method: 'POST',
    token: hostToken,
    body: {
      title: 'チャット検証卓',
      passphrase: 'pass',
      scenarioId,
      aiConfig: { aiDlEnabled: true, dlPresetId: presetId, secretLeakCheck: false },
    },
  });
  const roomId = roomRes.data.roomId as string;
  await api(baseUrl, `/api/rooms/${roomId}/join`, { method: 'POST', token: pl1Token, body: { passphrase: 'pass', role: 'pl', characterId: char1 } });
  await api(baseUrl, `/api/rooms/${roomId}/join`, { method: 'POST', token: pl2Token, body: { passphrase: 'pass', role: 'pl', characterId: char2 } });

  const hostWs = new WsClient(`${wsBase}?roomId=${roomId}&token=${hostToken}`);
  const pl1Ws = new WsClient(`${wsBase}?roomId=${roomId}&token=${pl1Token}`);
  const pl2Ws = new WsClient(`${wsBase}?roomId=${roomId}&token=${pl2Token}`);
  await Promise.all([hostWs.open(), pl1Ws.open(), pl2Ws.open()]);
  await Promise.all([hostWs.next(), pl1Ws.next(), pl2Ws.next()]);

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const waitIdle = async () => {
    for (let i = 0; i < 100; i++) {
      const st = await api(baseUrl, `/api/rooms/${roomId}/state`, { token: hostToken });
      if ((st.data.aiStatus as JsonObj).busy === false) return;
      await sleep(20);
    }
    throw new Error('AI-DLが待機状態になりません');
  };
  const hasText = (m: JsonObj, text: string) => m.type === 'snapshot' && JSON.stringify((m.snapshot as JsonObj).events).includes(text);

  // 開始前はルール質問だけに答える。開始すると、質問のログを渡さずに最初の描写を書かせる
  mock.setHandler((body) => {
    const user = String((body.messages as JsonObj[]).at(-1)?.content ?? '');
    const text = user.includes('ルール質問への回答') ? '開始前の回答です。' : user.includes('## 導入') ? '最初の描写です。' : '想定外です。';
    return { content: JSON.stringify({ segments: [{ speaker: 'narration', text }] }) };
  });
  pl1Ws.send({ type: 'chat', kind: 'action', text: '早すぎる行動' });
  assert.match(String((await pl1Ws.next((m) => m.type === 'error')).message), /開始前/);
  pl1Ws.send({ type: 'chat', kind: 'rule_question', text: '判定とは？' });
  await pl1Ws.next((m) => hasText(m, '開始前の回答です。'));
  await waitIdle();
  pl1Ws.send({ type: 'start_session' });
  assert.match(String((await pl1Ws.next((m) => m.type === 'error')).message), /ホスト/);
  hostWs.send({ type: 'start_session' });
  await pl1Ws.next((m) => hasText(m, '最初の描写です。'));
  await waitIdle();

  mock.setHandler((body) => {
    const msgs = body.messages as JsonObj[];
    const sys = String((msgs[0] ?? {}).content ?? '');
    const user = String((msgs[msgs.length - 1] ?? {}).content ?? '');
    if (sys.includes('判定係')) return { content: '{"check":"none"}' };
    if (user.includes('個別返信')) return { content: '{"segments":[{"speaker":"narration","text":"ひみつの返答です。"}]}' };
    if (user.includes('ルール質問への回答')) return { content: '{"segments":[{"speaker":"narration","text":"ルール回答です。"}]}' };
    return { content: '{"segments":[{"speaker":"narration","text":"行動への描写です。"}]}' };
  });

  // 廃止したRP種別は拒否される
  const before = mock.requests.length;
  pl1Ws.send({ type: 'chat', kind: 'rp', text: '「こんにちは」' });
  const rpErr = await pl1Ws.next((m) => m.type === 'error');
  assert.match(String(rpErr.message), /種類/);
  await sleep(200);
  assert.equal(mock.requests.length, before);

  // 全員の行動宣言がそろうまで待ち、ホスト以外の「進める」でも先へ進む
  pl2Ws.send({ type: 'proceed' });
  assert.match(String((await pl2Ws.next((m) => m.type === 'error')).message), /行動宣言がまだ/);
  pl1Ws.send({ type: 'chat', kind: 'action', text: '扉を調べます' });
  await pl2Ws.next((m) => m.type === 'snapshot' && (m.snapshot as JsonObj).declarationCount === 1);
  await sleep(200);
  assert.equal(mock.requests.length, before);
  pl2Ws.send({ type: 'proceed' });
  await pl2Ws.next((m) => hasText(m, '行動への描写です。'));
  await waitIdle();
  assert.equal(mock.requests.length, before + 2);
  // gateだけtemperatureを0にし、描写はプリセットのまま
  assert.deepEqual(mock.requests.slice(-2).map((r) => r.temperature), [0, 0.7]);

  // 全員そろうと自動で進み、宣言した人ごとに判定の要否が確認される
  mock.setHandler((body) => {
    const user = String((body.messages as JsonObj[]).at(-1)?.content ?? '');
    const who = /「(.+?)」の最後の行動宣言について/.exec(user)?.[1];
    if (who) return { content: JSON.stringify({ check: 'skill', character: who, skills: ['聞き耳'] }) };
    // 判定のあとに、移動できたPCだけの場面が変わる
    if (user.includes('いまいる場面')) return { content: '{"scenes":{"佐倉 遥":"右の部屋","黒田 誠":"廊下"}}' };
    if (user.includes('数える数値')) return { content: '{"gauge":{"name":"灯の数","start":0,"goal":3,"base":"3","plus_successes":false,"needs_success":false}}' };
    return { content: '{"segments":[{"speaker":"narration","text":"全員分の描写です。"}]}' };
  });
  pl1Ws.send({ type: 'chat', kind: 'action', text: '右の部屋で耳を澄ます' });
  await pl2Ws.next((m) => m.type === 'snapshot' && (m.snapshot as JsonObj).declarationCount === 1);
  pl2Ws.send({ type: 'chat', kind: 'action', text: '左の部屋で耳を澄ます' });
  const both = await pl1Ws.next((m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).pendingChecks as JsonObj[]).length === 2);
  const checks = (both.snapshot as JsonObj).pendingChecks as JsonObj[];
  assert.deepEqual(checks.map((c) => c.characterName), ['佐倉 遥', '黒田 誠']);
  await waitIdle();
  pl1Ws.send({ type: 'chat', kind: 'action', text: '判定前の追加行動' });
  assert.match(String((await pl1Ws.next((m) => m.type === 'error')).message), /前の行動/);
  pl1Ws.send({ type: 'roll_check', checkId: checks[0]!.checkId });
  pl2Ws.send({ type: 'roll_check', checkId: checks[1]!.checkId });
  await pl2Ws.next((m) => hasText(m, '全員分の描写です。'));
  await waitIdle();
  const sceneOf = async (token: string) => ((await api(baseUrl, `/api/rooms/${roomId}/state`, { token })).data.session as JsonObj).sceneTitle;
  assert.deepEqual([await sceneOf(pl1Token), await sceneOf(pl2Token)], ['右の部屋', '廊下']);
  // 判定を重ねる場面の数値はサーバーが進め、届いたら先へ進むよう描写に指示する
  assert.match(JSON.stringify(mock.requests.at(-1)), /「灯の数」が3に届き/);
  const gauges = ((await api(baseUrl, `/api/rooms/${roomId}/state`, { token: pl1Token })).data.events as JsonObj[]).filter((e) => e.type === 'gauge_changed');
  assert.deepEqual(gauges.map((e) => (e.payload as JsonObj).after), [3]);

  // 描写に書き写された共鳴判定の行は表示されず、その場にいるPCだけに依頼される。振った直後の書き写しでは依頼しない
  mock.setHandler((body) => {
    const user = String((body.messages as JsonObj[]).at(-1)?.content ?? '');
    if (user.includes('判定のJSON')) return { content: '{"check":"none"}' };
    if (user.includes('いまいる場面')) return { content: '{"scenes":{}}' };
    return { content: JSON.stringify({ segments: ['骨を拾った。', '★共鳴判定(強度4+@／上昇1) ∞共鳴感情：恐怖(情念)、孤独(傷)', '判定の先の話。'].map((text) => ({ speaker: 'narration', text })) }) };
  });
  pl1Ws.send({ type: 'chat', kind: 'action', text: '骨を拾う' });
  pl1Ws.send({ type: 'proceed' });
  const marked = (await hostWs.next((m) => hasText(m, '骨を拾った。') && ((m.snapshot as JsonObj).pendingChecks as JsonObj[]).length > 0)).snapshot as JsonObj;
  const [markCheck, ...others] = marked.pendingChecks as JsonObj[];
  assert.deepEqual([others.length, markCheck!.characterName, markCheck!.kind, markCheck!.strength, markCheck!.emotion], [0, '佐倉 遥', 'resonance', 4, '孤独']);
  const markedText = JSON.stringify((marked.events as JsonObj[]).filter((e) => e.type === 'dl_narration'));
  assert.doesNotMatch(markedText, /強度|判定の先の話/);
  assert.match(JSON.stringify(marked.events), /加算がある指定/);
  await waitIdle();
  pl1Ws.send({ type: 'roll_check', checkId: markCheck!.checkId });
  await hostWs.next((m) => hasText(m, '判定の先の話。'));
  await waitIdle();
  const afterMark = (await api(baseUrl, `/api/rooms/${roomId}/state`, { token: hostToken })).data;
  assert.equal((afterMark.pendingChecks as JsonObj[]).length, 0);
  assert.doesNotMatch(JSON.stringify((afterMark.events as JsonObj[]).filter((e) => e.type === 'dl_narration')), /強度/);

  // サイコロの出目はサーバーが決め、場面を確かめてから描写する。描写が共鳴判定の場面へ進んだら、行の書き写しがなくても依頼する
  const { scenario_id: roomScenarioId } = app.db.prepare('SELECT scenario_id FROM sessions WHERE id = ?').get(roomId) as { scenario_id: string };
  const { body: oldBody } = app.db.prepare('SELECT body FROM scenarios WHERE id = ?').get(roomScenarioId) as { body: string };
  app.db.prepare('UPDATE scenarios SET body = ? WHERE id = ?').run('紙の像がある。\n共鳴判定（強度6／上昇1）共鳴感情：孤独（傷）', roomScenarioId);
  mock.setHandler((body) => {
    const user = String((body.messages as JsonObj[]).at(-1)?.content ?? '');
    if (user.includes('いま振るべき共鳴判定')) return { content: '{"situation":"像の前","line":1}' };
    if (user.includes('判定のJSON')) return { content: '{"check":"dice","character":"佐倉 遥","count":1,"sides":6}' };
    if (user.includes('いまいる場面')) return { content: '{"scenes":{}}' };
    return { content: '{"segments":[{"speaker":"narration","text":"紙の像の前に着いた。"}]}' };
  });
  pl1Ws.send({ type: 'chat', kind: 'action', text: 'サイコロを振る' });
  pl1Ws.send({ type: 'proceed' });
  const arrived = (await hostWs.next((m) => hasText(m, '紙の像の前に着いた。') && ((m.snapshot as JsonObj).pendingChecks as JsonObj[]).length > 0)).snapshot as JsonObj;
  const dicePayload = (arrived.events as JsonObj[]).find((e) => e.type === 'dice_rolled')!.payload as { formula: string; total: number };
  assert.equal(dicePayload.formula, '1D6');
  assert.ok(dicePayload.total >= 1 && dicePayload.total <= 6);
  const missed = arrived.pendingChecks as JsonObj[];
  assert.deepEqual(missed.map((c) => [c.kind, c.strength, c.emotion]), [['resonance', 6, '孤独']]);
  await waitIdle();
  assert.match(JSON.stringify(mock.requests.at(-2)), /【ダイス】佐倉 遥 1D6 出目/);
  // 出目に関係なく行き先が決まる場面を見分けられるよう、場面の確認にシナリオ本文も渡す
  assert.match(JSON.stringify(mock.requests.at(-3)), /いまいる場面/);
  assert.match(JSON.stringify(mock.requests.at(-3)), /紙の像がある。/);
  // 同じ場面にいる間は、LLMが同じ指定を選んでも2回は依頼しない
  pl1Ws.send({ type: 'roll_check', checkId: missed[0]!.checkId });
  await sleep(300);
  await waitIdle();
  pl1Ws.send({ type: 'chat', kind: 'action', text: 'もう一度振る' });
  pl1Ws.send({ type: 'proceed' });
  await sleep(500);
  await waitIdle();
  assert.match(JSON.stringify(mock.requests.at(-1)), /（判定済み）/);
  assert.equal(((await api(baseUrl, `/api/rooms/${roomId}/state`, { token: hostToken })).data.pendingChecks as JsonObj[]).length, 0);
  app.db.prepare('UPDATE scenarios SET body = ? WHERE id = ?').run(oldBody, roomScenarioId);

  // サイコロで移るときは、LLMが振った人だけを動かしても、同じ場面にいたPCが一緒に移る
  hostWs.send({ type: 'set_scene', characterId: char2, sceneTitle: '右の部屋' });
  await pl2Ws.next((m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).session as JsonObj).sceneTitle === '右の部屋');
  mock.setHandler((body) => {
    const user = String((body.messages as JsonObj[]).at(-1)?.content ?? '');
    if (user.includes('判定のJSON')) return { content: '{"check":"dice","character":"佐倉 遥","count":1,"sides":6}' };
    if (user.includes('いまいる場面')) return { content: '{"scenes":{"佐倉 遥":"廊下","黒田 誠":"右の部屋"}}' };
    return { content: '{"segments":[{"speaker":"narration","text":"床が回った。"}]}' };
  });
  pl1Ws.send({ type: 'chat', kind: 'action', text: 'サイコロで移る' });
  pl1Ws.send({ type: 'proceed' });
  await hostWs.next((m) => hasText(m, '床が回った。'));
  await waitIdle();
  assert.deepEqual([await sceneOf(pl1Token), await sceneOf(pl2Token)], ['廊下', '廊下']);
  hostWs.send({ type: 'set_scene', characterId: char1, sceneTitle: '右の部屋' });
  await pl1Ws.next((m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).session as JsonObj).sceneTitle === '右の部屋');

  // 直近の描写を写した描写は1回だけ書き直させ、それでも写していたら同じ文を除く
  const longText = '石像の腕がゆっくりと持ち上がり、床に長い影が伸びる。紙の帯が足首に絡みつき、石の表面に細かなひびが走る。';
  let retryText = '';
  mock.setHandler((body) => {
    const user = String((body.messages as JsonObj[]).at(-1)?.content ?? '');
    if (user.includes('判定のJSON')) return { content: '{"check":"none"}' };
    const text = user.includes('【修正指示】') ? retryText : longText;
    return { content: JSON.stringify({ segments: [{ speaker: 'narration', text }] }) };
  });
  const act = async (text: string, expected: string) => {
    pl1Ws.send({ type: 'chat', kind: 'action', text });
    pl1Ws.send({ type: 'proceed' });
    const snap = await hostWs.next((m) => hasText(m, expected));
    await waitIdle();
    return JSON.stringify(((snap.snapshot as JsonObj).events as JsonObj[]).findLast((e) => e.type === 'dl_narration')!.payload);
  };
  await act('石像を見る', '石像の腕');
  retryText = '石像が一歩だけ後ろへ下がった。';
  assert.doesNotMatch(await act('石像を押す', '一歩だけ後ろへ'), /石像の腕/);
  assert.equal(mock.requests.at(-1)!.tools, undefined);
  retryText = `${longText}床板が抜けた。`;
  assert.doesNotMatch(await act('石像を蹴る', '床板が抜けた。'), /石像の腕/);

  // 外国語が混ざった文だけを直して表示する。直せない答えなら元の文を残す
  let fixedLine = '石像が前へ進む。';
  mock.setHandler((body) => {
    const [system, user] = (body.messages as JsonObj[]).map((m) => String(m.content));
    if (system!.includes('校正係')) return { content: JSON.stringify({ lines: [fixedLine] }) };
    if (user!.includes('判定のJSON')) return { content: '{"check":"none"}' };
    return { content: '{"segments":[{"speaker":"narration","text":"灯が揺れた。石像が towards 進む。"}]}' };
  });
  assert.match(await act('灯を見る', '灯が揺れた。'), /"灯が揺れた。石像が前へ進む。"/);
  fixedLine = '石像が forward 進む。';
  assert.match(await act('灯を消す', 'towards'), /"灯が揺れた。石像が towards 進む。"/);

  // ホストだけがPCごとに場面を変えられる
  pl1Ws.send({ type: 'set_scene', characterId: char2, sceneTitle: '左の部屋' });
  assert.match(String((await pl1Ws.next((m) => m.type === 'error')).message), /ホスト/);
  hostWs.send({ type: 'set_scene', characterId: char2, sceneTitle: '左の部屋' });
  await pl2Ws.next((m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).session as JsonObj).sceneTitle === '左の部屋');
  assert.equal(await sceneOf(pl1Token), '右の部屋');

  // AI-DL生成中はチャットを受け付けない
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  mock.setHandler(async (body) => {
    const msgs = body.messages as JsonObj[];
    const sys = String((msgs[0] ?? {}).content ?? '');
    if (sys.includes('判定係')) return { content: '{"check":"none"}' };
    await gate;
    return { content: '{"segments":[{"speaker":"narration","text":"遅い描写です。"}]}' };
  });
  pl1Ws.send({ type: 'chat', kind: 'action', text: '遅い描写' });
  pl1Ws.send({ type: 'proceed' });
  await hostWs.next((m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).aiStatus as JsonObj).busy === true);
  pl2Ws.send({ type: 'chat', kind: 'action', text: '生成中のRP' });
  const busyErr = await pl2Ws.next((m) => m.type === 'error');
  assert.match(String(busyErr.message), /生成中/);
  release();
  const afterBusy = await hostWs.next((m) => hasText(m, '遅い描写です。'));
  assert.equal(JSON.stringify((afterBusy.snapshot as JsonObj).events).includes('生成中のRP'), false);
  await waitIdle();
  mock.setHandler((body) => {
    const msgs = body.messages as JsonObj[];
    const sys = String((msgs[0] ?? {}).content ?? '');
    const user = String((msgs[msgs.length - 1] ?? {}).content ?? '');
    if (sys.includes('判定係')) return { content: '{"check":"none"}' };
    if (user.includes('個別返信')) return { content: '{"segments":[{"speaker":"narration","text":"ひみつの返答です。"}]}' };
    if (user.includes('ルール質問への回答')) return { content: '{"segments":[{"speaker":"narration","text":"ルール回答です。"}]}' };
    return { content: '{"segments":[{"speaker":"narration","text":"行動への描写です。"}]}' };
  });

  // 秘密メッセージは送信元PLとホストだけに返る
  pl1Ws.send({ type: 'chat', kind: 'secret_to_dl', text: '実は鍵を持っています' });
  const secretSnap = await pl1Ws.next((m) => hasText(m, 'ひみつの返答です。'));
  assert.match(JSON.stringify(mock.requests.at(-1)), /実は鍵を持っています/);
  const secretEv = ((secretSnap.snapshot as JsonObj).events as JsonObj[]).find((e) => e.type === 'dl_secret')!;
  assert.equal(secretEv.visibleTo, (pl1Reg.data.player as JsonObj).id);
  await hostWs.next((m) => hasText(m, 'ひみつの返答です。'));
  await sleep(200);
  assert.equal(pl2Ws.queue.some((m) => JSON.stringify(m).includes('ひみつの返答です。')), false);
  await waitIdle();

  // ルール質問は判定待ち中でも回答され、isRuleAnswer が付く。ルールブックがあれば、LLMが選んだ節を渡し、根拠の節名を付ける
  writeFileSync(join(dir, 'rulebook.json'), JSON.stringify([
    { title: '架空の章 > 天気', text: '晴れの説明' },
    { title: '架空の章 > 判定値', text: '判定値の説明' },
  ]));
  mock.setHandler((body) => {
    const sys = String((body.messages as JsonObj[])[0]!.content);
    if (sys.includes('索引係')) return { content: '{"refs":[2, 99]}' };
    return { content: '{"segments":[{"speaker":"narration","text":"ルール回答です。"}],"refs":[1]}' };
  });
  hostWs.send({ type: 'request_check', kind: 'skill', targetPlayerId: (pl1Reg.data.player as JsonObj).id, skillId: 'kikimimi', reason: '確認' });
  await pl1Ws.next((m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).pendingChecks as JsonObj[]).length === 1);
  pl2Ws.send({ type: 'chat', kind: 'rule_question', text: '判定値の計算方法は？' });
  const ruleSnap = await pl2Ws.next((m) => hasText(m, 'ルール回答です。'));
  const ruleEv = ((ruleSnap.snapshot as JsonObj).events as JsonObj[]).findLast(
    (e) => e.type === 'dl_narration' && (e.payload as JsonObj).isRuleAnswer === true,
  );
  assert.match(JSON.stringify(ruleEv!.payload), /ルール回答です。\\n参照: 架空の章 > 判定値/);
  const rulePrompt = JSON.stringify(mock.requests.at(-1));
  assert.match(rulePrompt, /判定値の説明/);
  assert.match(rulePrompt, /完全一致:∞共鳴Lv×2/);
  assert.doesNotMatch(rulePrompt, /晴れの説明|現在の場面|シナリオ本文/);
  assert.doesNotMatch(JSON.stringify(mock.requests.at(-1)), /実は鍵を持っています|ひみつの返答です/);
  await waitIdle();

  // 残響を持つPLが判定を振ると、エコーを使うか決めるまでAI-DLは描写しない
  app.db.prepare('UPDATE characters SET echoes_json = ? WHERE id = ?').run(
    JSON.stringify([{ id: 'e1', scenarioName: '架空の灯台', emotion: '孤独', used: false }]),
    char1,
  );
  mock.setHandler(() => ({ content: '{"segments":[{"speaker":"narration","text":"判定後の描写です。"}]}' }));
  const pendingId = ((ruleSnap.snapshot as JsonObj).pendingChecks as JsonObj[])[0]!.checkId;
  const beforeRoll = mock.requests.length;
  pl1Ws.send({ type: 'roll_check', checkId: pendingId });
  await pl1Ws.next((m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).pendingEchoes as JsonObj[]).length === 1);
  await sleep(200);
  assert.equal(mock.requests.length, beforeRoll);
  // ホストが依頼した判定は、「進める」が押されるまで描写しない
  pl1Ws.send({ type: 'decline_echo', checkId: pendingId });
  await pl1Ws.next((m) => m.type === 'snapshot' && ((m.snapshot as JsonObj).pendingEchoes as JsonObj[]).length === 0 && (m.snapshot as JsonObj).canProceed === true);
  await sleep(200);
  assert.equal(mock.requests.length, beforeRoll);
  pl1Ws.send({ type: 'proceed' });
  await pl1Ws.next((m) => hasText(m, '判定後の描写です。'));
  await waitIdle();

  // 全員が手番を終えるまでAI-DLは描写せず、描写のあとに次のラウンドへ進む
  mock.setHandler(() => ({ content: '{"segments":[{"speaker":"narration","text":"敵の行動です。"}]}' }));
  const roundOf = (m: JsonObj) => (m.snapshot as JsonObj | undefined)?.round as { state: { round: number; participants: unknown[]; currentIndex: number } } | null | undefined;
  hostWs.send({ type: 'start_round', ability: '身体', endCondition: '脱出' });
  const pcCount = roundOf(await pl1Ws.next((m) => Boolean(roundOf(m))))!.state.participants.length;
  assert.ok(pcCount >= 2);
  const beforePass = mock.requests.length;
  for (let i = 1; i < pcCount; i++) {
    hostWs.send({ type: 'round_turn', action: 'pass' });
    await pl1Ws.next((m) => roundOf(m)?.state.currentIndex === i);
  }
  await sleep(100);
  assert.equal(mock.requests.length, beforePass);
  hostWs.send({ type: 'round_turn', action: 'pass' });
  const nextRound = await pl1Ws.next((m) => hasText(m, '敵の行動です。'));
  assert.equal(roundOf(nextRound)!.state.round, 2);
  assert.match(String((mock.requests.at(-1) as unknown as { messages: JsonObj[] }).messages.at(-1)!.content), /敵やNPCの行動/);

  hostWs.close();
  pl1Ws.close();
  pl2Ws.close();
});
