import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_SKILLS,
  EMOTIONS,
  calcSkillThreshold,
  findEmotion,
} from '../../rules/client.ts';
import type { Condition } from '../../rules/client.ts';
import {
  api,
  connectRoomSocket,
  getStoredToken,
  type MemberSummary,
  type RoomSnapshot,
  type SavedCharacter,
  type SessionEvent,
} from '../api.ts';

interface SessionViewProps {
  roomId: string;
  onExit: () => void;
}

const MEMBER_COLORS = ['#e5b45a', '#6fb3d9', '#8fcf8a', '#d98be0', '#f0a04b'];
const ALL_CONDITIONS: Condition[] = ['気絶', '失神', '心肺停止', '死亡', '逸脱', '憑依'];

type ChatKind = 'rp' | 'action' | 'secret_to_dl' | 'rule_question';

const CHAT_KIND_META: Record<
  ChatKind,
  { label: string; colorVar: string; placeholder: (name?: string) => string }
> = {
  rp: {
    label: 'RP',
    colorVar: 'var(--msg-rp)',
    placeholder: (name) => (name ? `${name}のセリフや描写を書く` : 'RPを書く'),
  },
  action: {
    label: '行動宣言',
    colorVar: 'var(--msg-action)',
    placeholder: (name) => (name ? `${name}としてどうするかを書く` : '行動宣言を書く'),
  },
  secret_to_dl: {
    label: 'DLへ秘密',
    colorVar: 'var(--msg-secret)',
    placeholder: () => 'DLだけに伝える秘密を書く',
  },
  rule_question: {
    label: 'ルール質問',
    colorVar: 'var(--msg-rule-question)',
    placeholder: () => 'ルールの質問を書く',
  },
};

function normalizeChatKind(value: unknown): ChatKind {
  if (value === 'action' || value === 'secret_to_dl' || value === 'rule_question') return value;
  return 'rp';
}

function emotionCategory(name: string): string {
  return findEmotion(name)?.category ?? '傷';
}

function isFullCharacter(
  ch: MemberSummary['character'],
): ch is SavedCharacter {
  return Boolean(ch && 'abilities' in ch);
}

function diceFaceClass(val: number, threshold: number): string {
  if (val === 1) return 'dice-face dice-crit';
  if (val === 10) return 'dice-face dice-fumble';
  if (val <= threshold) return 'dice-face dice-hit';
  return 'dice-face dice-miss';
}

export function SessionView({ roomId, onExit }: SessionViewProps) {
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [volume, setVolume] = useState(70);
  const [hostOpen, setHostOpen] = useState(false);
  const [hostTab, setHostTab] = useState<'narration' | 'check' | 'stat' | 'rewind' | 'manage'>('narration');

  // 入力欄
  const [msgKind, setMsgKind] = useState<ChatKind>('action');
  const [msgText, setMsgText] = useState('');
  const [useHarmony, setUseHarmony] = useState(false);

  // ホスト操作: 描写
  const [narScene, setNarScene] = useState('');
  const [narSpeaker, setNarSpeaker] = useState('narration');
  const [narExpr, setNarExpr] = useState('通常');
  const [narText, setNarText] = useState('');

  // ホスト操作: 判定依頼
  const [reqKind, setReqKind] = useState<'skill' | 'resonance'>('skill');
  const [reqTargetId, setReqTargetId] = useState('');
  const [reqSkillId, setReqSkillId] = useState('kikimimi');
  const [reqSpecialty, setReqSpecialty] = useState('');
  const [reqBonus, setReqBonus] = useState(0);
  const [reqNeed, setReqNeed] = useState(1);
  const [reqStrength, setReqStrength] = useState(5);
  const [reqIncrease, setReqIncrease] = useState(1);
  const [reqEmotion, setReqEmotion] = useState(EMOTIONS[0]?.name ?? '孤独');
  const [reqReason, setReqReason] = useState('');

  // ホスト操作: 数値修正
  const [statCharId, setStatCharId] = useState('');
  const [statHp, setStatHp] = useState('');
  const [statMp, setStatMp] = useState('');
  const [statRes, setStatRes] = useState('');
  const [statKonjo, setStatKonjo] = useState('');
  const [statConds, setStatConds] = useState<Condition[]>([]);
  const [statReason, setStatReason] = useState('');

  // ホスト操作: 秘密送信 & 引き継ぎ
  const [secretTargetId, setSecretTargetId] = useState('');
  const [secretText, setSecretText] = useState('');
  const [handoverTargetId, setHandoverTargetId] = useState('');
  const [issuedCode, setIssuedCode] = useState('');

  const socketRef = useRef<{ send: (p: Record<string, unknown>) => void; close: () => void } | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setError('認証トークンがありません。ロビーから入り直してください');
      return;
    }
    const conn = connectRoomSocket(roomId, token, {
      onSnapshot: (snap) => {
        setSnapshot(snap);
        setError('');
      },
      onError: (msg) => setError(msg),
      onStatus: (ok) => setConnected(ok),
    });
    socketRef.current = conn;
    return () => {
      conn.close();
      socketRef.current = null;
    };
  }, [roomId]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [snapshot?.events.length]);

  const colorMap = useMemo(() => {
    const map = new Map<string, string>();
    snapshot?.members.forEach((m, i) => {
      map.set(m.playerId, MEMBER_COLORS[i % MEMBER_COLORS.length]!);
    });
    return map;
  }, [snapshot?.members]);

  if (!snapshot) {
    return (
      <div className="page-shell">
        <div className="page-container" style={{ maxWidth: 640 }}>
          {error ? <div className="error-box">{error}</div> : <div style={{ color: 'var(--text-muted)' }}>セッションを読み込んでいます…</div>}
          <button className="btn" type="button" onClick={onExit} style={{ alignSelf: 'flex-start' }}>ロビーへ戻る</button>
        </div>
      </div>
    );
  }

  const isHost = snapshot.viewer.role === 'host';
  const isSpectator = snapshot.viewer.role === 'spectator';
  const selfMember = snapshot.members.find((m) => m.playerId === snapshot.viewer.playerId);
  const selfChar = selfMember && isFullCharacter(selfMember.character) ? selfMember.character : null;
  const selfState = selfChar?.state ?? null;
  const others = snapshot.members.filter((m) => m.playerId !== snapshot.viewer.playerId && m.character);
  const plWithChar = snapshot.members.filter((m) => m.characterId);
  const allSkills = [...DEFAULT_SKILLS, ...snapshot.customSkills];

  const activePending =
    snapshot.pendingChecks.find((c) => c.targetPlayerId === snapshot.viewer.playerId) ??
    snapshot.pendingChecks[0] ??
    null;
  const lastRolledEvent = !activePending
    ? [...snapshot.events].reverse().find((e) => e.type === 'check_rolled') ?? null
    : null;

  const secretMessages = snapshot.events.filter((e) => e.type === 'dl_secret');

  const send = (payload: Record<string, unknown>) => {
    setError('');
    socketRef.current?.send(payload);
  };

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!msgText.trim()) return;
    send({ type: 'chat', kind: msgKind, text: msgText.trim() });
    setMsgText('');
  };

  const handleCopyInvite = async () => {
    const inviteUrl = `${location.origin}/?room=${encodeURIComponent(roomId)}`;
    await navigator.clipboard.writeText(inviteUrl);
    setNotice('招待URLをコピーしました');
  };

  const handleExportLog = async (format: 'txt' | 'html', includeSecrets: boolean) => {
    try {
      const content = await api.exportRoomLog(roomId, format, includeSecrets);
      const blob = new Blob([content], { type: format === 'html' ? 'text/html' : 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${snapshot.session.title}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : '書き出しに失敗しました');
    }
  };

  const handleIssueHandover = async () => {
    const target = handoverTargetId || snapshot.members.find((m) => m.playerId !== snapshot.viewer.playerId)?.playerId;
    if (!target) return;
    try {
      const res = await api.issueHandover(roomId, target);
      setIssuedCode(res.code);
    } catch (err) {
      setError(err instanceof Error ? err.message : '引き継ぎコードの発行に失敗しました');
    }
  };

  const renderEvent = (ev: SessionEvent) => {
    const p = ev.payload;
    if (ev.type === 'dl_narration') {
      const segs = Array.isArray(p.segments) ? (p.segments as Array<{ speaker: string; expression?: string; text: string }>) : [];
      return (
        <div key={ev.id} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {segs.map((seg, i) => {
            if (seg.speaker === 'narration') {
              return <p key={i} className="narration-text">{seg.text}</p>;
            }
            const npcName = seg.speaker.replace(/^npc:/, '');
            const npc = snapshot.npcs.find((n) => n.name === npcName);
            return (
              <div key={i} className="log-speech">
                <div className="log-avatar">
                  {npc?.avatarUrl ? <img src={npc.avatarUrl} alt={npcName} /> : (npc?.initial ?? npcName.slice(0, 1))}
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {npcName}{seg.expression ? ` ／ ${seg.expression}` : ''}
                  </div>
                  <div style={{ fontSize: 16 }}>{seg.text}</div>
                </div>
              </div>
            );
          })}
        </div>
      );
    }

    if (ev.type === 'chat') {
      const pid = String(p.playerId ?? '');
      const color = colorMap.get(pid) ?? 'var(--gold)';
      const who = String(p.characterName ?? p.playerName ?? '');
      const member = snapshot.members.find((m) => m.playerId === pid);
      const kind = normalizeChatKind(p.kind);
      return (
        <div key={ev.id} className={kind === 'secret_to_dl' ? 'log-speech log-speech-secret' : 'log-speech'}>
          <div className="log-avatar" style={{ background: color, color: '#121212' }}>
            {member?.character?.avatarUrl ? <img src={member.character.avatarUrl} alt={who} /> : who.slice(0, 1)}
          </div>
          <div>
            <div className="chat-header">
              <span style={{ color }}>{who}</span>
              <span className={`chat-kind-tag chat-kind-${kind}`}>{CHAT_KIND_META[kind].label}</span>
            </div>
            <div className={`chat-body chat-kind-${kind}`}>{String(p.text ?? '')}</div>
          </div>
        </div>
      );
    }

    if (ev.type === 'dl_secret') {
      return (
        <div key={ev.id} className="secret-box">
          <div style={{ fontSize: 12, color: 'var(--lilac)' }}>
            秘密メッセージ（宛先: {String(p.targetPlayerName ?? '')}）
          </div>
          <div className="chat-kind-secret_to_dl" style={{ whiteSpace: 'pre-wrap' }}>{String(p.text ?? '')}</div>
        </div>
      );
    }

    if (ev.type === 'check_rolled') {
      const r = p.result as {
        numDice: number;
        threshold: number;
        dice: number[];
        successes: number;
        outcomeLabel: string;
      };
      const label = p.kind === 'resonance' ? `共鳴判定［${String(p.emotion ?? '')}］` : `〈${String(p.skillName ?? '')}〉`;
      return (
        <div key={ev.id} className="check-log-card">
          <span style={{ color: 'var(--text-muted)' }}>判定</span>　
          <span style={{ color: 'var(--sky)' }}>{String(p.characterName ?? '')}</span>
          {label} {r.numDice}DM&lt;={r.threshold} →{' '}
          <span style={{ color: 'var(--text)' }}>[{r.dice.join(', ')}]</span> → 成功数{r.successes}{' '}
          <b style={{ color: '#ffffff' }}>{r.outcomeLabel}</b>
          {p.isProxy ? <span style={{ color: 'var(--text-muted)' }}>（ホスト代理）</span> : null}
          {p.howling ? <b style={{ color: 'var(--lilac)' }}> ／ ハウリング発生</b> : null}
          {p.deviated ? <b style={{ color: 'var(--danger-text)' }}> ／ 【逸脱】</b> : null}
        </div>
      );
    }

    if (ev.type === 'stat_adjusted') {
      return (
        <div key={ev.id} className="stat-log-card">
          数値修正 {String(p.characterName ?? '')}（{String(p.actorName ?? '')}）: {JSON.stringify(p.changes ?? {})}
          {p.reason ? ` ／ ${String(p.reason)}` : ''}
        </div>
      );
    }

    if (ev.type === 'stop_signal') {
      return (
        <div key={ev.id} className="stop-banner">
          {String(p.message ?? 'ストップが押されました')}
        </div>
      );
    }

    return null;
  };

  const rolledPreview = lastRolledEvent?.payload;
  const rolledResult = rolledPreview?.result as
    | {
        numDice: number;
        threshold: number;
        dice: number[];
        criticals: number;
        hits: number;
        fumbles: number;
        successes: number;
        outcomeLabel: string;
      }
    | undefined;

  return (
    <div className="session-shell">
      <header className="session-header">
        <div className="session-title">{snapshot.session.title}</div>
        <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>{snapshot.session.sceneTitle}</div>
        <div style={{ fontSize: 12, color: connected ? 'var(--green)' : 'var(--danger-text)' }}>
          {connected ? '接続中' : '再接続中…'}
        </div>
        <div style={{ flex: 1 }} />
        <button className="btn" type="button" onClick={() => void handleCopyInvite()}>招待URLコピー</button>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-muted)' }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M11 5 6 9H2v6h4l5 4V5z" />
            <path d="M15.5 8.5a5 5 0 0 1 0 7" />
          </svg>
          読み上げ
        </div>
        <input
          aria-label="読み上げの音量"
          type="range"
          min={0}
          max={100}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          style={{ width: 110, accentColor: 'var(--text)' }}
        />
        {!isSpectator && (
          <button
            className="btn btn-danger"
            type="button"
            onClick={() => {
              if (window.confirm('ストップを押しますか？（名前は表示されません）')) {
                send({ type: 'stop_signal' });
              }
            }}
          >
            ストップ
          </button>
        )}
        {isHost && (
          <button className="btn" type="button" onClick={() => setHostOpen(true)}>
            ホスト操作
          </button>
        )}
        <button className="btn" type="button" onClick={onExit}>ロビーへ</button>
      </header>

      <div className="session-body">
        <main className="session-main">
          <div className="speaker-strip">
            <div className={`speaker-pill ${!snapshot.activeSpeaker || snapshot.activeSpeaker === 'narration' ? 'active' : ''}`}>
              <div className="speaker-circle font-display" style={{ fontWeight: 800 }}>DL</div>
              <div>
                <div style={{ fontWeight: 700, fontSize: 14 }}>ディーラー</div>
                <div style={{ fontSize: 12, color: '#bdbdbd' }}>
                  {!snapshot.activeSpeaker || snapshot.activeSpeaker === 'narration' ? '話しています' : '待機'}
                </div>
              </div>
            </div>
            {snapshot.npcs.map((npc) => {
              const speaking = snapshot.activeSpeaker === `npc:${npc.name}`;
              return (
                <div key={npc.id} className={`speaker-pill ${speaking ? 'active' : ''}`}>
                  <div className="speaker-circle">
                    {npc.avatarUrl ? <img src={npc.avatarUrl} alt={npc.name} /> : npc.initial}
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{npc.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {speaking ? '話しています' : 'NPC'}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <section aria-label="メインログ" className="main-log">
            {error && <div className="error-box">{error}</div>}
            {notice && <div className="stat-log-card" style={{ borderColor: 'var(--gold)', color: 'var(--gold)' }}>{notice}</div>}
            {snapshot.stopped && (
              <div className="stop-banner">現在ストップが出ています。展開や表現を和らげて再開してください。</div>
            )}
            {snapshot.handouts.public && (
              <div className="stat-log-card" style={{ width: '100%' }}>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>全員用ハンドアウト</div>
                <div style={{ whiteSpace: 'pre-wrap' }}>{snapshot.handouts.public}</div>
              </div>
            )}
            {snapshot.events.map((ev) => renderEvent(ev))}
            <div ref={logEndRef} />
          </section>

          {activePending ? (
            <section aria-label="判定パネル" className="check-panel">
              <div style={{ flex: '1 1 260px' }}>
                <div style={{ fontSize: 12, color: 'var(--lilac)', fontWeight: 700 }}>
                  DLから判定の依頼 ／ <span style={{ color: 'var(--gold)' }}>{activePending.characterName}</span>
                </div>
                <div className="font-display" style={{ fontSize: 24, fontWeight: 800 }}>
                  {activePending.kind === 'resonance'
                    ? `共鳴判定［${activePending.emotion}］`
                    : `〈${activePending.skillName}〉`}{' '}
                  {activePending.numDice ?? 0}DM&lt;={activePending.threshold ?? 0}
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  {activePending.reason || 'ダイスを振ってください'}
                  {activePending.diceBonus ? ` ／ ダイスボーナス ${activePending.diceBonus >= 0 ? '+' : ''}${activePending.diceBonus}` : ''}
                  {activePending.usedBaseSkill ? ' ／ ベース技能で代用' : ''}
                </div>
              </div>
              <div className="dice-row">
                {Array.from({ length: Math.max(1, activePending.numDice ?? 1) }).map((_, i) => (
                  <div key={i} className="dice-face dice-pending">?</div>
                ))}
              </div>
              <div style={{ flex: '0 1 220px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(activePending.targetPlayerId === snapshot.viewer.playerId || isHost) && (
                  <>
                    <button
                      className="btn btn-lilac"
                      type="button"
                      onClick={() => {
                        send({ type: 'roll_check', checkId: activePending.checkId, useHarmony });
                        setUseHarmony(false);
                      }}
                    >
                      {activePending.targetPlayerId === snapshot.viewer.playerId ? 'ダイスを振る' : '代わりに振る（ホスト）'}
                    </button>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-sub)' }}>
                      <input type="checkbox" checked={useHarmony} onChange={(e) => setUseHarmony(e.target.checked)} />
                      ハーモニーを使う（ダイス追加）
                    </label>
                  </>
                )}
                {isHost && (
                  <button className="btn" type="button" onClick={() => send({ type: 'cancel_check', checkId: activePending.checkId })}>
                    判定を取り消す
                  </button>
                )}
              </div>
            </section>
          ) : rolledPreview && rolledResult ? (
            <section aria-label="直前の判定結果" className="check-panel" style={{ borderColor: 'var(--sky)' }}>
              <div style={{ flex: '1 1 260px' }}>
                <div style={{ fontSize: 12, color: 'var(--sky)', fontWeight: 700 }}>
                  直前の判定 ／ {String(rolledPreview.characterName ?? '')}
                </div>
                <div className="font-display" style={{ fontSize: 22, fontWeight: 800 }}>
                  {rolledPreview.kind === 'resonance'
                    ? `共鳴判定［${String(rolledPreview.emotion ?? '')}］`
                    : `〈${String(rolledPreview.skillName ?? '')}〉`}{' '}
                  {rolledResult.numDice}DM&lt;={rolledResult.threshold}
                </div>
              </div>
              <div className="dice-row">
                {rolledResult.dice.map((v, i) => (
                  <div key={i} className={diceFaceClass(v, rolledResult.threshold)}>{v}</div>
                ))}
              </div>
              <div>
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  成功{rolledResult.hits} ＋ クリティカル{rolledResult.criticals} − エラー{rolledResult.fumbles}
                </div>
                <div className="font-display" style={{ fontSize: 28, fontWeight: 800, color: '#ffffff' }}>
                  成功数{rolledResult.successes} {rolledResult.outcomeLabel}
                </div>
              </div>
            </section>
          ) : null}

          <form className="composer" onSubmit={handleChatSubmit}>
            {isSpectator ? (
              <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>観戦中のため発言とダイスは使えません。</div>
            ) : (
              <>
                <label htmlFor="kind" style={{ position: 'absolute', left: -9999 }}>発言の種類</label>
                <select
                  id="kind"
                  className={`select composer-kind-${msgKind}`}
                  value={msgKind}
                  onChange={(e) => setMsgKind(normalizeChatKind(e.target.value))}
                >
                  <option value="rp" style={{ color: CHAT_KIND_META.rp.colorVar }}>RP</option>
                  <option value="action" style={{ color: CHAT_KIND_META.action.colorVar }}>行動宣言</option>
                  <option value="secret_to_dl" style={{ color: CHAT_KIND_META.secret_to_dl.colorVar }}>DLへ秘密</option>
                  <option value="rule_question" style={{ color: CHAT_KIND_META.rule_question.colorVar }}>ルール質問</option>
                </select>
                <label htmlFor="msg" style={{ position: 'absolute', left: -9999 }}>メッセージ</label>
                <input
                  id="msg"
                  className={`input composer-kind-${msgKind}`}
                  style={{ flex: '1 1 280px', fontSize: 16 }}
                  placeholder={CHAT_KIND_META[msgKind].placeholder(selfChar?.name)}
                  value={msgText}
                  onChange={(e) => setMsgText(e.target.value)}
                />
                <button className="btn btn-white" type="submit" style={{ padding: '0 22px' }}>送る</button>
                <div style={{ flexBasis: '100%', fontSize: 12, color: 'var(--text-muted)' }}>
                  行動宣言 {snapshot.declarationCount}/{snapshot.declarationTargetCount}人 ／ 全員そろうとDLへ進みます（ボイスチャットの会話は届きません）
                </div>
              </>
            )}
          </form>
        </main>

        <aside className="session-aside">
          {selfChar && selfState ? (
            <section aria-label="自分のキャラクター" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div className="self-avatar">
                  {selfChar.avatarUrl ? <img src={selfChar.avatarUrl} alt={selfChar.name} /> : selfChar.name.slice(0, 1)}
                </div>
                <div>
                  <div className="font-display" style={{ fontWeight: 800, fontSize: 20, color: 'var(--gold)' }}>{selfChar.name}</div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    {[selfChar.profile.age ? `${selfChar.profile.age}歳` : '', selfChar.profile.occupation || ''].filter(Boolean).join(' ／ ') || '共鳴者'}
                  </div>
                </div>
              </div>
              <div className="stat-grid">
                <div className="stat-box">
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>HP</div>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>
                    {selfState.hp}<span style={{ fontSize: 13, color: 'var(--text-muted)' }}> / {selfState.maxHp}</span>
                  </div>
                  <div className="meter-track">
                    <div style={{ width: `${Math.max(0, Math.min(100, (selfState.hp / selfState.maxHp) * 100))}%`, height: '100%', background: 'var(--text)' }} />
                  </div>
                </div>
                <div className="stat-box">
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>MP</div>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>
                    {selfState.mp}<span style={{ fontSize: 13, color: 'var(--text-muted)' }}> / {selfState.maxMp}</span>
                  </div>
                  <div className="meter-track">
                    <div style={{ width: `${Math.max(0, Math.min(100, (selfState.mp / selfState.maxMp) * 100))}%`, height: '100%', background: 'var(--text-muted)' }} />
                  </div>
                </div>
              </div>
              <div className="stat-box" style={{ padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-muted)' }}>
                  <span>〈∞共鳴〉</span>
                  <span>{selfState.resonanceLevel >= 10 ? '【逸脱】' : `逸脱まで あと${10 - selfState.resonanceLevel}`}</span>
                </div>
                <div className="res-gauge">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                    <div
                      key={n}
                      className={`res-cell ${n <= selfState.resonanceLevel ? 'filled' : ''} ${n >= 8 ? 'danger' : ''}`}
                    >
                      {n}
                    </div>
                  ))}
                </div>
              </div>
              {selfState.conditions.length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {selfState.conditions.map((cond) => (
                    <span key={cond} className="emotion-pill emotion-情念">{cond}</span>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>共鳴感情</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {selfChar.emotions.surface && (
                    <span className={`emotion-pill emotion-${emotionCategory(selfChar.emotions.surface)}`}>
                      表 {selfChar.emotions.surface}（{emotionCategory(selfChar.emotions.surface)}）
                    </span>
                  )}
                  {selfChar.emotions.back && (
                    <span className={`emotion-pill emotion-${emotionCategory(selfChar.emotions.back)}`}>
                      裏 {selfChar.emotions.back}（{emotionCategory(selfChar.emotions.back)}）
                    </span>
                  )}
                  {selfChar.emotions.roots && (
                    <span className={`emotion-pill emotion-${emotionCategory(selfChar.emotions.roots)}`}>
                      ルーツ {selfChar.emotions.roots}（{emotionCategory(selfChar.emotions.roots)}）
                    </span>
                  )}
                </div>
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-sub)', lineHeight: 1.8 }}>
                {selfChar.skills
                  .map((entry) => {
                    const def = allSkills.find((s) => s.id === entry.skillId);
                    if (!def || def.kind === 'resonance') return null;
                    const label = entry.specialty ? `${def.name}：${entry.specialty}` : def.name;
                    const th = calcSkillThreshold(def, selfChar.abilities, entry.level, entry.chosenAbility);
                    return `〈${label}〉Lv${entry.level} 判定値${th}`;
                  })
                  .filter(Boolean)
                  .join(' ／ ') || 'ベース技能Lv1で判定します'}
              </div>
            </section>
          ) : (
            <section style={{ fontSize: 14, color: 'var(--text-muted)' }}>
              {isHost ? 'ディーラー（DL）として進行中です。' : 'キャラクターは未割り当てです。'}
            </section>
          )}

          <section aria-label="仲間" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>仲間</div>
            {others.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>他の共鳴者はいません</div>
            ) : (
              others.map((m) => {
                const c = m.character!;
                const st = c.state;
                const color = colorMap.get(m.playerId) ?? 'var(--sky)';
                return (
                  <div key={m.playerId} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
                    <span className="member-dot" style={{ background: color }}>
                      {c.avatarUrl ? <img src={c.avatarUrl} alt={c.name} /> : c.name.slice(0, 1)}
                    </span>
                    <span style={{ flex: 1, color }}>{c.name}</span>
                    <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                      {st ? `HP ${st.hp}/${st.maxHp} ・ MP ${st.mp}/${st.maxMp} ・ 共鳴 ${st.resonanceLevel}${st.conditions.length ? ` ・ ${st.conditions.join(',')}` : ''}` : ''}
                    </span>
                  </div>
                );
              })
            )}
          </section>

          <section aria-label="秘密" className="secret-box">
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>あなただけに届いた情報</div>
            {snapshot.handouts.secret ? (
              <div style={{ whiteSpace: 'pre-wrap' }}>秘匿ハンドアウト: {snapshot.handouts.secret}</div>
            ) : secretMessages.length === 0 ? (
              <div style={{ color: 'var(--text-dim)' }}>まだ届いていません。</div>
            ) : null}
            {secretMessages.map((ev) => (
              <div key={ev.id} className="chat-kind-secret_to_dl" style={{ whiteSpace: 'pre-wrap' }}>
                {isHost ? `[→${String(ev.payload.targetPlayerName ?? '')}] ` : ''}
                {String(ev.payload.text ?? '')}
              </div>
            ))}
          </section>
        </aside>
      </div>

      {hostOpen && isHost && (
        <div className="modal-backdrop" onClick={() => setHostOpen(false)}>
          <div className="host-drawer" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="font-display" style={{ fontSize: 22, fontWeight: 800 }}>ホスト操作</div>
              <button className="btn" type="button" onClick={() => setHostOpen(false)}>閉じる</button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {([
                ['narration', 'DL描写'],
                ['check', '判定依頼'],
                ['stat', '数値修正'],
                ['rewind', '巻き戻し・秘密'],
                ['manage', '管理・出力'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`group-tab ${hostTab === key ? 'active' : ''}`}
                  onClick={() => setHostTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {hostTab === 'narration' && (
              <div className="card">
                <label className="label">
                  場面名（変更する場合）
                  <input className="input" value={narScene} onChange={(e) => setNarScene(e.target.value)} placeholder={snapshot.session.sceneTitle} />
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <label className="label" style={{ flex: 1 }}>
                    話者
                    <select className="select" value={narSpeaker} onChange={(e) => setNarSpeaker(e.target.value)}>
                      <option value="narration">ディーラー（地の文）</option>
                      {snapshot.npcs.map((npc) => (
                        <option key={npc.id} value={`npc:${npc.name}`}>{npc.name}</option>
                      ))}
                    </select>
                  </label>
                  {narSpeaker !== 'narration' && (
                    <label className="label" style={{ width: 110 }}>
                      表情
                      <select className="select" value={narExpr} onChange={(e) => setNarExpr(e.target.value)}>
                        <option>通常</option><option>喜</option><option>怒</option><option>哀</option><option>驚</option>
                      </select>
                    </label>
                  )}
                </div>
                <label className="label">
                  本文
                  <textarea className="textarea" value={narText} onChange={(e) => setNarText(e.target.value)} />
                </label>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    className="btn btn-gold"
                    type="button"
                    onClick={() => {
                      if (!narText.trim()) return;
                      send({
                        type: 'dl_narration',
                        ...(narScene.trim() ? { sceneTitle: narScene.trim() } : {}),
                        segments: [{ speaker: narSpeaker, ...(narSpeaker !== 'narration' ? { expression: narExpr } : {}), text: narText.trim() }],
                      });
                      setNarText('');
                    }}
                  >
                    描写を送る
                  </button>
                  <button className="btn" type="button" onClick={() => send({ type: 'advance_declarations' })}>
                    行動宣言をリセット
                  </button>
                </div>
              </div>
            )}

            {hostTab === 'check' && (
              <div className="card">
                <label className="label">
                  判定の種類
                  <select className="select" value={reqKind} onChange={(e) => setReqKind(e.target.value as 'skill' | 'resonance')}>
                    <option value="skill">技能判定</option>
                    <option value="resonance">共鳴判定</option>
                  </select>
                </label>
                <label className="label">
                  対象プレイヤー
                  <select className="select" value={reqTargetId || plWithChar[0]?.playerId || ''} onChange={(e) => setReqTargetId(e.target.value)}>
                    {plWithChar.map((m) => (
                      <option key={m.playerId} value={m.playerId}>{m.character?.name}（{m.displayName}）</option>
                    ))}
                  </select>
                </label>
                {reqKind === 'skill' ? (
                  <>
                    <label className="label">
                      技能
                      <select className="select" value={reqSkillId} onChange={(e) => setReqSkillId(e.target.value)}>
                        {allSkills.filter((s) => s.kind !== 'resonance').map((s) => (
                          <option key={s.id} value={s.id}>〈{s.name}〉</option>
                        ))}
                      </select>
                    </label>
                    <label className="label">
                      分野名（対象技能のみ）
                      <input className="input" value={reqSpecialty} onChange={(e) => setReqSpecialty(e.target.value)} />
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <label className="label" style={{ flex: 1 }}>
                        必要成功数
                        <input className="input" type="number" min={1} max={3} value={reqNeed} onChange={(e) => setReqNeed(Number(e.target.value))} />
                      </label>
                      <label className="label" style={{ flex: 1 }}>
                        ボーナス
                        <input className="input" type="number" min={-2} max={2} value={reqBonus} onChange={(e) => setReqBonus(Number(e.target.value))} />
                      </label>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <label className="label" style={{ flex: 1 }}>
                        強度
                        <input className="input" type="number" min={1} max={10} value={reqStrength} onChange={(e) => setReqStrength(Number(e.target.value))} />
                      </label>
                      <label className="label" style={{ flex: 1 }}>
                        上昇値
                        <input className="input" type="number" min={1} value={reqIncrease} onChange={(e) => setReqIncrease(Number(e.target.value))} />
                      </label>
                    </div>
                    <label className="label">
                      共鳴感情
                      <select className="select" value={reqEmotion} onChange={(e) => setReqEmotion(e.target.value)}>
                        {EMOTIONS.map((em) => (
                          <option key={em.name} value={em.name}>{em.name}（{em.category}）</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                <label className="label">
                  理由
                  <input className="input" value={reqReason} onChange={(e) => setReqReason(e.target.value)} />
                </label>
                <button
                  className="btn btn-lilac"
                  type="button"
                  onClick={() => {
                    const targetPlayerId = reqTargetId || plWithChar[0]?.playerId;
                    if (!targetPlayerId) return;
                    send({
                      type: 'request_check',
                      kind: reqKind,
                      targetPlayerId,
                      ...(reqKind === 'skill'
                        ? { skillId: reqSkillId, specialty: reqSpecialty, diceBonus: reqBonus, requiredSuccesses: reqNeed }
                        : { strength: reqStrength, increase: reqIncrease, emotion: reqEmotion, diceBonus: reqBonus }),
                      reason: reqReason,
                    });
                    setReqReason('');
                    setHostOpen(false);
                  }}
                >
                  判定を依頼する
                </button>
              </div>
            )}

            {hostTab === 'stat' && (
              <div className="card">
                <label className="label">
                  対象キャラクター
                  <select className="select" value={statCharId || plWithChar[0]?.characterId || ''} onChange={(e) => setStatCharId(e.target.value)}>
                    {plWithChar.map((m) => (
                      <option key={m.characterId!} value={m.characterId!}>{m.character?.name}</option>
                    ))}
                  </select>
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label className="label">
                    HP
                    <input className="input" type="number" value={statHp} onChange={(e) => setStatHp(e.target.value)} placeholder="変更しない" />
                  </label>
                  <label className="label">
                    MP
                    <input className="input" type="number" value={statMp} onChange={(e) => setStatMp(e.target.value)} placeholder="変更しない" />
                  </label>
                  <label className="label">
                    〈∞共鳴〉
                    <input className="input" type="number" value={statRes} onChange={(e) => setStatRes(e.target.value)} placeholder="変更しない" />
                  </label>
                  <label className="label">
                    〈根性〉
                    <input className="input" type="number" value={statKonjo} onChange={(e) => setStatKonjo(e.target.value)} placeholder="変更しない" />
                  </label>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {ALL_CONDITIONS.map((cond) => (
                    <label key={cond} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
                      <input
                        type="checkbox"
                        checked={statConds.includes(cond)}
                        onChange={(e) =>
                          setStatConds((prev) =>
                            e.target.checked ? [...prev, cond] : prev.filter((c) => c !== cond),
                          )
                        }
                      />
                      {cond}
                    </label>
                  ))}
                </div>
                <label className="label">
                  修正理由
                  <input className="input" value={statReason} onChange={(e) => setStatReason(e.target.value)} />
                </label>
                <button
                  className="btn btn-white"
                  type="button"
                  onClick={() => {
                    const characterId = statCharId || plWithChar[0]?.characterId;
                    if (!characterId) return;
                    const changes: Record<string, unknown> = { conditions: statConds };
                    if (statHp !== '') changes.hp = Number(statHp);
                    if (statMp !== '') changes.mp = Number(statMp);
                    if (statRes !== '') changes.resonanceLevel = Number(statRes);
                    if (statKonjo !== '') changes.konjoLevel = Number(statKonjo);
                    send({ type: 'adjust_stat', characterId, changes, reason: statReason });
                    setStatReason('');
                  }}
                >
                  数値を更新する
                </button>
              </div>
            )}

            {hostTab === 'rewind' && (
              <>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>特定のPLへ秘密メッセージ</div>
                  <select className="select" value={secretTargetId || snapshot.members.find((m) => m.playerId !== snapshot.viewer.playerId)?.playerId || ''} onChange={(e) => setSecretTargetId(e.target.value)}>
                    {snapshot.members.filter((m) => m.playerId !== snapshot.viewer.playerId).map((m) => (
                      <option key={m.playerId} value={m.playerId}>{m.character?.name ?? m.displayName}</option>
                    ))}
                  </select>
                  <textarea className="textarea" value={secretText} onChange={(e) => setSecretText(e.target.value)} />
                  <button
                    className="btn btn-white"
                    type="button"
                    onClick={() => {
                      const targetPlayerId = secretTargetId || snapshot.members.find((m) => m.playerId !== snapshot.viewer.playerId)?.playerId;
                      if (!targetPlayerId || !secretText.trim()) return;
                      send({ type: 'dl_secret', targetPlayerId, text: secretText.trim() });
                      setSecretText('');
                    }}
                  >
                    秘密を送る
                  </button>
                </div>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>指定位置まで巻き戻し</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>指定した seq より後のイベントを取り消し、HP・MP・共鳴を計算し直します。</div>
                  <button
                    className="btn btn-danger"
                    type="button"
                    onClick={() => {
                      if (window.confirm('最初からすべて巻き戻しますか？')) send({ type: 'rewind', targetSeq: 0 });
                    }}
                  >
                    最初（seq 0）へ戻す
                  </button>
                  {[...snapshot.events].reverse().slice(0, 20).map((ev) => (
                    <div key={ev.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 13 }}>
                      <span>#{ev.seq} {ev.type}</span>
                      <button
                        className="btn"
                        type="button"
                        onClick={() => {
                          if (window.confirm(`#${ev.seq} より後を取り消しますか？`)) {
                            send({ type: 'rewind', targetSeq: ev.seq });
                          }
                        }}
                      >
                        ここまで戻す
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {hostTab === 'manage' && (
              <>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>セッション状態</div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {(['prep', 'rules', 'playing', 'ended'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        className={`group-tab ${snapshot.session.state === st ? 'active' : ''}`}
                        onClick={() => send({ type: 'update_session_state', state: st })}
                      >
                        {st === 'prep' ? '準備中' : st === 'rules' ? 'ルール説明' : st === 'playing' ? '進行中' : '終了'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>PLブラウザ引き継ぎコード発行</div>
                  <select className="select" value={handoverTargetId || snapshot.members.find((m) => m.playerId !== snapshot.viewer.playerId)?.playerId || ''} onChange={(e) => setHandoverTargetId(e.target.value)}>
                    {snapshot.members.filter((m) => m.playerId !== snapshot.viewer.playerId).map((m) => (
                      <option key={m.playerId} value={m.playerId}>{m.displayName}</option>
                    ))}
                  </select>
                  <button className="btn btn-white" type="button" onClick={() => void handleIssueHandover()}>発行する</button>
                  {issuedCode && <div className="stat-log-card">引き継ぎコード: <b>{issuedCode}</b></div>}
                </div>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>ログの書き出し</div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button className="btn" type="button" onClick={() => void handleExportLog('txt', false)}>TXT（秘密なし）</button>
                    <button className="btn" type="button" onClick={() => void handleExportLog('txt', true)}>TXT（秘密あり）</button>
                    <button className="btn" type="button" onClick={() => void handleExportLog('html', false)}>HTML（秘密なし）</button>
                    <button className="btn" type="button" onClick={() => void handleExportLog('html', true)}>HTML（秘密あり）</button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
