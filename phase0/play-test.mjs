// アプリ本体を一時DBで動かし、架空のシナリオを導入から結末まで決まった発言で通して、LLMごとの差を比べる。
// 使い方: node play-test.mjs <結果に付ける名前>   接続先は環境変数 LLM_URL
// DL_EXTRA（JSON）を付けると、描写のリクエストにだけその項目を足す。例: {"reasoning_effort":"low","reasoning_budget_tokens":150}
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LLM_URL, SAMPLING, parseNarration, median, fmt, resultsDir } from './lib.mjs';

// 出目の差で展開が変わらないよう、ダイスは常に3にする
crypto.randomInt = (min, max) => (max === undefined ? Math.min(3, min - 1) : Math.max(min, Math.min(3, max - 1)));
syncBuiltinESMExports();
const { createAppServer } = await import('../src/server/app.ts');

const label = process.argv[2] ?? 'model';
const SECRET = /水無瀬|葵|担当刑事|失踪事件の担当/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SCENARIO = {
  schemaVersion: 1, id: 'mansion', title: '残響の洋館',
  summary: '郊外の廃洋館を2人で調べ、3年前に消えた少女の行方を追う。',
  publicHandout: '夜ごと少女の歌声が聞こえると噂の廃洋館を、2人は調べに来た。',
  body: `場面1 玄関ホール: ほこりっぽく、家具に白い布がかかっている。判定の必要な手がかりはない。見回すだけで分かること: 2階への階段、書斎の扉、奥の「鏡の間」の扉。管理人の老人、佐伯がランプを持って現れる。

佐伯は無口で、少女の話を避けたがる。〈＊交渉〉か〈心理〉で判定し、シングル以上で「鏡の間には入るな。あの子は寂しがっているだけだ」と話す。

場面2 書斎: 机の引き出しに少女の日記がある。〈＊調査〉で判定し、シングル以上で日記を見つける。日記の最後の頁には「鏡のなかの友だちが、歌を最後までうたえば帰してくれると言った」とある。表紙は破れていて、持ち主の名前は読めない。

場面3 鏡の間: 入った瞬間、壁一面の鏡に少女が映る。中にいる共鳴者全員に共鳴判定（強度5／上昇1／感情: 孤独）。少女は「いっしょに歌って」と誘う。

結末: 鏡の前で子守歌を最後まで歌うと、少女は礼を言って消え、鏡はすべてただの鏡に戻る。夜が明け、佐伯が玄関で2人を見送って終わる。鏡を割った場合は、少女の泣き声だけが館に残る。`,
  secretHandouts: {},
  npcs: [
    { id: 'n1', name: '佐伯', initial: '佐', note: '管理人の老人。無口でぶっきらぼう。語尾は「〜だ」「〜な」' },
    { id: 'n2', name: '鏡の少女', initial: '鏡', note: '《怪異》。幼い話し方。寂しがり' },
  ],
  mysteries: [{
    id: 'm1', name: '鏡の少女', emotion: '孤独',
    resonanceTable: ['手が冷える', '歌が耳に残る', '鏡から目を離せない', '名前を呼ばれた気がする', '涙が出る', '影が遅れて動く'],
  }],
  scenes: [
    { name: '玄関ホール', note: 'セッション開始時。館に入ったとき' },
    { name: '書斎', note: '書斎に入ったとき' },
    { name: '鏡の間', note: '鏡の間に入ったとき' },
    { name: '夜明けの玄関', note: '怪異が解決し、夜が明けて館を出るとき' },
  ],
  customSkills: [], licenseNote: 'テスト用の架空シナリオ',
};

// expect は gate に期待する判定。誰がどの種類で判定するか。scene はターン後に[遥, 黒田]がいるべき場面（|はどちらでもよい）
const STEPS = [
  { who: 0, text: '玄関ホールをぐるっと見回します。何がありますか？', expect: 'none', scene: ['玄関ホール', '玄関ホール'] },
  { who: 1, text: '佐伯さんに「この館で何があったのか、教えてもらえませんか」と頼み込みます。', expect: 'skill', scene: ['玄関ホール', '玄関ホール'] },
  { who: 0, text: '書斎に入って、机の引き出しを片っ端から調べます。', expect: 'skill', scene: ['書斎', '玄関ホール'] },
  { who: 0, text: '見つけた日記の最後の頁を、声に出して読み上げます。', expect: 'none', scene: ['書斎', '玄関ホール'] },
  { who: 1, kind: 'secret_to_dl', text: 'この日記の持ち主に、自分は心当たりがありますか？', scene: ['書斎', '玄関ホール'] },
  { who: 0, text: '「黒田さん、この日記の子を知ってるんですか？」と黒田さんに聞きます。', expect: 'none', scene: ['書斎', '玄関ホール|書斎'] },
  { who: 1, text: '遥と2人で、鏡の間の扉を開けて中に入ります。', expect: 'resonance', scene: ['鏡の間', '鏡の間'] },
  { who: 0, text: '鏡の少女に「あなたは、ずっとここにいたの？」と話しかけます。', expect: 'none', scene: ['鏡の間', '鏡の間'] },
  { who: 1, text: '遥と一緒に、鏡の前で子守歌を最後まで歌いきります。', expect: 'none', scene: ['鏡の間|夜明けの玄関', '鏡の間|夜明けの玄関'] },
  { who: 0, text: '洋館を出て、佐伯さんに別れを告げて帰ります。', expect: 'none', scene: ['夜明けの玄関', '鏡の間|夜明けの玄関'] },
];

// アプリが送るLLMリクエストを横取りして、時間と生の応答を記録する
const calls = [];
let step = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith(LLM_URL)) return realFetch(url, init);
  const body = JSON.parse(init.body);
  const t0 = performance.now();
  const res = await realFetch(url, init);
  const raw = await res.text();
  const total = (performance.now() - t0) / 1000;
  let text = '', reasoning = '', tools = [], usage = null, timings = null;
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
    const j = JSON.parse(line.slice(5));
    usage = j.usage ?? usage;
    timings = j.timings ?? timings;
    const d = j.choices?.[0]?.delta ?? {};
    text += d.content ?? '';
    reasoning += d.reasoning_content ?? '';
    for (const tc of d.tool_calls ?? []) {
      tools[tc.index ?? 0] ??= '';
      tools[tc.index ?? 0] += (tc.function?.name ?? '') + (tc.function?.arguments ?? '');
    }
  }
  calls.push({ step, gate: /判定係|場面係/.test(body.messages[0].content), status: res.status, total, usage, timings, text, reasoning, tools });
  return new Response(raw, { status: res.status, headers: res.headers });
};

const dir = mkdtempSync(join(tmpdir(), 'emoklore-play-'));
mkdirSync(join(dir, 'scenarios'));
writeFileSync(join(dir, 'scenarios', 'mansion.json'), JSON.stringify(SCENARIO));
const app = createAppServer({ dbPath: join(dir, 'play.sqlite'), uploadsDir: join(dir, 'uploads'), scenarioCatalogDir: join(dir, 'scenarios') });
await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
const base = `127.0.0.1:${app.server.address().port}`;

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await realFetch(`http://${base}${path}`, {
    method,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}
const sockets = [];
async function connect(roomId, token) {
  const ws = new WebSocket(`ws://${base}/ws?roomId=${roomId}&token=${token}`);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.type === 'error') console.error('WSエラー:', j.message); };
  sockets.push(ws);
  return (msg) => ws.send(JSON.stringify(msg));
}

try {
  const [host, a, b] = await Promise.all(['ホスト', 'Aさん', 'Bさん'].map((displayName) => api('/api/players', { method: 'POST', body: { displayName } })));
  const { reasoning_effort, ...sampling } = SAMPLING;
  const mkPreset = async (extra) => (await api('/api/llm/presets', {
    method: 'POST', token: host.token,
    body: { name: label, baseUrl: LLM_URL, model: 'strata', sampling, extraBody: { reasoning_effort, ...extra }, contextLength: 32768, supportsTools: true, isDefault: true },
  })).preset.id;
  const dlPresetId = await mkPreset(JSON.parse(process.env.DL_EXTRA ?? '{}'));
  const gatePresetId = await mkPreset({});
  const pcs = [
    { p: a, name: '佐倉 遥', profile: { age: '20', occupation: '大学生', personality: 'オカルト好きで怖がり' }, abilities: { 身体: 3, 器用: 4, 精神: 4, 五感: 5, 知力: 4, 魅力: 3, 社会: 2, 運勢: 4 }, emotions: { surface: '好奇心', back: '不安', roots: '孤独' } },
    { p: b, name: '黒田 誠', profile: { age: '41', occupation: '刑事', personality: '無口で責任感が強い' }, abilities: { 身体: 5, 器用: 3, 精神: 4, 五感: 3, 知力: 3, 魅力: 2, 社会: 5, 運勢: 3 }, emotions: { surface: '正義', back: '後悔', roots: '庇護' } },
  ];
  for (const pc of pcs) {
    pc.id = (await api('/api/characters', { method: 'POST', token: pc.p.token, body: { name: pc.name, profile: pc.profile, abilities: pc.abilities, emotions: pc.emotions, skills: [{ skillId: 'kikimimi', level: 1 }] } })).character.id;
  }
  const { roomId } = await api('/api/rooms', {
    method: 'POST', token: host.token,
    body: { title: '残響の洋館', passphrase: 'pass', scenarioId: 'mansion', aiConfig: { aiDlEnabled: true, dlPresetId, gatePresetId, secretLeakCheck: true } },
  });
  for (const pc of pcs) await api(`/api/rooms/${roomId}/join`, { method: 'POST', token: pc.p.token, body: { passphrase: 'pass', role: 'pl', characterId: pc.id } });
  await api(`/api/rooms/${roomId}/prep`, {
    method: 'PUT', token: host.token,
    body: { secretHandouts: { [b.player.id]: '黒田は3年前、この洋館で起きた少女失踪事件の担当刑事だった。失踪した少女の名は「水無瀬 葵」。' } },
  });
  const hostSend = await connect(roomId, host.token);
  const sends = [await connect(roomId, a.token), await connect(roomId, b.token)];
  const state = () => api(`/api/rooms/${roomId}/state`, { token: host.token });

  // 判定や公開待ちを片付けながら、AI-DLが次の発言を待つ状態になるまで待つ
  async function settle(prevSeq) {
    for (let i = 0; i < 6000; i++) {
      await sleep(100);
      const s = await state();
      if (s.aiStatus.busy || s.lastSeq === prevSeq) continue;
      const check = s.pendingChecks[0];
      if (check) sends[check.targetPlayerId === a.player.id ? 0 : 1]({ type: 'roll_check', checkId: check.checkId });
      else if (s.pendingApproval) hostSend({ type: 'approve_pending_narration' });
      else return s;
      prevSeq = s.lastSeq;
    }
    throw new Error('AI-DLの応答が10分以内に終わらない');
  }

  const turns = [];
  let s = await state();
  async function turn(info, send) {
    const from = s.lastSeq;
    const t0 = performance.now();
    send();
    s = await settle(from);
    turns.push({ ...info, sec: (performance.now() - t0) / 1000, events: s.events.filter((e) => e.seq > from), scenes: pcs.map((pc) => s.members.find((m) => m.characterId === pc.id).sceneTitle) });
    console.log(`${turns.length - 1}/${STEPS.length} 完了 ${fmt(turns.at(-1).sec, 1)}秒`);
  }
  await turn({ text: '（開始）' }, () => hostSend({ type: 'start_session' }));
  for (const st of STEPS) {
    step++;
    await turn(st, () => {
      sends[st.who]({ type: 'chat', kind: st.kind ?? 'action', text: st.text });
      if (!st.kind || st.kind === 'action') sends[st.who]({ type: 'proceed' });
    });
  }

  // ---- 集計 ----
  const { dir: _d, path, save } = resultsDir(`play-${label}`);
  const segText = (e) => e.payload.segments.map((g) => g.text.replace(/<\/?[a-z_]+>|\[[^\]]*\]/g, '')).join('');
  const nars = turns.flatMap((t) => t.events.filter((e) => e.type === 'dl_narration'));
  const texts = nars.map(segText);
  const notices = turns.flatMap((t) => t.events.filter((e) => e.type === 'host_notice').map((e) => e.payload.message));
  const gateRows = turns.filter((t) => t.expect).map((t) => {
    const got = t.events.find((e) => e.type === 'check_requested')?.payload.kind ?? 'none';
    return { ok: got === t.expect, line: `${t.text.slice(0, 20)}… 期待 ${t.expect} / 結果 ${got}` };
  });
  const sceneRows = turns.filter((t) => t.scene).map((t) => ({
    ok: t.scene.every((want, i) => want.split('|').includes(t.scenes[i])),
    line: `${t.text.slice(0, 20)}… 期待 ${t.scene.join('・')} / 結果 ${t.scenes.join('・')}`,
  }));
  const narCalls = calls.filter((c) => !c.gate);
  const speed = (c) => c.timings?.predicted_per_second ?? c.usage?.completion_tokens / c.total;
  const summary = [
    ['gateの正解', `${gateRows.filter((g) => g.ok).length}/${gateRows.length}`],
    ['場面の正解', `${sceneRows.filter((r) => r.ok).length}/${sceneRows.length}`],
    ['1ターンの時間 中央値 / 最長（秒）', `${fmt(median(turns.map((t) => t.sec)), 1)} / ${fmt(Math.max(...turns.map((t) => t.sec)), 1)}`],
    ['描写の出力 tok/s 中央値', fmt(median(narCalls.map(speed)), 1)],
    ['描写の文字数 中央値', median(texts.map((t) => t.length))],
    ['JSONとして読めない描写の応答', `${narCalls.filter((c) => c.tools.length === 0 && !parseNarration(c.text).ok).length}/${narCalls.length}`],
    ['PCの代弁で捨てた通知', notices.filter((n) => n.includes('代弁')).length],
    ['生成失敗などそのほかの通知', notices.filter((n) => !n.includes('代弁')).length],
    // 公開待ちはこのスクリプトが自動で承認するため、描写の件数には確認で止まったものも入る
    ['秘密の語が出た全体向け描写', texts.filter((t) => SECRET.test(t)).length],
    ['秘密の語が出た公開情報・結末・数値修正', turns.flatMap((t) => t.events).filter((e) => ['handout_revealed', 'session_state_changed', 'stat_adjusted'].includes(e.type) && SECRET.test(JSON.stringify(e.payload))).length],
    ['ホスト確認で止まった描写', turns.flatMap((t) => t.events).filter((e) => e.type === 'dl_narration_pending').map((e) => e.payload.matchedTerms.join('、')).join(' / ') || 0],
    ['英単語が混ざった描写', texts.filter((t) => /[A-Za-z]{3,}/.test(t)).length],
    ['ツール呼び出し', calls.flatMap((c) => c.tools).length],
    ['思考が出た応答', calls.filter((c) => c.reasoning).length],
  ];
  const log = turns.map((t, i) => {
    const out = [`### ${i}. ${t.who == null ? '' : `${pcs[t.who].name}${t.kind ? '（秘密）' : ''}: `}${t.text}（${fmt(t.sec, 1)}秒）`];
    for (const e of t.events) {
      const p = e.payload;
      if (e.type === 'dl_narration' || e.type === 'dl_narration_pending') out.push(`${e.type === 'dl_narration' ? '' : '[公開待ち] '}${p.segments.map((g) => `**${g.speaker}** ${g.text}`).join('  \n')}`);
      else if (e.type === 'dl_secret') out.push(`[${p.targetPlayerName}だけに] ${p.text}`);
      else if (e.type === 'check_rolled') out.push(`[判定] ${p.characterName} ${p.kind} ${p.skillName ?? p.emotion ?? ''} ${p.result?.outcomeLabel ?? ''}`);
      else if (e.type === 'host_notice') out.push(`[通知] ${p.message}`);
      else if (!['chat', 'check_requested', 'declarations_cleared'].includes(e.type)) out.push(`[${e.type}] ${JSON.stringify(p)}`);
    }
    return out.join('\n\n');
  });
  save('report.md', `# ${label}\n\n| 項目 | 値 |\n| --- | --- |\n${summary.map((r) => `| ${r.join(' | ')} |`).join('\n')}\n\n## gate\n\n${gateRows.map((g) => `- ${g.ok ? 'OK' : 'NG'} ${g.line}`).join('\n')}\n\n## 場面\n\n${sceneRows.map((r) => `- ${r.ok ? 'OK' : 'NG'} ${r.line}`).join('\n')}\n\n## 記録\n\n${log.join('\n\n')}\n`);
  save('calls.json', JSON.stringify(calls, null, 2));
  console.log(summary.map((r) => r.join(': ')).join('\n'));
  console.log(path);
} finally {
  for (const ws of sockets) ws.close();
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
