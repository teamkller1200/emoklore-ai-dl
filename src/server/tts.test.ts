import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createAppServer } from './app.ts';
import { SAMPLE_TEXT, SpeechQueue, splitForSpeech, type SpeechClip } from './tts.ts';
import { appendEvent } from './events.ts';

type Json = Record<string, any>;

test('splitForSpeech: 1文ずつに分け、ルビと記号を読み上げ用に整える', () => {
  assert.deepEqual(splitForSpeech('「来るな。逃げろ！？」と叫んだ。'), ['来るな。', '逃げろ！？', 'と叫んだ。']);
  assert.deepEqual(splitForSpeech('｜水無瀬《みなせ》が《怪異》を見た。\n……\n距離は3.5倍'), ['みなせが怪異を見た。', '距離は3.5倍']);
  assert.deepEqual(splitForSpeech('静かだ. 誰も｡いない．……<whisper>【鍵】だ</whisper>'), ['静かだ.', '誰も｡', 'いない．', '……鍵だ']);
  assert.deepEqual(splitForSpeech('――'), []);
});

test('読み上げ: 順番どおりの配信、声の登録、停止、失敗時の通知、権限', async (t) => {
  // 音声の代わりに、読んだ文をそのまま返す偽サーバー
  const wav = (s: string): Buffer => Buffer.concat([Buffer.from('RIFF0000WAVE'), Buffer.from(s)]);
  const requests: Json[] = [];
  let hold: Promise<void> = Promise.resolve();
  let status = 200;
  const tts = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    if (req.method === 'GET') return res.end('{}');
    const body = JSON.parse(raw) as Json;
    requests.push(body);
    await hold;
    res.statusCode = status;
    res.end(body.response_format === 'wav' ? wav(body.voice_caption) : body.input);
  });
  await new Promise<void>((r) => tts.listen(0, '127.0.0.1', r));
  const ttsUrl = `http://127.0.0.1:${(tts.address() as AddressInfo).port}/v1`;

  const dir = mkdtempSync(join(tmpdir(), 'emoklore-tts-'));
  const scenarioCatalogDir = join(dir, 'scenarios');
  mkdirSync(scenarioCatalogDir);
  writeFileSync(
    join(scenarioCatalogDir, 'yakata.json'),
    JSON.stringify({
      schemaVersion: 1, id: 'yakata', title: '館', summary: '', body: '本文', publicHandout: '', secretHandouts: {},
      npcs: [{ id: 'n1', name: '佐伯（さえき）', initial: '佐', note: '真犯人', voice: '低い男性の声' }],
      mysteries: [], customSkills: [], licenseNote: 'テスト用',
    }),
  );
  const app = createAppServer({ dbPath: join(dir, 't.sqlite'), uploadsDir: join(dir, 'up'), scenarioCatalogDir, ttsUrl });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const sockets: WebSocket[] = [];
  t.after(async () => {
    for (const ws of sockets) ws.close();
    await app.close();
    tts.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const api = async (method: string, path: string, token = '', body?: unknown): Promise<{ status: number; data: Json }> => {
    const res = await fetch(`http://${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: (await res.json()) as Json };
  };
  const connect = async (roomId: string, token: string) => {
    const ws = new WebSocket(`ws://${base}/ws?roomId=${roomId}&token=${token}`);
    sockets.push(ws);
    const clips: SpeechClip[] = [];
    const client = { clips, snapshot: {} as Json, said: () => clips.map((c) => Buffer.from(c.audio, 'base64').toString()), send: (m: Json) => ws.send(JSON.stringify(m)) };
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as Json;
      if (msg.type === 'speech') clips.push(msg.clip);
      if (msg.type === 'snapshot') client.snapshot = msg.snapshot;
    });
    await new Promise((r) => ws.once('open', r));
    return client;
  };
  const until = async (ok: () => boolean, what: string): Promise<void> => {
    for (let i = 0; i < 300; i++) {
      if (ok()) return;
      await sleep(10);
    }
    assert.fail(`待っても起きなかった: ${what}`);
  };

  const hostToken = (await api('POST', '/api/players', '', { displayName: 'ホスト' })).data.token as string;
  const plToken = (await api('POST', '/api/players', '', { displayName: 'PL' })).data.token as string;
  const roomId = (await api('POST', '/api/rooms', hostToken, { title: '部屋', passphrase: '', scenarioId: 'yakata' })).data.roomId as string;
  await api('POST', `/api/rooms/${roomId}/join`, plToken, { passphrase: '' });
  const host = await connect(roomId, hostToken);
  const pl = await connect(roomId, plToken);

  // 開始前の描写は読まない
  host.send({ type: 'dl_narration', segments: [{ speaker: 'narration', text: '準備中。' }] });
  host.send({ type: 'start_session' });
  await until(() => host.snapshot.session?.state === 'playing', 'セッション開始');
  assert.equal(requests.length, 0);

  // 地の文とNPCを、別の声で順に読む。声は初回だけ作る
  host.send({
    type: 'dl_narration',
    segments: [
      { speaker: 'narration', text: '扉が開く。風が吹く。' },
      { speaker: 'npc:佐伯', expression: '怒', style: '小声で', text: '帰れ。' },
    ],
  });
  await until(() => pl.clips.length === 3, '3文の配信');
  assert.deepEqual(pl.said(), ['扉が開く。', '風が吹く。', '帰れ。']);
  assert.deepEqual(host.said(), pl.said());
  assert.equal(pl.clips[2]!.expression, '怒');
  assert.deepEqual(requests.map((r) => r.input), [SAMPLE_TEXT, '扉が開く。', '風が吹く。', SAMPLE_TEXT, '帰れ。']);
  assert.equal(requests[3]!.voice_caption, '低い男性の声');
  assert.equal(requests[4]!.original_audio, wav('低い男性の声').toString('base64'));
  assert.equal(requests[4]!.original_text, SAMPLE_TEXT);
  assert.equal(requests[4]!.instructions, '小声で、怒って');
  assert.notEqual(requests[1]!.original_audio, requests[4]!.original_audio);
  const npc = pl.snapshot.npcs[0] as Json;
  assert.equal(npc.name, '佐伯（さえき）'); // 話者が「佐伯」でも、シナリオのNPCとして扱う
  assert.equal(pl.snapshot.activeSpeaker, 'npc:佐伯（さえき）');
  assert.equal(npc.voice, undefined);
  assert.equal(npc.note, undefined);

  // 声の設定はホストだけ。選んだ声が次のセリフから使われる
  assert.equal((await api('GET', `/api/rooms/${roomId}/voices`, plToken)).status, 403);
  const listed = (await api('GET', `/api/rooms/${roomId}/voices`, hostToken)).data.voices as Json[];
  assert.deepEqual(listed.map((v) => [v.speaker, Boolean(v.audio)]), [['narration', true], ['佐伯（さえき）', true]]);
  const sample = (await api('POST', `/api/rooms/${roomId}/voices`, hostToken, { caption: '高い声' })).data;
  assert.equal(sample.audio, wav('高い声').toString('base64'));
  assert.equal((await api('PUT', `/api/rooms/${roomId}/voices`, hostToken, { speaker: '佐伯（さえき）', caption: '', text: 'あ', audio: 'AAAA' })).status, 400);
  assert.equal((await api('PUT', `/api/rooms/${roomId}/voices`, hostToken, { speaker: '佐伯（さえき）', ...sample })).status, 200);
  host.send({ type: 'dl_narration', segments: [{ speaker: 'npc:佐伯', text: 'まだいたのか。' }] });
  await until(() => pl.clips.length === 4, '選んだ声での配信');
  assert.equal(requests.at(-1)!.original_audio, sample.audio);

  // ストップと書き換えのあとは、残りの文を読まない
  for (const stop of [
    () => pl.send({ type: 'stop_signal' }),
    () => host.send({ type: 'edit_narration', targetEventId: host.snapshot.events.at(-1).id, segments: [{ speaker: 'narration', text: '直した文。' }] }),
  ]) {
    const sent: number = requests.length;
    const seq = host.snapshot.lastSeq as number;
    let release = (): void => {};
    hold = new Promise((r) => { release = r; });
    host.send({ type: 'dl_narration', segments: [{ speaker: 'narration', text: '一つ目。二つ目。' }] });
    await until(() => requests.length === sent + 1 && host.snapshot.lastSeq > seq, '1文目の依頼');
    const before = host.snapshot.lastSeq as number;
    stop();
    await until(() => host.snapshot.lastSeq > before || host.snapshot.events.at(-1).payload.edited, '停止の反映');
    release();
    await sleep(80);
    assert.equal(requests.length, sent + 1);
    assert.equal(pl.clips.length, 4);
  }

  // 失敗が続いても、ホストへの通知は1回だけ。ほかの文は続ける
  const notices = (c: { snapshot: Json }): Json[] => (c.snapshot.events as Json[]).filter((e) => e.type === 'host_notice');
  const failedFrom = requests.length;
  status = 400;
  host.send({ type: 'dl_narration', segments: [{ speaker: 'narration', text: '甲。乙。' }] });
  await until(() => requests.length === failedFrom + 2 && notices(host).length === 1, '失敗の通知');
  await sleep(50);
  assert.equal(notices(host).length, 1);
  assert.equal(notices(pl).length, 0);
  status = 200;

  // 接続先の設定。空にすると読み上げない
  assert.equal((await api('PUT', '/api/settings', hostToken, { ttsUrl: 'file:///etc' })).status, 400);
  assert.equal((await api('PUT', '/api/settings', hostToken, { dlAvatarUrl: 'https://example.com/a.png' })).status, 400);
  assert.equal((await api('GET', '/api/settings', hostToken)).data.ttsOk, true);
  assert.equal((await api('PUT', '/api/settings', hostToken, { ttsUrl: '' })).data.ttsOk, false);
  const quiet = requests.length;
  host.send({ type: 'dl_narration', segments: [{ speaker: 'narration', text: '無音。' }] });
  await sleep(80);
  assert.equal(requests.length, quiet);

  // ルール質問への回答は読まない
  const clips: SpeechClip[] = [];
  const queue = new SpeechQueue(app.db, () => ttsUrl, (_id, clip) => clips.push(clip), () => {});
  const segments = [{ speaker: 'narration', text: '回答。' }];
  queue.enqueue(appendEvent(app.db, roomId, 'dl_narration', { segments, isRuleAnswer: true }));
  queue.enqueue(appendEvent(app.db, roomId, 'dl_narration', { segments: [{ speaker: 'narration', text: '描写。' }] }));
  await until(() => clips.length === 1, '描写だけの配信');
  assert.equal(Buffer.from(clips[0]!.audio, 'base64').toString(), '描写。');
  queue.dispose();
});
