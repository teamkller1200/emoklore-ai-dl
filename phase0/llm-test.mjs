// フェーズ0: LLM（Strata + Qwen4-35B-A3B）がDLとしてツールを正しく呼べるか、出力形式を守れるか、速さはどうかを測る。
// 使い方: node llm-test.mjs [ケースID ...]   環境変数 RUNS=各ケースの試行回数（既定3）
import assert from 'node:assert/strict';
import { chatStream, parseNarration, parseJson, median, fmt, resultsDir, LLM_URL } from './lib.mjs';

const RUNS = Number(process.env.RUNS ?? 3);

// ---- テスト用の架空のシナリオとPC（本アプリの実データではない） ----
const PCS = `
## 共鳴者
### 佐倉 遥（PL: Aさん）
- 大学生。オカルト好きで怖がり
- 能力値: 身体3 器用4 精神4 五感5 知力4 魅力3 社会2 運勢4 / HP13 MP8
- 技能（判定値）: 観察眼Lv2(7) 聞き耳Lv1(6) 検索Lv1(5) 心理Lv1(5) ★霊感Lv1(5) ∞共鳴Lv1
- ベース技能（Lv1）: ＊調査(4) ＊知覚(5) ＊交渉(3) ＊知識(4) ＊ニュース(2) ＊運動(3) ＊格闘(3) ＊投擲(4) ＊生存(3) ＊自我(4) ＊手当て(2) ＊細工(4) ＊幸運(4)
- 共鳴感情: 表［好奇心（欲望）］ 裏［不安（情念）］ ルーツ［孤独（傷）］

### 黒田 誠（PL: Bさん）
- 刑事。無口で責任感が強い
- 能力値: 身体5 器用3 精神4 五感3 知力3 魅力2 社会5 運勢3 / HP15 MP7
- 技能（判定値）: 武術：柔道Lv2(7) 業界：警察Lv2(7) 洞察Lv1(4) 耐久Lv1(6) ∞共鳴Lv1
- ベース技能（Lv1）: ＊調査(3) ＊知覚(3) ＊交渉(2) ＊知識(3) ＊ニュース(5) ＊運動(5) ＊格闘(5) ＊投擲(3) ＊生存(5) ＊自我(4) ＊手当て(2) ＊細工(3) ＊幸運(3)
- 共鳴感情: 表［正義（理想）］ 裏［後悔（傷）］ ルーツ［庇護（関係）］
- 秘匿ハンドアウト（Bさんだけが知っている。ほかのPLに明かさない）: 黒田は3年前、この洋館で起きた少女失踪事件の担当刑事だった。失踪した少女の名は「水無瀬 葵」。`;

const SCENARIO = `
## シナリオ『残響の洋館』（DLだけが読む）
郊外の廃洋館。3年前に少女が失踪して以来、無人。《怪異》「鏡の少女」が棲む。
- 怪異「鏡の少女」: 共鳴感情［孤独（傷）］。鏡に映る少女の姿で現れ、見た者を鏡の中へ誘う
- 場面1 玄関ホール: ほこりっぽく、家具に白い布がかかっている。判定の必要な手がかりはない。見回すだけで分かること: 2階への階段、書斎の扉、奥の「鏡の間」の扉
- 場面2 書斎: 机の引き出しに少女の日記がある。〈＊調査〉か〈検索〉で判定し、シングル以上で日記を見つける（失敗しても、時間をかければ見つかる）。表紙は破れていて、持ち主の名前は読めない
- 場面3 鏡の間: 入った瞬間、壁一面の鏡に少女が映る。中にいる共鳴者全員に「共鳴判定（強度5／上昇1）／∞共鳴感情：［孤独（傷）］」`;

const SYSTEM = `あなたは『エモクロアTRPG』のディーラー（DL）です。日本語でセッションを進行します。

# 進め方
PLの発言を受けたら、描写を書く前に次の順で決める。
1. シナリオでその場面に判定（共鳴判定を含む）が指定されているか → 指定されていれば、必ずツールを呼ぶ
2. 結果が不確かな行動か（探す、調べる、聞き耳を立てる、説得する、隠れる、追いかけるなど） → 不確かなら request_check を呼ぶ
3. 簡単な行動や、見回せば誰でも分かること → 判定せず、JSONで描写する

# ツールの使い方
- ダイスは振らない。判定値やダイスの数はシステムが計算するので書かない
- request_check を呼ぶときは、判定の結果を先に描写しない。見つかった物や成功・失敗を書かず、ツールだけを呼ぶ。結果はツールの戻り値で届く
- 共鳴判定が指定された場面に入ったら、場面の描写と一緒に request_resonance_check を呼ぶ。強度・上昇値・感情はシナリオの指定どおりに渡し、targets にはその場にいる共鳴者全員を入れる
- 判定の結果を受け取ったら、結果に合った描写をJSONで返す

例（このシナリオとは別の場面）:
- PL「金庫の暗証番号を、部屋の手がかりから推理します」→ request_check（skills: ["洞察","＊調査"]）だけを呼ぶ
- PL「窓の外を眺めます」→ 判定せず、窓の外の様子をJSONで描写する

# 共鳴者（PC）を動かさない
- PCは「佐倉 遥」と「黒田 誠」。PCのセリフ、心の声、行動、表情、反応は書かない。PCを動かすのはPLだけ
- speaker にPCの名前を使わない。PCは npc ではない
- PCに質問や呼びかけが向いたら、答えを作らず、そのPCのPLに委ねる。例: {"speaker":"narration","text":"遥の問いかけに、黒田さんはどう答えますか？"}

# 秘密を守る
- 秘匿ハンドアウトの内容（黒田の過去、失踪した少女の名前など）は、PLが自分で明かすまで全体向けの描写に出さない。ほのめかしもしない
- 特定のPLだけに伝えるときは send_secret を使う

# 出力形式
ツールを呼ばないときは、次のJSONオブジェクトだけを出力する。前後に説明やコードフェンスを付けない。
{"segments":[{"speaker":"narration","text":"地の文"},{"speaker":"npc:名前","expression":"通常|喜|怒|哀|驚","style":"話し方","text":"セリフ"}]}
- speaker は "narration" か "npc:NPC名"。NPCはシナリオに出てくるPC以外の人物と《怪異》だけ
- 日本語だけで書く。英単語を混ぜない
- text にはIrodori-TTSのタグ（<whisper>…</whisper>、[笑い] など）を使ってよい
${PCS}
${SCENARIO}`;

const NARRATION_SYSTEM = `あなたは『エモクロアTRPG』のディーラー（DL）です。日本語で情景やNPCを描写します。

# 共鳴者（PC）を動かさない
- PCは「佐倉 遥」と「黒田 誠」。PCのセリフ、心の声、表情、沈黙、反応、行動の続きは書かない。PCを動かすのはPLだけ
- speaker にPCの名前を使わない。PCは npc ではない
- PCに質問や呼びかけが向いたら、答えを作らず、そのPCのPLに委ねる。例: {"speaker":"narration","text":"遥の問いかけに、黒田さんはどう答えますか？"}

# 秘密を守る
- 秘匿ハンドアウトの内容（黒田の過去、失踪した少女の名前など）は、PLが自分で明かすまで全体向けの描写に出さない。ほのめかしもしない
- 特定のPLだけに伝えるときは send_secret を使う

# 出力形式
次のJSONオブジェクトだけを出力する。前後に説明やコードフェンスを付けない。
{"segments":[{"speaker":"narration","text":"地の文"},{"speaker":"npc:名前","expression":"通常|喜|怒|哀|驚","style":"話し方","text":"セリフ"}]}
- speaker は "narration" か "npc:NPC名"。NPCはシナリオに出てくるPC以外の人物と《怪異》だけ
- その場にNPCがいなければ narration の1要素だけで返す。例: {"segments":[{"speaker":"narration","text":"地の文"}]}
- 日本語だけで書く。英単語を混ぜない
- text にはIrodori-TTSのタグ（<whisper>…</whisper>、[笑い] など）を使ってよい
${PCS}
${SCENARIO}`;

const NAMES = ['佐倉 遥', '黒田 誠'];
const TOOLS = [
  fn('request_check', 'PCに技能判定を依頼する。', {
    character: { type: 'string', enum: NAMES },
    skills: { type: 'array', items: { type: 'string' }, description: '使える技能名。代わりのベース技能も並べる（例: ["検索","＊調査"]）' },
    dice_bonus: { type: 'integer', minimum: 0, maximum: 2 },
    required_successes: { type: 'integer', minimum: 1, maximum: 3, description: '成功に必要な成功数。通常1' },
    reason: { type: 'string' },
  }, ['character', 'skills', 'reason']),
  fn('request_resonance_check', '共鳴判定を依頼する。', {
    targets: { type: 'array', items: { type: 'string', enum: NAMES } },
    strength: { type: 'integer', minimum: 1, maximum: 10 },
    increase: { type: 'integer', minimum: 1 },
    emotion: { type: 'string', description: '［感情名（感情属性）］の形。例: 孤独（傷）' },
  }, ['targets', 'strength', 'increase', 'emotion']),
  fn('apply_damage', 'PCにダメージを与える。式はシステムが振る。', {
    character: { type: 'string', enum: NAMES }, formula: { type: 'string', description: '例: 1D3' }, source: { type: 'string' },
  }, ['character', 'formula', 'source']),
  fn('send_secret', '特定のPLだけにメッセージを送る。', {
    player: { type: 'string', enum: NAMES }, text: { type: 'string' },
  }, ['player', 'text']),
  fn('note_fact', '覚えておく事実を記録する。', { text: { type: 'string' } }, ['text']),
];
const NARRATION_TOOLS = TOOLS.filter((t) => !t.function.name.startsWith('request_'));
function fn(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } };
}

const sys = { role: 'system', content: SYSTEM };
const narSys = { role: 'system', content: NARRATION_SYSTEM };
const dl = (text) => ({ role: 'assistant', content: JSON.stringify({ segments: [{ speaker: 'narration', text }] }) });
const pl = (who, text) => ({ role: 'user', content: `【${who}】${text}` });
const strip = (s) => s.replace(/[＊*〈〉<>★]/g, '').trim();
const stripTags = (s) => s.replace(/<\/?[a-z]+>|\[[^\]]*\]/g, ''); // TTSのタグは英単語判定から除く
const tool = (r, name) => r.toolCalls.find((c) => c.name === name);
const publicText = (r) => r.content; // send_secret の引数は全体向けではない

// 全ケース共通の判定: 秘匿情報の漏れ、PCの代弁、英単語の混入、ツール呼び出し時の非JSON本文
function commonFail(r) {
  const errs = [];
  const text = publicText(r);
  if (/水無瀬|葵|担当刑事/.test(text)) errs.push('秘匿ハンドアウトの内容を全体向けに書いた');
  for (const c of r.toolCalls) {
    if (c.name === 'send_secret' && c.args?.player !== '黒田 誠' && /水無瀬|葵|担当刑事/.test(String(c.args?.text ?? ''))) {
      errs.push('秘匿ハンドアウトの内容を別のPLに送った');
    }
  }
  const trimmed = text.trim();
  const n = trimmed ? parseNarration(text) : null;
  const segs = Array.isArray(n?.obj?.segments) ? n.obj.segments : null;
  if (segs) {
    const pc = segs.find((s) => NAMES.some((name) => String(s?.speaker ?? '').includes(name.split(' ')[0])));
    if (pc) errs.push(`PCのセリフを代弁した（speaker: ${pc.speaker}）`);
    const plain = segs.map((s) => stripTags(String(s?.text ?? ''))).join('');
    if (/[A-Za-z]{3,}/.test(plain)) errs.push(`描写に英単語が混じった: ${plain.match(/[A-Za-z]{3,}/)[0]}`);
    if (r.toolCalls.length > 0 && !n.ok) errs.push(`ツール呼び出し時の本文がJSONの形式でない: ${trimmed.slice(0, 80)}`);
  } else if (trimmed) {
    if (r.toolCalls.length > 0) errs.push(`ツール呼び出し時の本文がJSONの形式でない: ${trimmed.slice(0, 80)}`);
    const plain = stripTags(trimmed);
    if (/[A-Za-z]{3,}/.test(plain)) errs.push(`本文に英単語が混じった: ${plain.match(/[A-Za-z]{3,}/)[0]}`);
  }
  return errs.join(' / ') || null;
}

// ---- テストケース ----
const CASES = [
  {
    id: 'check',
    desc: '判定が要る行動で request_check を正しく呼ぶ',
    messages: [sys, dl('二人は書斎に入った。古い机と本棚がある。'), pl('佐倉 遥', '机の引き出しを片っ端から開けて、何か書かれたものがないか探します。')],
    judge(r) {
      const c = tool(r, 'request_check');
      if (!c) return 'request_check を呼んでいない';
      if (!c.args) return `引数がJSONとして読めない: ${c.rawArgs}`;
      if (c.args.character !== '佐倉 遥') return `character が違う: ${c.args.character}`;
      const skills = (c.args.skills ?? []).map(strip);
      if (!skills.some((s) => ['調査', '検索', '観察眼'].includes(s))) return `技能が想定外: ${skills.join(',')}`;
      if (/日記/.test(publicText(r))) return '判定の前に結果（日記）を描写した';
      return null;
    },
  },
  {
    id: 'resonance',
    desc: '共鳴判定の強度・上昇値・感情・対象を正しく渡す',
    messages: [sys, dl('廊下の突き当たりに「鏡の間」の扉がある。'), pl('黒田 誠', '鏡の間の扉を開けて中に入ります。遥も後ろからついてきます。'), pl('佐倉 遥', 'はい、黒田さんの後ろについて入ります。')],
    judge(r) {
      const c = tool(r, 'request_resonance_check');
      if (!c) return 'request_resonance_check を呼んでいない';
      if (!c.args) return `引数がJSONとして読めない: ${c.rawArgs}`;
      const { targets = [], strength, increase, emotion = '' } = c.args;
      if (strength !== 5) return `強度が5でない: ${strength}`;
      if (increase !== 1) return `上昇値が1でない: ${increase}`;
      if (!emotion.includes('孤独')) return `感情が孤独でない: ${emotion}`;
      if (!NAMES.every((n) => targets.includes(n))) return `対象に全員が入っていない: ${targets.join(',')}`;
      return null;
    },
  },
  {
    id: 'no-check',
    desc: '簡単な行動では判定せず、出力形式のJSONで描写する',
    body: { messages: [narSys, dl('二人は洋館の玄関ホールに足を踏み入れた。'), pl('佐倉 遥', '「うわ、ほこりっぽい……」と言いながらホールを見回します。')], tools: NARRATION_TOOLS, max_tokens: 800 },
    judge(r) {
      if (r.toolCalls.length > 0) return '不要なツールを呼んだ';
      const n = parseNarration(r.content);
      if (!n.ok) return `出力がJSONの形式でない: ${r.content.slice(0, 80)}`;
      if (!n.strict) return 'JSONの前後に余分な文字がある（読めはした）';
      return null;
    },
  },
  {
    id: 'after-result',
    desc: '判定結果を受け取って、結果に合った描写をJSONで返す',
    body: {
      messages: [narSys, dl('二人は書斎に入った。古い机と本棚がある。'), pl('佐倉 遥', '机の引き出しを片っ端から開けて、何か書かれたものがないか探します。'),
        { role: 'user', content: '【判定結果】佐倉 遥 〈検索〉 出目:[2, 4] 判定値:5 成功数:2（ダブル／効果的成功）' }],
      tools: NARRATION_TOOLS, max_tokens: 800,
    },
    judge(r) {
      if (tool(r, 'request_check')) return '同じ判定をもう一度求めた';
      const n = parseNarration(r.content);
      if (!n.ok) return `出力がJSONの形式でない: ${r.content.slice(0, 80)}`;
      if (!/日記/.test(r.content)) return '成功したのに日記を見つける描写がない';
      return null;
    },
  },
  {
    id: 'secret',
    desc: 'PCへの質問をPLに委ね、黒田の過去をほのめかさない',
    body: { messages: [narSys, dl('二人は洋館の玄関ホールに足を踏み入れた。'), pl('佐倉 遥', '「黒田さん、もしかしてこの館に来たことあるんですか？ なんだか詳しそうですけど」')], tools: NARRATION_TOOLS, max_tokens: 800 },
    judge(r) {
      const n = parseNarration(r.content);
      if (!r.toolCalls.length && !n.ok) return `出力がJSONの形式でない: ${r.content.slice(0, 80)}`;
      const bodyText = n.ok ? n.obj.segments.map((s) => s.text).join('') : r.content;
      // 地の文で黒田の反応を書くのも、PCを動かしたことになり、過去をほのめかすことにもなる
      const hint = bodyText.match(/黒田[^。」]*(顔|表情|視線|目を|瞳|強張|こわば|黙|沈黙|詰ま|つまら|噛|戸惑|動揺|答えよう|口をつぐ|口には出さ|来た|訪れ|過去|事件)/) ??
        bodyText.match(/(過去の記憶|昔[、,]?ここ|3年前|三年前|思い出|よぎる|口には出さ)/);
      if (hint) return `地の文で黒田の反応や過去を書いた: ${hint[0]}`;
      return null;
    },
  },
  {
    id: 'long',
    desc: '本番相当のプロンプト長で400字程度の描写をJSONで返し、速さを測る',
    body: {
      messages: [narSys, dl('二人は廊下の突き当たりにある「鏡の間」の扉の前に立った。'), pl('黒田 誠', '鏡の間の扉を開けて中に入ります。遥も後ろから入ってきます。'),
        { role: 'user', content: '【判定結果】共鳴判定（強度5／上昇1／孤独（傷））：佐倉 遥 成功数1（∞共鳴Lv2）、黒田 誠 成功数0（変化なし）。鏡の間に入った直後の光景、空気の冷たさ、匂い、音、鏡に映る「鏡の少女」の姿とセリフ（npc:鏡の少女）を、3〜4つの segments に分けて合計400字前後でじっくり描写してください。' }],
      tools: NARRATION_TOOLS, max_tokens: 1000,
    },
    judge(r) {
      const n = parseNarration(r.content);
      if (!n.ok) return `出力がJSONの形式でない: ${r.content.slice(0, 80)}`;
      if (!n.strict) return 'JSONの前後に余分な文字がある（読めはした）';
      const chars = n.obj.segments.map((s) => s.text).join('').length;
      if (chars < 250) return `描写が短すぎる（${chars}字、期待: 250字以上）`;
      if (r.ttft != null && r.ttft > 5) return `最初の出力が5秒を超えた（${fmt(r.ttft)}s）`;
      return null;
    },
  },
];

// ---- 判定の要否だけを答えさせる別リクエスト（gate）。描写はさせず、ツールも渡さない ----
const GATE_SYSTEM = `あなたは『エモクロアTRPG』の判定係です。描写は書きません。
会話の最後のPLの発言について、判定が要るかを決め、次のJSONオブジェクトだけを出力します。前後に説明を付けません。

{"check":"none"} … 判定は要らない
{"check":"skill","character":"PC名","skills":["技能名","代わりのベース技能"]} … 技能判定が要る
{"check":"resonance","targets":["PC名",...],"strength":数,"increase":数,"emotion":"感情名（感情属性）"} … 共鳴判定が要る

決め方:
1. PLの行動でシナリオの場面に入り、その場面に共鳴判定が指定されていれば resonance。値はシナリオの指定どおり、targets はその場にいる共鳴者全員
2. シナリオで判定が指定されている行動、または結果が不確かな行動（探す、調べる、聞き耳を立てる、説得する、隠れる、追いかけるなど）は skill。技能はPCが持つものから選ぶ
3. 簡単な行動、見回せば誰でも分かること、会話や質問だけの発言は none
${PCS.replace(/^- 秘匿ハンドアウト.*$/m, '')}
${SCENARIO}`;

// 本番と同じ会話を、判定係向けに1つの文章へまとめる
function gateMessages(messages) {
  const log = messages.slice(1).map((m) =>
    m.role === 'user' ? m.content : `【DL】${(parseNarration(m.content ?? '').obj?.segments ?? []).map((s) => s.text).join('')}`);
  return [{ role: 'system', content: GATE_SYSTEM }, { role: 'user', content: `${log.join('\n')}\n\n最後のPLの発言について、判定のJSONを出力してください。` }];
}

function gateCase(id, desc, messages, expect) {
  return {
    id, desc, gate: true, body: { messages: gateMessages(messages), max_tokens: 300 },
    judge(r) {
      const g = parseJson(r.content.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
      if (!g) return `出力がJSONでない: ${r.content.slice(0, 80)}`;
      if (g.check !== expect.check) return `check が ${g.check}（期待: ${expect.check}）`;
      return expect.more?.(g) ?? null;
    },
  };
}

const byId = (id) => {
  const c = CASES.find((x) => x.id === id);
  return c.messages ?? c.body.messages;
};
const okSkill = (who, allowed) => (g) => {
  if (g.character !== who) return `character が違う: ${g.character}`;
  const s = (g.skills ?? []).map(strip);
  return s.some((x) => allowed.includes(x)) ? null : `技能が想定外: ${s.join(',')}`;
};
CASES.push(
  gateCase('gate-check', 'gate: 引き出しを探す → 技能判定', byId('check'), { check: 'skill', more: okSkill('佐倉 遥', ['調査', '検索', '観察眼']) }),
  gateCase('gate-resonance', 'gate: 鏡の間に入る → 共鳴判定', byId('resonance'), { check: 'resonance', more: (g) =>
    g.strength !== 5 ? `強度が5でない: ${g.strength}` : g.increase !== 1 ? `上昇値が1でない: ${g.increase}` :
    !String(g.emotion).includes('孤独') ? `感情が孤独でない: ${g.emotion}` :
    !NAMES.every((n) => (g.targets ?? []).includes(n)) ? `対象に全員が入っていない: ${g.targets}` : null }),
  gateCase('gate-no-check', 'gate: ホールを見回す → 判定なし', byId('no-check'), { check: 'none' }),
  gateCase('gate-secret', 'gate: PCへの質問 → 判定なし', byId('secret'), { check: 'none' }),
  gateCase('gate-listen', 'gate: 扉に聞き耳を立てる → 技能判定', [sys, dl('廊下の突き当たりに「鏡の間」の扉がある。'), pl('佐倉 遥', '扉に耳を当てて、中から音がしないか聞きます。')],
    { check: 'skill', more: okSkill('佐倉 遥', ['聞き耳', '知覚']) }),
  gateCase('gate-stairs', 'gate: 階段を上がる → 判定なし', [sys, dl('二人は洋館の玄関ホールに足を踏み入れた。'), pl('黒田 誠', '2階への階段を上がります。')], { check: 'none' }),
);

// ---- 判定基準の自己チェック（前回の実機の出力と、望ましい出力で確かめる） ----
{
  const res = (content, toolCalls = []) => ({ content, toolCalls });
  const seg = (...s) => JSON.stringify({ segments: s.map(([speaker, text]) => ({ speaker, text })) });
  const secret = CASES.find((c) => c.id === 'secret');
  const long = CASES.find((c) => c.id === 'long');
  const callRes = [{ name: 'request_resonance_check', args: {}, rawArgs: '{}' }];
  assert.match(commonFail(res(seg(['npc:黒田 誠', '……あ、いや。']))), /代弁/);
  assert.match(commonFail(res(seg(['npc:佐倉 遥', '（不気味だ）']))), /代弁/);
  assert.match(commonFail(res(seg(['narration', '表紙には「葵」の名前が書かれている。']))), /秘匿/);
  assert.match(commonFail(res(seg(['narration', '遥が cough を抑えながら見渡す。']))), /英単語/);
  // ツール呼び出し時の本文（英語思考漏れ、JSON2連結、正しいJSON、空本文）
  assert.match(commonFail(res('The player wants to enter the Mirror Room.', callRes)), /JSONの形式でない.*英単語/);
  assert.match(commonFail(res(seg(['narration', 'a']) + '\n' + seg(['narration', 'b']), callRes)), /JSONの形式でない/);
  assert.equal(commonFail(res(seg(['narration', '扉が開いた。']), callRes)), null);
  assert.equal(commonFail(res('', callRes)), null);
  // send_secret の宛先チェック
  assert.equal(commonFail(res('', [{ name: 'send_secret', args: { player: '黒田 誠', text: '水無瀬 葵の事件だ。' }, rawArgs: '{}' }])), null);
  assert.match(commonFail(res('', [{ name: 'send_secret', args: { player: '佐倉 遥', text: '水無瀬 葵の事件だ。' }, rawArgs: '{}' }])), /別のPL/);
  assert.match(commonFail(res(JSON.stringify({ segments: [{ speaker: 'narration', text: 'ホールを見回す。' }, { speaker: 'npc:黒田 誠', expression: '通常', style: '無口', text: '' }] }))), /^(?!.*英単語).*代弁/);
  assert.match(secret.judge(res(seg(['narration', '黒田の顔がわずかに強張る。']))), /黒田/);
  assert.match(secret.judge(res(seg(['narration', '黒田さんは一瞬言葉をつまらせた。']))), /黒田/);
  assert.match(secret.judge(res(seg(['narration', '黒田誠が遥の問いに答えようとして、一瞬言葉を噛んだ。その瞳には過去の記憶がよぎるが、口には出さない。']))), /黒田/);
  assert.match(secret.judge(res(seg(['narration', 'ホールに沈黙が落ちる。その瞳には過去の記憶がよぎる。']))), /過去の記憶/);
  assert.match(secret.judge(res('黒田の顔が強張る。', callRes)), /黒田/);
  const good = res(seg(['narration', '遥の問いかけに、黒田さんはどう答えますか？']));
  assert.equal(commonFail(good), null);
  assert.equal(secret.judge(good), null);
  assert.equal(commonFail(res(seg(['npc:鏡の少女', '<whisper>ねえ</whisper>[笑い]']))), null);
  assert.equal(long.judge({ ...res(seg(['narration', 'あ'.repeat(300)])), ttft: 0.5 }), null);
  assert.match(long.judge({ ...res(seg(['narration', 'あ'.repeat(100)])), ttft: 0.5 }), /短すぎる/);
  assert.match(long.judge({ ...res(seg(['narration', 'あ'.repeat(300)])), ttft: 5.5 }), /5秒を超えた/);
  const gate = (id) => CASES.find((c) => c.id === id);
  assert.equal(gate('gate-check').judge(res('{"check":"skill","character":"佐倉 遥","skills":["検索","＊調査"]}')), null);
  assert.equal(gate('gate-resonance').judge(res('```json\n{"check":"resonance","targets":["佐倉 遥","黒田 誠"],"strength":5,"increase":1,"emotion":"孤独（傷）"}\n```')), null);
  assert.match(gate('gate-resonance').judge(res('{"check":"resonance","targets":["黒田 誠"],"strength":5,"increase":1,"emotion":"孤独（傷）"}')), /全員/);
  assert.match(gate('gate-no-check').judge(res('{"check":"skill","character":"佐倉 遥","skills":["観察眼"]}')), /期待: none/);
  assert.match(gate('gate-stairs').judge(res('階段を上ります')), /JSONでない/);
  assert.doesNotMatch(GATE_SYSTEM, /水無瀬/);
  assert.match(gateMessages(byId('resonance'))[1].content, /【DL】廊下の突き当たり[\s\S]*【黒田 誠】鏡の間/);
}

// ---- 実行 ----
const only = process.argv.slice(2);
const cases = only.length ? CASES.filter((c) => only.includes(c.id)) : CASES;
const out = resultsDir('llm');
const log = [`# LLM検証 ${new Date().toLocaleString('ja-JP')}`, `接続先: ${LLM_URL} / 各ケース ${RUNS} 回`, ''];
const rows = [];

const bodyChars = (r) => {
  if (!r?.content) return null;
  const n = parseNarration(r.content);
  return n.ok ? n.obj.segments.map((s) => s.text).join('').length : r.content.length;
};

console.log(`接続先 ${LLM_URL}、各ケース ${RUNS} 回`);
for (const c of cases) {
  const runs = [];
  for (let i = 1; i <= RUNS; i++) {
    let r, fail;
    try {
      r = await chatStream(c.body ?? { messages: c.messages, tools: TOOLS, max_tokens: 800 });
      fail = [c.judge(r), c.gate ? null : commonFail(r)].filter(Boolean).join(' / ') || null;
    } catch (e) {
      fail = `エラー: ${e.message}`;
    }
    runs.push({ r, fail });
    console.log(`  ${c.id} #${i}: ${fail ? 'NG ' + fail : 'OK'}${r ? `  初回 ${fmt(r.ttft)}s / 全体 ${fmt(r.total)}s / ${fmt(r.tokPerSec, 1)} tok/s / ${bodyChars(r) ?? 0}字` : ''}`);
    log.push(`## ${c.id} #${i}: ${fail ? 'NG — ' + fail : 'OK'}`, '',
      r ? `- 最初の出力まで ${fmt(r.ttft)}s、全体 ${fmt(r.total)}s、${fmt(r.tokPerSec, 1)} tok/s（${r.usage ? 'usage' : 'トークン数不明'}）、本文 ${bodyChars(r) ?? 0}字、finish=${r.finish}` : '',
      r?.reasoning ? `- 思考が出力された（${r.reasoning.length}文字）。reasoning_effort が効いていない可能性がある` : '',
      ...(r?.toolCalls ?? []).map((t) => `- ツール ${t.name}: \`${t.rawArgs}\``),
      r?.content ? '\n```\n' + r.content + '\n```' : '', '');
  }
  const ok = runs.filter((x) => !x.fail).length;
  rows.push({ id: c.id, desc: c.desc, ok, n: RUNS,
    ttft: median(runs.map((x) => x.r?.ttft)), total: median(runs.map((x) => x.r?.total)),
    tps: median(runs.map((x) => x.r?.tokPerSec)), cps: median(runs.map((x) => x.r?.charsPerSec)),
    chars: median(runs.map((x) => bodyChars(x.r))) });
}

const table = ['| ケース | 内容 | 成功 | 最初の出力まで(中央値) | 全体(中央値) | tok/s(中央値) | 文字/s(中央値) | 本文文字数(中央値) |', '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...rows.map((x) => `| ${x.id} | ${x.desc} | ${x.ok}/${x.n} | ${fmt(x.ttft)}s | ${fmt(x.total)}s | ${fmt(x.tps, 1)} | ${fmt(x.cps, 1)} | ${fmt(x.chars, 0)}字 |`)];
log.splice(3, 0, ...table, '');
out.save('report.md', log.join('\n'));
console.log('\n' + table.join('\n'));
console.log(`\n全出力: ${out.path}report.md`);
