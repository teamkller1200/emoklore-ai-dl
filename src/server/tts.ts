import type { DatabaseSync } from 'node:sqlite';
import { stripTtsTags } from './ai/parser.ts';
import type { NarrationSegment, SessionEventRecord } from './events.ts';

export interface Voice {
  caption: string;
  text: string; // audio で話している言葉
  audio: string; // WAVのbase64
}

export interface SpeechClip {
  eventId: string;
  speaker: string;
  expression?: string;
  audio: string; // mp3のbase64
}

// 感情のこもった文を見本にすると、その話し方が以後の読み上げにも移る
export const SAMPLE_TEXT = '窓の外では、静かに雨が降り続いている。';
const DL_CAPTION = '落ち着いた低めの大人の声。温かみのある響きで、言葉がはっきりと聞き取りやすい。';
const MOOD: Record<string, string> = { 喜: '嬉しそうに', 怒: '怒って', 哀: '悲しそうに', 驚: '驚いて' };

// irodori-cpuは、登録していない声では1回に1文しか受け付けない
export function splitForSpeech(text: string): string[] {
  return stripTtsTags(text)
    .replace(/[\p{sc=Han}々]+《([ぁ-ゖァ-ヺー]+)》/gu, '$1') // ルビをそのまま渡すと、漢字と読みの両方が読まれる
    .replace(/[「」『』《》【】〈〉｜*]/g, '')
    .split(/(?<=[。｡．！？!?])(?![。｡．！？!?])|(?<=\.)\s|\n/)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
}

// cause が付くのは、サーバーから応答がなかったときだけ
export async function synthesize(url: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(60_000);
  let res: Response;
  try {
    res = await fetch(`${url}/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'irodori-tts-v5-pdd4', codec_decoder: 'w768-48k', voice: 'none', ...body }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (res.ok) return Buffer.from(await res.arrayBuffer()).toString('base64');
  } catch (err) {
    throw new Error(`読み上げサーバー（${url}）が応答しません`, { cause: err });
  }
  throw new Error(`読み上げサーバーがエラーを返しました（HTTP ${res.status}）: ${(await res.text()).slice(0, 200)}`);
}

export function isWav(audio: string): boolean {
  const head = Buffer.from(audio.slice(0, 16), 'base64').toString('latin1');
  return head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE';
}

export async function makeSample(url: string, caption: string, signal?: AbortSignal): Promise<Voice> {
  const audio = await synthesize(url, { input: SAMPLE_TEXT, voice_caption: caption, response_format: 'wav' }, signal);
  // 音声でないものを保存すると、接続先を直しても声が壊れたままになる
  if (!isWav(audio)) throw new Error(`読み上げサーバー（${url}）の応答がWAVではありません`);
  return { caption, text: SAMPLE_TEXT, audio };
}

export const speakWith = (
  url: string,
  voice: Pick<Voice, 'text' | 'audio'>,
  input: string,
  instructions = '',
  signal?: AbortSignal,
): Promise<string> =>
  synthesize(
    url,
    {
      input,
      ...(instructions ? { instructions } : {}),
      original_audio: voice.audio,
      original_text: voice.text,
      response_format: 'mp3',
    },
    signal,
  );

const speakerName = (speaker: string): string => speaker.replace(/^npc:/i, '').trim();
// DLの声は全ルームで共通
const voiceScope = (sessionId: string, speaker: string): string | null => (speaker === 'narration' ? null : sessionId);

export function loadVoice(db: DatabaseSync, sessionId: string, speaker: string): Voice | undefined {
  return db
    .prepare('SELECT caption, text, audio FROM voices WHERE session_id IS ? AND speaker = ?')
    .get(voiceScope(sessionId, speaker), speaker) as Voice | undefined;
}

export function saveVoice(db: DatabaseSync, sessionId: string, speaker: string, voice: Voice): void {
  const scope = voiceScope(sessionId, speaker);
  db.prepare('DELETE FROM voices WHERE session_id IS ? AND speaker = ?').run(scope, speaker);
  db.prepare('INSERT INTO voices (session_id, speaker, caption, text, audio) VALUES (?, ?, ?, ?, ?)').run(
    scope,
    speaker,
    voice.caption,
    voice.text,
    voice.audio,
  );
}

function defaultCaptions(db: DatabaseSync, sessionId: string): Map<string, string> {
  const row = db
    .prepare('SELECT sc.npcs_json FROM sessions s JOIN scenarios sc ON sc.id = s.scenario_id WHERE s.id = ?')
    .get(sessionId) as { npcs_json: string } | undefined;
  const npcs = JSON.parse(row?.npcs_json || '[]') as Array<{ name: string; note?: string; voice?: string }>;
  return new Map([
    ['narration', DL_CAPTION],
    ...npcs.map((n): [string, string] => [n.name, n.voice || `${n.name}の声。${n.note ?? ''}`.slice(0, 100)]),
  ]);
}

export function listVoices(
  db: DatabaseSync,
  sessionId: string,
): Array<{ speaker: string; caption: string; audio: string | null }> {
  const captions = defaultCaptions(db, sessionId);
  const saved = db.prepare('SELECT speaker FROM voices WHERE session_id = ?').all(sessionId) as Array<{ speaker: string }>;
  return [...new Set([...captions.keys(), ...saved.map((v) => v.speaker)])].map((speaker) => {
    const voice = loadVoice(db, sessionId, speaker);
    return { speaker, caption: voice?.caption ?? captions.get(speaker) ?? '', audio: voice?.audio ?? null };
  });
}

export class SpeechQueue {
  private readonly db: DatabaseSync;
  private readonly getUrl: () => string;
  private readonly send: (sessionId: string, clip: SpeechClip) => void;
  private readonly notify: (sessionId: string, message: string) => void;
  private readonly abort = new AbortController();
  private readonly failing = new Set<string>();
  private tail: Promise<void> = Promise.resolve();

  constructor(
    db: DatabaseSync,
    getUrl: () => string,
    send: (sessionId: string, clip: SpeechClip) => void,
    notify: (sessionId: string, message: string) => void,
  ) {
    this.db = db;
    this.getUrl = getUrl;
    this.send = send;
    this.notify = notify;
  }

  dispose(): void {
    this.abort.abort();
  }

  enqueue(ev: SessionEventRecord): void {
    if (ev.payload.isRuleAnswer === true) return;
    const session = this.db.prepare('SELECT state FROM sessions WHERE id = ?').get(ev.sessionId) as { state: string };
    // 結末の描写は、終了の処理のあとに届く
    if (session.state !== 'playing' && session.state !== 'ended') return;
    this.tail = this.tail.then(() => this.speak(ev));
  }

  // 作り直し・巻き戻し・書き換え・ストップ・ルームの削除があったら、残りの文は読まない
  private isCurrent(ev: SessionEventRecord): boolean {
    if (this.abort.signal.aborted || !this.getUrl()) return false;
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM events e WHERE e.id = ? AND e.invalidated = 0 AND NOT EXISTS (
             SELECT 1 FROM events x
             WHERE x.session_id = e.session_id AND x.seq > e.seq AND x.invalidated = 0
               AND (x.type = 'stop_signal'
                 OR (x.type = 'dl_narration_edited' AND json_extract(x.payload_json, '$.targetEventId') = e.id)))`,
        )
        .get(ev.id),
    );
  }

  private async ensureVoice(sessionId: string, speaker: string): Promise<Voice> {
    const saved = loadVoice(this.db, sessionId, speaker);
    if (saved) return saved;
    const caption = defaultCaptions(this.db, sessionId).get(speaker) ?? `${speaker}の声。`;
    const made = await makeSample(this.getUrl(), caption, this.abort.signal);
    // 作っている間にホストが声を選んでいたら、そちらを使う
    const chosen = loadVoice(this.db, sessionId, speaker);
    if (chosen) return chosen;
    saveVoice(this.db, sessionId, speaker, made);
    return made;
  }

  private async speak(ev: SessionEventRecord): Promise<void> {
    for (const seg of ev.payload.segments as NarrationSegment[]) {
      const instructions = [seg.style, MOOD[seg.expression ?? '']].filter(Boolean).join('、');
      for (const text of splitForSpeech(seg.text)) {
        if (!this.isCurrent(ev)) return;
        try {
          const voice = await this.ensureVoice(ev.sessionId, speakerName(seg.speaker));
          const audio = await speakWith(this.getUrl(), voice, text, instructions, this.abort.signal);
          if (!this.isCurrent(ev)) return;
          this.failing.delete(ev.sessionId);
          this.send(ev.sessionId, { eventId: ev.id, speaker: seg.speaker, expression: seg.expression, audio });
        } catch (err) {
          if (!this.isCurrent(ev)) return;
          const error = err as Error;
          if (!this.failing.has(ev.sessionId)) {
            this.failing.add(ev.sessionId);
            this.notify(ev.sessionId, `${error.message}。文字だけで続けます`);
          }
          // 応答がなければ、残りの文も失敗する
          if (error.cause) return;
        }
      }
    }
  }
}
