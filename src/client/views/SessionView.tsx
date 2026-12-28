import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ALLOCATABLE_ABILITIES,
  DEFAULT_SKILLS,
  EMOTIONS,
  calcSkillThreshold,
  findEmotion,
} from '../../rules/client.ts';
import type { CheckResult, Condition } from '../../rules/client.ts';
import {
  api,
  connectRoomSocket,
  getStoredToken,
  type LlmPresetView,
  type MemberSummary,
  type NarrationSegmentView,
  type RoomSnapshot,
  type SavedCharacter,
  type SessionEvent,
  type SpeechClip,
} from '../api.ts';
import { createSpeechPlayer } from '../speech.ts';
import { RuleGuide, diceFaceClass } from './RuleGuide.tsx';
import { VoiceSettings } from './VoiceSettings.tsx';

const TTS_XML_TAG_RE =
  /<\/?(?:whisper|laugh|laughter|giggle|sigh|cry|crying|sob|gasp|scream|cough|pause|breathe|breath|yawn|snort|hum|clear_throat|emotion|style|sad|happy|angry|fear|surprised|excited|calm)>/gi;

function stripTtsTags(text: string): string {
  return text
    .replace(TTS_XML_TAG_RE, '')
    .replace(/\[[^\]]{1,24}\]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

// 巻き戻し先の一覧に出す文。内部の記録（宣言の消去など）はnullを返して一覧に出さない
function rewindLabel({ type, payload: p }: SessionEvent): string | null {
  const who = String(p.characterName ?? p.playerName ?? '');
  if (type === 'dl_narration') {
    return `DL: ${((p.segments ?? []) as NarrationSegmentView[]).map((s) => stripTtsTags(s.text)).join(' ')}`;
  }
  if (type === 'chat') return `${who}: ${String(p.text ?? '')}`;
  if (type === 'check_requested') return `判定の依頼: ${who}${p.skillName ? `〈${String(p.skillName)}〉` : ''}`;
  if (type === 'check_rolled') {
    return `判定の結果: ${who}${p.skillName ? `〈${String(p.skillName)}〉` : ''} ${(p.result as { outcomeLabel?: string } | undefined)?.outcomeLabel ?? ''}`;
  }
  if (type === 'dl_secret') return `秘密（${String(p.targetPlayerName ?? '')}へ）: ${String(p.text ?? '')}`;
  if (type === 'stat_adjusted') return `数値の修正: ${who}`;
  if (type === 'scene_changed') return `場面の変更: ${String(p.sceneTitle ?? '')}`;
  if (type === 'dice_rolled') return `ダイス: ${who} ${String(p.formula)} → ${String(p.total)}`;
  if (type === 'gauge_changed') return `進み具合: ${String(p.name)} ${String(p.after)}/${String(p.goal)}`;
  if (type === 'handout_revealed') return `情報公開: ${String(p.title ?? '')}`;
  if (type === 'round_started') return 'ラウンド進行の開始';
  if (type === 'round_ended') return 'ラウンド進行の終了';
  return null;
}

interface SessionViewProps {
  roomId: string;
  onExit: () => void;
}

const MEMBER_COLORS = ['#e5b45a', '#6fb3d9', '#8fcf8a', '#d98be0', '#f0a04b'];
const TURN_STATE_LABELS = {
  active: '',
  acted: '行動済み',
  waiting: '待機',
  passed: '放棄',
  reaction_focus: 'リアクション専念',
};
const ALL_CONDITIONS: Condition[] = ['気絶', '失神', '心肺停止', '死亡', '逸脱', '憑依'];

const HOST_MENU = [
  ['進行中に使う', [
    ['ai', 'AI-DLを進める', 'AI-DLに続きを書かせます。書き方の指示も出せます。'],
    ['narration', '場面と描写', 'PCのいる場面を変えたり、描写やNPCのセリフを自分で書いたりします。'],
    ['secret', '秘密を送る', '1人のPLだけに見えるメッセージを送ります。'],
    ['check', '判定を依頼する', 'PCに技能判定や共鳴判定などを振ってもらいます。'],
    ['round', 'ラウンド進行', '戦闘や追跡など、手番の順に行動する場面で使います。'],
    ['stat', '数値を直す', 'HP、MP、〈∞共鳴〉、〈根性〉、状態を手で直します。'],
    ['redo', 'やり直す', '直前の描写を作り直すか、前の発言まで巻き戻します。'],
  ]],
  ['準備', [
    ['prep', 'シナリオ', 'シナリオ、ハンドアウト、ハウスルールを編集します。'],
    ['voice', '読み上げの声', 'DLとNPCの声を決めます。'],
    ['memory', 'AI-DLの記憶', 'AI-DLが覚えている要約、事実、NPCのメモを編集します。'],
  ]],
  ['設定', [
    ['aiconfig', 'AI-DLの設定', '自動進行、秘密漏れの確認、使うLLMを決めます。'],
    ['manage', 'ルームの管理', 'ログの書き出し、参加者の引き継ぎ、セッションの状態の変更、ルームの削除をします。'],
  ]],
] as const;
type HostTab = (typeof HOST_MENU)[number][1][number][0];

type ChatKind = 'action' | 'secret_to_dl' | 'rule_question';

const CHAT_KIND_META: Record<
  ChatKind,
  { label: string; colorVar: string; placeholder: (name?: string) => string }
> = {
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
  return 'action';
}

function emotionCategory(name: string): string {
  return findEmotion(name)?.category ?? '傷';
}

function isFullCharacter(
  ch: MemberSummary['character'],
): ch is SavedCharacter {
  return Boolean(ch && 'abilities' in ch);
}

export function SessionView({ roomId, onExit }: SessionViewProps) {
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [volume, setVolume] = useState(() => Math.min(100, Math.max(0, Number(localStorage.getItem('emoklore_volume') ?? 70) || 0)));
  const [speechOn, setSpeechOn] = useState(() => localStorage.getItem('emoklore_speech') !== 'off');
  const [speaking, setSpeaking] = useState<SpeechClip | null>(null);
  const [speechBlocked, setSpeechBlocked] = useState(false);
  const [player] = useState(() => createSpeechPlayer(setSpeaking, setSpeechBlocked));
  const [hostOpen, setHostOpen] = useState(false);
  const [hostTab, setHostTab] = useState<HostTab>('ai');
  const [llmPresets, setLlmPresets] = useState<LlmPresetView[]>([]);

  // インライン描写編集・秘密漏れ確認編集
  const [editingNarrationId, setEditingNarrationId] = useState<string | null>(null);
  const [editingNarrationJson, setEditingNarrationJson] = useState('');
  const [approvalDraftText, setApprovalDraftText] = useState('');
  const [approvalEventId, setApprovalEventId] = useState<string | null>(null);

  // PL自身のNG題材
  const [selfNgDraft, setSelfNgDraft] = useState('');

  // ホスト操作: AI-DL・指示
  const [dlDirective, setDlDirective] = useState('');
  const [regenDirective, setRegenDirective] = useState('');

  // ホスト操作: 準備（シナリオ更新）
  const [prepTitle, setPrepTitle] = useState('');
  const [prepSummary, setPrepSummary] = useState('');
  const [prepBody, setPrepBody] = useState('');
  const [prepPublicHandout, setPrepPublicHandout] = useState('');
  const [prepHouseRules, setPrepHouseRules] = useState('');
  const [prepSecrets, setPrepSecrets] = useState<Record<string, string>>({});

  // ホスト操作: 記憶
  const [newMemKind, setNewMemKind] = useState<'fact' | 'npc' | 'summary'>('fact');
  const [newMemContent, setNewMemContent] = useState('');
  const [editingMemId, setEditingMemId] = useState<string | null>(null);
  const [editingMemContent, setEditingMemContent] = useState('');

  // 判定依頼: 対抗用
  const [reqOpponentPlayerId, setReqOpponentPlayerId] = useState('');
  const [reqOpponentNpc, setReqOpponentNpc] = useState('');
  const [reqOpponentSkillId, setReqOpponentSkillId] = useState('undo');
  const [reqDefender, setReqDefender] = useState<'a' | 'b' | 'none'>('b');

  // 入力欄
  const [msgKind, setMsgKind] = useState<ChatKind>('action');
  const [msgText, setMsgText] = useState('');
  const [useHarmony, setUseHarmony] = useState(false);
  const [echoId, setEchoId] = useState('');
  const [rollToastIds, setRollToastIds] = useState<string[]>([]);

  // 残響の記入（null の間は初期値としてルーム名を表示する）
  const [echoScenario, setEchoScenario] = useState<string | null>(null);
  const [echoEmotion, setEchoEmotion] = useState(EMOTIONS[0]?.name ?? '孤独');

  // ホスト操作: 描写
  const [narScene, setNarScene] = useState('');
  const [narSpeaker, setNarSpeaker] = useState('narration');
  const [narExpr, setNarExpr] = useState('通常');
  const [narText, setNarText] = useState('');

  // ホスト操作: 判定依頼
  const [reqKind, setReqKind] = useState<'skill' | 'resonance' | 'opposed' | 'possession'>('skill');
  const [reqTargetId, setReqTargetId] = useState('');
  const [reqSkillId, setReqSkillId] = useState('kikimimi');
  const [reqSpecialty, setReqSpecialty] = useState('');
  const [reqBonus, setReqBonus] = useState(0);
  const [reqNeed, setReqNeed] = useState(1);
  const [reqStrength, setReqStrength] = useState(5);
  const [reqIncrease, setReqIncrease] = useState(1);
  const [reqEmotion, setReqEmotion] = useState(EMOTIONS[0]?.name ?? '孤独');
  const [reqReason, setReqReason] = useState('');

  // ホスト操作: ラウンド
  const [roundAbility, setRoundAbility] = useState('身体');
  const [roundSkillId, setRoundSkillId] = useState('');
  const [roundEnd, setRoundEnd] = useState('');

  // ホスト操作: 数値修正
  const [statCharId, setStatCharId] = useState('');
  const [statHp, setStatHp] = useState('');
  const [statMp, setStatMp] = useState('');
  const [statRes, setStatRes] = useState('');
  const [statKonjo, setStatKonjo] = useState('');
  const [statConds, setStatConds] = useState<Condition[] | null>(null); // nullは変更なし
  const [statReason, setStatReason] = useState('');

  // ホスト操作: 秘密送信 & 引き継ぎ
  const [secretTargetId, setSecretTargetId] = useState('');
  const [secretText, setSecretText] = useState('');
  const [handoverTargetId, setHandoverTargetId] = useState('');
  const [issuedCode, setIssuedCode] = useState('');

  const socketRef = useRef<{ send: (p: Record<string, unknown>) => void; close: () => void } | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);
  // 送信が拒否されたときに文を残すため、ログに載るまで入力欄を消さない
  const sentRef = useRef<{ text: string; seq: number } | null>(null);
  const lastSeqRef = useRef<number | null>(null);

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
        // 画面を開く前に振られた判定は知らせない
        const lastSeq = lastSeqRef.current;
        const rolled = lastSeq === null ? [] : snap.events.filter((e) => e.type === 'check_rolled' && e.seq > lastSeq).map((e) => e.id);
        lastSeqRef.current = Math.max(lastSeq ?? 0, ...snap.events.map((e) => e.seq));
        if (rolled.length > 0) {
          setRollToastIds((ids) => [...ids, ...rolled]);
          window.setTimeout(() => setRollToastIds((ids) => ids.filter((id) => !rolled.includes(id))), 8000);
        }
        // 作り直し・巻き戻し・書き換え・ストップのあったセリフは読まない
        const lastStop = snap.events.findLast((e) => e.type === 'stop_signal')?.seq ?? 0;
        player.keep((clip) => snap.events.some((e) => e.id === clip.eventId && e.seq > lastStop && !e.payload.edited));
        const sent = sentRef.current;
        if (
          sent &&
          snap.events.some(
            (e) => e.seq > sent.seq && e.type === 'chat' && e.payload.playerId === snap.viewer.playerId && e.payload.text === sent.text,
          )
        ) {
          sentRef.current = null;
          setMsgText((cur) => (cur.trim() === sent.text ? '' : cur));
        }
      },
      onSpeech: player.play,
      onError: (msg) => {
        sentRef.current = null;
        setError(msg);
      },
      onStatus: (ok) => {
        if (!ok) sentRef.current = null;
        setConnected(ok);
      },
      onRoomClosed: () => onExit(),
    });
    socketRef.current = conn;
    return () => {
      conn.close();
      socketRef.current = null;
      lastSeqRef.current = null;
      player.keep(() => false);
    };
  }, [roomId]);

  useEffect(() => {
    localStorage.setItem('emoklore_volume', String(volume));
    localStorage.setItem('emoklore_speech', speechOn ? 'on' : 'off');
    player.configure(speechOn, volume);
  }, [speechOn, volume]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [snapshot?.events.length, snapshot?.aiStatus.busy]); // 生成中の表示が出るとログ欄が縮むため

  useEffect(() => {
    if (!snapshot) return;
    const self = snapshot.members.find((m) => m.playerId === snapshot.viewer.playerId);
    if (self && self.ngTopics !== undefined) setSelfNgDraft(self.ngTopics);
  }, [snapshot?.viewer.playerId, snapshot?.members.find((m) => m.playerId === snapshot.viewer.playerId)?.ngTopics]);

  useEffect(() => {
    if (snapshot?.pendingApproval && snapshot.pendingApproval.eventId !== approvalEventId) {
      setApprovalEventId(snapshot.pendingApproval.eventId);
      setApprovalDraftText(JSON.stringify(snapshot.pendingApproval.segments, null, 2));
    } else if (!snapshot?.pendingApproval && approvalEventId) {
      setApprovalEventId(null);
      setApprovalDraftText('');
    }
  }, [snapshot?.pendingApproval, approvalEventId]);

  useEffect(() => {
    if (!hostOpen || !snapshot || snapshot.viewer.role !== 'host') return;
    void api.listLlmPresets().then((res) => setLlmPresets(res.presets)).catch(() => {});
    if (snapshot.scenario) {
      setPrepTitle(snapshot.scenario.title);
      setPrepSummary(snapshot.scenario.summary);
      setPrepBody(snapshot.scenario.body);
    }
    setPrepPublicHandout(snapshot.handouts.public);
    setPrepHouseRules(snapshot.houseRules);
    setPrepSecrets(snapshot.handouts.allSecrets ?? {});
  }, [hostOpen, snapshot?.viewer.role]);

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
  const statTarget = plWithChar.find((m) => m.characterId === statCharId) ?? plWithChar[0];
  const statNow = statTarget?.character?.state ?? null;
  const clearStatInputs = () => {
    setStatHp('');
    setStatMp('');
    setStatRes('');
    setStatKonjo('');
    setStatConds(null);
  };
  const allSkills = [...DEFAULT_SKILLS, ...snapshot.customSkills];

  const activePending =
    snapshot.pendingChecks.find((c) => c.targetPlayerId === snapshot.viewer.playerId) ??
    snapshot.pendingChecks[0] ??
    null;

  const beforeStart = snapshot.session.state === 'prep' || snapshot.session.state === 'rules';
  const chatKind: ChatKind = beforeStart ? 'rule_question' : msgKind;
  const round = snapshot.round;
  const turnName = round?.state.participants.find((p) => p.id === round.currentId)?.name ?? null;
  const isMyTurn = round !== null && selfChar !== null && round.currentId === selfChar.id;
  const canFocus =
    round !== null &&
    !isSpectator &&
    round.state.participants.some((p) => p.id === selfChar?.id && p.state === 'active') &&
    round.state.participants.every((p) => p.state === 'active' || p.state === 'reaction_focus');
  const hasPending = snapshot.pendingChecks.length > 0 || snapshot.pendingEchoes.length > 0;
  const waitingChecks = snapshot.aiConfig.aiDlEnabled && chatKind === 'action' && hasPending;
  const turnBlocked = round !== null && chatKind === 'action' && !isMyTurn;
  const unusedEchoes = selfChar?.echoes.filter((e) => !e.used) ?? [];
  // 選んだ残響を使い終わったら、残っているうち最も古いものに戻す
  const selectedEchoId = (unusedEchoes.find((e) => e.id === echoId) ?? unusedEchoes[0])?.id;
  const canUseHarmony =
    unusedEchoes.length > 0 &&
    activePending?.targetPlayerId === snapshot.viewer.playerId &&
    !activePending.harmonyApplied;
  const canGainEcho =
    snapshot.session.state === 'ended' &&
    !isSpectator &&
    selfChar !== null &&
    !selfState?.conditions.some((c) => c === '死亡' || c === '逸脱') &&
    !snapshot.events.some((e) => e.type === 'echo_gained' && e.payload.characterId === selfChar.id);

  const hostItem = HOST_MENU.flatMap(([, items]) => [...items]).find(([key]) => key === hostTab)!;

  const secretMessages = snapshot.events.filter((e) => e.type === 'dl_secret');
  const lastNarrationId = [...snapshot.events].reverse().find((e) => e.type === 'dl_narration')?.id ?? null;
  const lastPossessionNeedingSurrender = [...snapshot.events]
    .reverse()
    .find(
      (e) =>
        e.type === 'check_rolled' &&
        e.payload.kind === 'possession' &&
        !e.payload.voluntarySurrender &&
        typeof e.payload.result === 'object' &&
        e.payload.result !== null &&
        (e.payload.result as { successes?: number }).successes! >= 1 &&
        e.payload.characterId === selfChar?.id,
    );
  const resistancePendingForSelf = snapshot.pendingChecks.find(
    (c) => c.targetPlayerId === snapshot.viewer.playerId && c.reason?.includes('憑依抵抗'),
  );

  const send = (payload: Record<string, unknown>) => {
    setError('');
    socketRef.current?.send(payload);
  };

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = msgText.trim();
    if (snapshot.aiStatus.busy || turnBlocked || waitingChecks || sentRef.current || !text) return;
    sentRef.current = { text, seq: snapshot.lastSeq };
    send({ type: 'chat', kind: chatKind, text });
  };

  const handleCopyRoomId = async () => {
    await navigator.clipboard.writeText(roomId);
    setNotice('セッションIDをコピーしました');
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

  const handleCloseRoom = async () => {
    if (!window.confirm('ルームを閉じると、ログと記憶がすべて削除され、元に戻せません。閉じますか？')) return;
    try {
      await api.closeRoom(roomId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ルームを閉じられませんでした');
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

  const activeSpeaker = speaking?.speaker ?? snapshot.activeSpeaker ?? 'narration';

  const renderEvent = (ev: SessionEvent) => {
    const p = ev.payload;
    if (ev.type === 'dl_narration') {
      const segs = Array.isArray(p.segments) ? (p.segments as NarrationSegmentView[]) : [];
      const isEditingThis = editingNarrationId === ev.id;
      return (
        <div key={ev.id} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {segs.map((seg, i) => {
            if (seg.speaker === 'narration') {
              return <p key={i} className="narration-text">{stripTtsTags(seg.text)}</p>;
            }
            const npcName = seg.speaker.replace(/^npc:/, '');
            const npc = snapshot.npcs.find((n) => n.name === npcName);
            const face = npc?.expressions?.[seg.expression ?? ''] ?? npc?.avatarUrl;
            return (
              <div key={i} className="log-speech">
                <div className="log-avatar">
                  {face ? <img src={face} alt={npcName} /> : (npc?.initial ?? npcName.slice(0, 1))}
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {npcName}{seg.expression ? ` ／ ${seg.expression}` : ''}{p.edited ? ' ／ 編集済み' : ''}
                  </div>
                  <div style={{ fontSize: 16 }}>{stripTtsTags(seg.text)}</div>
                </div>
              </div>
            );
          })}
          {isHost && ev.id === lastNarrationId && !isEditingThis && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="btn"
                style={{ minHeight: 32, fontSize: 12, padding: '0 10px' }}
                type="button"
                disabled={snapshot.aiStatus.busy}
                onClick={() => send({ type: 'regenerate_narration' })}
              >
                作り直す
              </button>
              <button
                className="btn"
                style={{ minHeight: 32, fontSize: 12, padding: '0 10px' }}
                type="button"
                onClick={() => {
                  setEditingNarrationId(ev.id);
                  setEditingNarrationJson(segs.map((s) => s.text).join('\n'));
                }}
              >
                書き換え
              </button>
            </div>
          )}
          {isHost && isEditingThis && (
            <div className="card" style={{ padding: 12 }}>
              <textarea
                className="textarea"
                value={editingNarrationJson}
                onChange={(e) => setEditingNarrationJson(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn btn-white"
                  type="button"
                  onClick={() => {
                    const updated: NarrationSegmentView[] = editingNarrationJson
                      .split('\n')
                      .map((line) => line.trim())
                      .filter(Boolean)
                      .map((text, idx) => ({
                        ...(segs[idx] ?? { speaker: 'narration' }),
                        text,
                      }));
                    if (updated.length > 0) {
                      send({ type: 'edit_narration', targetEventId: ev.id, segments: updated });
                    }
                    setEditingNarrationId(null);
                  }}
                >
                  保存する
                </button>
                <button className="btn" type="button" onClick={() => setEditingNarrationId(null)}>キャンセル</button>
              </div>
            </div>
          )}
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
      const label =
        p.kind === 'resonance'
          ? `共鳴判定［${String(p.emotion ?? '')}］`
          : p.kind === 'possession'
            ? `憑依判定［${String(p.emotion ?? '')}］`
            : p.kind === 'opposed'
              ? `対抗判定〈${String(p.skillName ?? '')}〉`
              : `〈${String(p.skillName ?? '')}〉`;
      return (
        <div key={ev.id} className="check-log-card">
          <span style={{ color: 'var(--text-muted)' }}>判定</span>　
          <span style={{ color: 'var(--sky)' }}>{String(p.characterName ?? '')}</span>
          {label} {r.numDice}DM&lt;={r.threshold} →{' '}
          <span style={{ color: 'var(--text)' }}>[{r.dice.join(', ')}]</span> → 成功数{r.successes}{' '}
          <b style={{ color: '#ffffff' }}>{r.outcomeLabel}</b>
          {p.isProxy ? <span style={{ color: 'var(--text-muted)' }}>（ホスト代理）</span> : null}
          {p.opposedOutcome ? <span style={{ color: 'var(--gold)' }}> ／ {String(p.opposedOutcome)}</span> : null}
          {p.howling ? (
            <b style={{ color: 'var(--lilac)' }}>
              {' '}／ ハウリング発生（1D6={String(p.howlingRoll ?? '')}{p.howlingText ? `: ${String(p.howlingText)}` : ''}）
            </b>
          ) : null}
          {p.deviated ? <b style={{ color: 'var(--danger-text)' }}> ／ 【逸脱】</b> : null}
        </div>
      );
    }

    if (ev.type === 'handout_revealed') {
      return (
        <div key={ev.id} className="handout-card">
          <div style={{ fontSize: 12, color: 'var(--sky)', fontWeight: 700 }}>情報公開: {String(p.title ?? p.id ?? '')}</div>
          <div>{String(p.text ?? '')}</div>
        </div>
      );
    }

    if (ev.type === 'dice_rolled') {
      return (
        <div key={ev.id} className="handout-card">
          {String(p.characterName)}が{String(p.formula)}を振った: {(p.rolls as number[]).join('、')}
        </div>
      );
    }

    if (ev.type === 'gauge_changed') {
      return (
        <div key={ev.id} className="handout-card">
          {String(p.name)}: {String(p.before)} → {String(p.after)}（{p.reached ? '達成' : `目標 ${String(p.goal)}`}）
        </div>
      );
    }

    if (ev.type === 'host_notice') {
      return (
        <div key={ev.id} className="host-notice-card">
          [ホスト通知] {String(p.message ?? '')}
        </div>
      );
    }

    if (ev.type === 'dl_instruction') {
      return (
        <div key={ev.id} className="host-notice-card" style={{ borderColor: 'var(--lilac)', color: 'var(--msg-secret)' }}>
          [DLへの指示] {String(p.text ?? '')}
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

    if (ev.type === 'echo_used') {
      return (
        <div key={ev.id} className="stat-log-card">
          残響効果 {String(p.characterName ?? '')}:{' '}
          {p.effect === 'noise_gate'
            ? `ノイズゲート（1D3=${String(p.roll ?? '')}） 〈∞共鳴〉${String(p.previousResonanceLevel ?? '')} → ${String(p.newResonanceLevel ?? '')}`
            : p.effect === 'echo'
              ? `エコー（成功数${(p.previousResult as { successes?: number } | undefined)?.successes ?? 0}の判定を振り直す）`
              : 'ハーモニー（ダイス追加）'}
        </div>
      );
    }

    if (ev.type === 'echo_gained') {
      return (
        <div key={ev.id} className="stat-log-card">
          {String(p.characterName ?? '')} は［∞残響］を得た: {String(p.scenarioName ?? '')}／{String(p.emotion ?? '')}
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

  return (
    <div className="session-shell">
      <header className="session-header">
        <div className="session-title">{snapshot.session.title}</div>
        <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>{snapshot.session.sceneTitle}</div>
        <div style={{ fontSize: 12, color: connected ? 'var(--green)' : 'var(--danger-text)' }}>
          {connected ? '接続中' : '再接続中…'}
        </div>
        <div style={{ flex: 1 }} />
        <button className="btn" type="button" onClick={() => void handleCopyRoomId()}>セッションIDコピー</button>
        <button className="btn" type="button" aria-pressed={speechOn} onClick={() => setSpeechOn(!speechOn)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M11 5 6 9H2v6h4l5 4V5z" />
            <path d="M15.5 8.5a5 5 0 0 1 0 7" />
          </svg>
          読み上げ: {speechOn ? 'オン' : 'オフ'}
        </button>
        {speechOn && (
          <button className="btn" type="button" disabled={!speaking} title="いまの描写の残りの読み上げを飛ばします（自分の画面だけ）" onClick={player.skip}>
            音声をスキップ
          </button>
        )}
        {speechOn && speaking && speechBlocked && (
          <span role="status" style={{ fontSize: 13, color: 'var(--gold)' }}>画面を押すと読み上げが始まります</span>
        )}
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
          <button className="btn" type="button" onClick={() => { setNotice(''); setHostOpen(true); }}>
            ホスト操作
          </button>
        )}
        <button className="btn" type="button" onClick={onExit}>ロビーへ</button>
      </header>

      <div className="session-body">
        <main
          className="session-main"
          style={
            snapshot.session.backgroundUrl
              ? { backgroundImage: `linear-gradient(rgb(18 18 18 / 75%), rgb(18 18 18 / 75%)), url("${snapshot.session.backgroundUrl}")` }
              : undefined
          }
        >
          <div className="speaker-strip">
            <div className={`speaker-pill ${activeSpeaker === 'narration' ? 'active' : ''}`}>
              <div className="speaker-circle font-display" style={{ fontWeight: 800 }}>
                {snapshot.dlAvatarUrl ? <img src={snapshot.dlAvatarUrl} alt="DL" /> : 'DL'}
              </div>
              <div>
                <div style={{ fontWeight: 700, fontSize: 14 }}>ディーラー</div>
                <div style={{ fontSize: 12, color: '#bdbdbd' }}>
                  {activeSpeaker === 'narration' ? '話しています' : '待機'}
                </div>
              </div>
            </div>
            {snapshot.npcs.map((npc) => {
              const isActive = activeSpeaker === `npc:${npc.name}`;
              const face = (isActive && npc.expressions?.[speaking?.expression ?? '']) || npc.avatarUrl;
              return (
                <div key={npc.id} className={`speaker-pill ${isActive ? 'active' : ''}`}>
                  <div className="speaker-circle">
                    {face ? <img src={face} alt={npc.name} /> : npc.initial}
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{npc.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {isActive ? '話しています' : 'NPC'}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {round && (
            <section aria-label="ラウンド進行" className="round-banner">
              <b style={{ color: 'var(--gold)' }}>第{round.state.round}ラウンド</b>
              <span>基準: {round.initiativeAbility}{round.plusSkillName ? `＋〈${round.plusSkillName}〉` : ''}</span>
              {isHost && <span>終了条件: {round.endCondition}</span>}
              <ol className="turn-order">
                {[
                  ...round.state.turnOrder,
                  ...round.state.waitingOrder,
                  ...round.state.participants.filter((p) => p.reactionFocus).map((p) => p.id),
                ].map((id) => {
                  const p = round.state.participants.find((x) => x.id === id)!;
                  const isCurrent = id === round.currentId;
                  const label = isCurrent ? '手番' : TURN_STATE_LABELS[p.state];
                  return (
                    <li key={id} className={isCurrent ? 'current' : ''} aria-current={isCurrent ? 'step' : undefined}>
                      {p.name}（{p.initiative}）{label && ` ${label}`}
                    </li>
                  );
                })}
              </ol>
              {!turnName && <span>全員の手番が終わりました。DLの描写のあと、次のラウンドへ進みます。</span>}
              {turnName && (isMyTurn || isHost) && (
                <>
                  {round.state.currentIndex < round.state.turnOrder.length && (
                    <button className="btn" type="button" disabled={snapshot.aiStatus.busy} onClick={() => send({ type: 'round_turn', action: 'wait' })}>
                      {isMyTurn ? '待機する' : `${turnName}を待機にする`}
                    </button>
                  )}
                  <button className="btn" type="button" disabled={snapshot.aiStatus.busy} onClick={() => send({ type: 'round_turn', action: 'pass' })}>
                    {isMyTurn ? '行動を放棄する' : `${turnName}の手番を飛ばす`}
                  </button>
                </>
              )}
              {canFocus && (
                <button className="btn" type="button" disabled={snapshot.aiStatus.busy} onClick={() => send({ type: 'round_turn', action: 'focus' })}>
                  リアクションに専念する
                </button>
              )}
              {isHost && (
                <button className="btn" type="button" disabled={snapshot.aiStatus.busy} onClick={() => send({ type: 'end_round' })}>
                  ラウンド進行を終える
                </button>
              )}
            </section>
          )}

          <section
            aria-label="メインログ"
            className="main-log"
          >
            {error && <div className="error-box">{error}</div>}
            {notice && <div className="stat-log-card" style={{ borderColor: 'var(--gold)', color: 'var(--gold)' }}>{notice}</div>}
            {snapshot.stopped && (
              <div className="stop-banner">現在ストップが出ています。展開や表現を和らげて再開してください。</div>
            )}
            {beforeStart && (
              <details className="rule-guide-details">
                <summary>ルール説明を見る</summary>
                <RuleGuide />
              </details>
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

          {snapshot.aiStatus.busy && (
            <div className="ai-status-banner">{snapshot.aiStatus.message}</div>
          )}

          {isHost && snapshot.pendingApproval && (
            <section aria-label="秘密漏れ確認" className="approval-panel">
              <div style={{ fontWeight: 700, color: 'var(--lilac)' }}>
                秘密情報の混入チェックに一致しました（公開前に確認してください）
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-sub)' }}>{snapshot.pendingApproval.reason}</div>
              <textarea
                className="textarea"
                style={{ minHeight: 130, fontFamily: 'monospace', fontSize: 13 }}
                value={approvalDraftText}
                onChange={(e) => setApprovalDraftText(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-white"
                  type="button"
                  onClick={() => {
                    try {
                      const parsed = JSON.parse(approvalDraftText) as NarrationSegmentView[];
                      send({ type: 'approve_pending_narration', segments: parsed });
                    } catch {
                      setError('確認用JSONの形式が不正です');
                    }
                  }}
                >
                  編集内容で公開
                </button>
                <button
                  className="btn"
                  type="button"
                  onClick={() => send({ type: 'approve_pending_narration' })}
                >
                  このまま公開
                </button>
                <button
                  className="btn btn-gold"
                  type="button"
                  onClick={() => send({ type: 'reject_pending_narration', regenerate: true })}
                >
                  作り直す
                </button>
                <button
                  className="btn btn-danger"
                  type="button"
                  onClick={() => send({ type: 'reject_pending_narration', regenerate: false })}
                >
                  破棄する
                </button>
              </div>
            </section>
          )}

          {beforeStart && (
            <section aria-label="セッション開始" className="check-panel">
              <div style={{ flex: '1 1 260px', fontSize: 14, color: 'var(--text-sub)' }}>
                {isHost
                  ? `参加者がそろったら開始してください。${snapshot.aiConfig.aiDlEnabled ? 'AI-DLが最初の描写をします。' : ''}`
                  : 'ホストがセッションを開始するのを待っています。'}
              </div>
              {isHost && (
                <button
                  className="btn btn-gold"
                  type="button"
                  disabled={snapshot.aiStatus.busy}
                  onClick={() => send({ type: 'start_session' })}
                >
                  セッション開始
                </button>
              )}
            </section>
          )}

          {snapshot.pendingEchoes.map((pe) => {
            const isSelf = pe.playerId === snapshot.viewer.playerId;
            return (
              <section key={pe.checkId} aria-label="エコーの確認" className="check-panel">
                <div style={{ flex: '1 1 260px', fontSize: 14, color: 'var(--text-sub)' }}>
                  {isSelf ? '［∞残響］を1つ使って、直前の判定を振り直せます。' : `${pe.characterName} がエコーを使うか選んでいます。`}
                </div>
                {isSelf && (
                  <button
                    className="btn btn-lilac"
                    type="button"
                    disabled={snapshot.aiStatus.busy || !selectedEchoId}
                    onClick={() => send({ type: 'use_echo', checkId: pe.checkId, echoId: selectedEchoId })}
                  >
                    エコーで振り直す
                  </button>
                )}
                {(isSelf || isHost) && (
                  <button
                    className="btn"
                    type="button"
                    disabled={snapshot.aiStatus.busy}
                    onClick={() => send({ type: 'decline_echo', checkId: pe.checkId })}
                  >
                    使わずに進める
                  </button>
                )}
              </section>
            );
          })}

          <div className="roll-toasts" role="status">
            {snapshot.events.filter((e) => rollToastIds.includes(e.id)).map((e) => {
              const p = e.payload;
              const result = p.result as CheckResult;
              return (
                <div key={e.id} className="roll-toast">
                  <div style={{ flex: '1 1 180px' }}>
                    <div style={{ fontSize: 13, color: 'var(--sky)', fontWeight: 700 }}>
                      {String(p.characterName ?? '')} ／{' '}
                      {p.kind === 'resonance' || p.kind === 'possession'
                        ? `${p.kind === 'resonance' ? '共鳴判定' : '憑依判定'}［${String(p.emotion ?? '')}］`
                        : `〈${String(p.skillName ?? '')}〉`}{' '}
                      {result.numDice}DM&lt;={result.threshold}
                    </div>
                    <div className="font-display" style={{ fontSize: 22, fontWeight: 800 }}>
                      成功数{result.successes} {result.outcomeLabel}
                    </div>
                  </div>
                  <div className="dice-row">
                    {result.dice.map((v, i) => (
                      <div key={i} className={diceFaceClass(v, result.threshold)}>{v}</div>
                    ))}
                  </div>
                  <button
                    className="btn"
                    type="button"
                    aria-label="判定結果を閉じる"
                    onClick={() => setRollToastIds((ids) => ids.filter((id) => id !== e.id))}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>

          {activePending ? (
            <section aria-label="判定パネル" className="check-panel">
              <div style={{ flex: '1 1 260px' }}>
                <div style={{ fontSize: 12, color: 'var(--lilac)', fontWeight: 700 }}>
                  DLから判定の依頼 ／ <span style={{ color: 'var(--gold)' }}>{activePending.characterName}</span>
                </div>
                <div className="font-display" style={{ fontSize: 24, fontWeight: 800 }}>
                  {activePending.kind === 'resonance'
                    ? `共鳴判定［${activePending.emotion}］`
                    : activePending.kind === 'possession'
                      ? `憑依判定［${activePending.emotion}］`
                      : activePending.kind === 'opposed'
                        ? `対抗判定〈${activePending.skillName}〉`
                        : `〈${activePending.skillName}〉`}{' '}
                  {activePending.numDice ?? 0}DM&lt;={activePending.threshold ?? 0}
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  {activePending.reason || 'ダイスを振ってください'}
                  {activePending.diceBonus ? ` ／ ダイスボーナス ${activePending.diceBonus >= 0 ? '+' : ''}${activePending.diceBonus}` : ''}
                  {activePending.usedBaseSkill ? ' ／ ベース技能で代用' : ''}
                  {activePending.harmonyApplied ? ' ／ ハーモニー適用済み' : ''}
                </div>
                {lastPossessionNeedingSurrender && resistancePendingForSelf?.checkId === activePending.checkId && selfChar && (
                  <button
                    className="btn btn-danger"
                    type="button"
                    style={{ marginTop: 8 }}
                    onClick={() =>
                      send({
                        type: 'possession_surrender',
                        characterId: selfChar.id,
                        cancelCheckId: activePending.checkId,
                      })
                    }
                  >
                    怪異に明け渡す（【憑依】を受け入れる）
                  </button>
                )}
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
                        send({
                          type: 'roll_check',
                          checkId: activePending.checkId,
                          useHarmony: useHarmony && canUseHarmony,
                          echoId: selectedEchoId,
                        });
                        setUseHarmony(false);
                      }}
                    >
                      {activePending.targetPlayerId === snapshot.viewer.playerId ? 'ダイスを振る' : '代わりに振る（ホスト）'}
                    </button>
                    {canUseHarmony && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-sub)' }}>
                        <input type="checkbox" checked={useHarmony} onChange={(e) => setUseHarmony(e.target.checked)} />
                        ハーモニーを使う（ダイス追加、残響を1つ消費）
                      </label>
                    )}
                  </>
                )}
                {isHost && (
                  <button className="btn" type="button" onClick={() => send({ type: 'cancel_check', checkId: activePending.checkId })}>
                    判定を取り消す
                  </button>
                )}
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
                  className={`select composer-kind-${chatKind}`}
                  value={chatKind}
                  disabled={beforeStart}
                  onChange={(e) => setMsgKind(normalizeChatKind(e.target.value))}
                >
                  <option value="action" style={{ color: CHAT_KIND_META.action.colorVar }}>行動宣言</option>
                  <option value="secret_to_dl" style={{ color: CHAT_KIND_META.secret_to_dl.colorVar }}>DLへ秘密</option>
                  <option value="rule_question" style={{ color: CHAT_KIND_META.rule_question.colorVar }}>ルール質問</option>
                </select>
                <label htmlFor="msg" style={{ position: 'absolute', left: -9999 }}>メッセージ</label>
                <input
                  id="msg"
                  className={`input composer-kind-${chatKind}`}
                  style={{ flex: '1 1 280px', fontSize: 16 }}
                  placeholder={CHAT_KIND_META[chatKind].placeholder(selfChar?.name)}
                  value={msgText}
                  onChange={(e) => setMsgText(e.target.value)}
                  disabled={snapshot.aiStatus.busy}
                />
                <button className="btn btn-white" type="submit" style={{ padding: '0 22px' }} disabled={snapshot.aiStatus.busy || turnBlocked || waitingChecks}>送る</button>
                {snapshot.canProceed && (
                  <button className="btn btn-gold" type="button" disabled={snapshot.aiStatus.busy} onClick={() => send({ type: 'proceed' })}>
                    進める
                  </button>
                )}
                <div style={{ flexBasis: '100%', fontSize: 12, color: 'var(--text-muted)' }}>
                  {snapshot.aiStatus.busy
                    ? 'AI-DLが生成中です。終わるまでメッセージを送れません。'
                    : beforeStart
                    ? 'セッション開始前に送れるのはルール質問だけです。'
                    : waitingChecks
                    ? '判定が終わるまで、次の行動宣言は送れません。'
                    : turnBlocked
                    ? turnName ? `いまは${turnName}の手番です。行動宣言は自分の手番に送れます。` : '全員の手番が終わりました。DLの描写を待っています。'
                    : round && chatKind === 'action'
                    ? `あなたの手番です。行動宣言を送ると手番が終わります。${snapshot.aiConfig.aiDlEnabled ? '全員の手番が終わるか、誰かが「進める」を押すと、AI-DLが描写します。' : ''}`
                    : snapshot.aiConfig.aiDlEnabled && chatKind === 'action'
                    ? `行動宣言 ${snapshot.declarationCount}/${snapshot.declarationTargetCount}人 ／ 全員そろうか、誰かが「進める」を押すと、AI-DLが描写します（ボイスチャットの会話は届きません）`
                    : snapshot.aiConfig.aiDlEnabled
                    ? '送ったメッセージはAI-DLへ渡ります（ボイスチャットの会話は届きません）'
                    : `行動宣言 ${snapshot.declarationCount}/${snapshot.declarationTargetCount}人 ／ 全員そろうとDLへ進みます（ボイスチャットの会話は届きません）`}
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
              {unusedEchoes.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label className="label">
                    使う［∞残響］（未使用 {unusedEchoes.length}）
                    <select className="select" value={selectedEchoId} onChange={(e) => setEchoId(e.target.value)}>
                      {unusedEchoes.map((e) => (
                        <option key={e.id} value={e.id}>{e.scenarioName}／{e.emotion}</option>
                      ))}
                    </select>
                  </label>
                  {snapshot.session.state === 'playing' && !isSpectator && (
                    <button
                      className="btn"
                      type="button"
                      onClick={() => {
                        if (window.confirm('［∞残響］を1つ使い、〈∞共鳴〉を1D3下げますか？')) {
                          send({ type: 'use_noise_gate', echoId: selectedEchoId });
                        }
                      }}
                    >
                      ノイズゲートを使う（〈∞共鳴〉−1D3）
                    </button>
                  )}
                </div>
              )}
              {canGainEcho && (
                <form
                  className="card"
                  style={{ padding: 12 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    send({ type: 'gain_echo', scenarioName: echoScenario ?? snapshot.session.title, emotion: echoEmotion });
                  }}
                >
                  <div style={{ fontWeight: 700 }}>生還した共鳴者は［∞残響］を得ます</div>
                  <label className="label">
                    シナリオ名
                    <input
                      className="input"
                      value={echoScenario ?? snapshot.session.title}
                      onChange={(e) => setEchoScenario(e.target.value)}
                      required
                    />
                  </label>
                  <label className="label">
                    感情
                    <select className="select" value={echoEmotion} onChange={(e) => setEchoEmotion(e.target.value)}>
                      {EMOTIONS.map((em) => <option key={em.name} value={em.name}>{em.name}</option>)}
                    </select>
                  </label>
                  <button className="btn btn-gold" type="submit">残響を記入する</button>
                </form>
              )}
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

          {!isSpectator && (
            <section aria-label="配慮設定" className="secret-box" style={{ borderStyle: 'solid', borderColor: 'var(--border-strong)' }}>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>扱ってほしくない感情・題材（DLのみ参照）</div>
              <input
                className="input"
                style={{ minHeight: 36, fontSize: 13 }}
                value={selfNgDraft}
                onChange={(e) => setSelfNgDraft(e.target.value)}
                placeholder="例: 虫、閉所、家族の喪失"
              />
              <button
                className="btn"
                style={{ minHeight: 32, fontSize: 12, alignSelf: 'flex-start' }}
                type="button"
                onClick={() => {
                  void api
                    .updateRoomMember(roomId, { ngTopics: selfNgDraft })
                    .then(() => setNotice('配慮設定を保存しました'))
                    .catch((err) => setError(err instanceof Error ? err.message : '保存失敗'));
                }}
              >
                保存
              </button>
            </section>
          )}
        </aside>
      </div>

      {hostOpen && isHost && (
        <div className="modal-backdrop" onClick={() => setHostOpen(false)}>
          <div className="host-drawer" role="dialog" aria-label="ホスト操作" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="font-display" style={{ fontSize: 22, fontWeight: 800 }}>ホスト操作</div>
              <button className="btn" type="button" onClick={() => setHostOpen(false)}>閉じる</button>
            </div>
            <div className="host-layout">
            <nav aria-label="ホスト操作" className="host-nav">
              {HOST_MENU.map(([group, items]) => (
                <div key={group} className="host-nav-group">
                  <div className="host-nav-title">{group}</div>
                  {items.map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={`group-tab ${hostTab === key ? 'active' : ''}`}
                      aria-current={hostTab === key ? 'page' : undefined}
                      onClick={() => {
                        setHostTab(key);
                        setError('');
                        setNotice('');
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ))}
            </nav>
            <div key={hostTab} className="host-panel">
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>{hostItem[1]}</h2>
              <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>{hostItem[2]}</div>
            </div>
            {error && <div role="alert" className="error-box">{error}</div>}
            {notice && <div role="status" className="stat-log-card" style={{ borderColor: 'var(--gold)', color: 'var(--gold)' }}>{notice}</div>}

            {hostTab === 'ai' && (
              <>
                <div className="card">
                  <button
                    className="btn btn-gold"
                    type="button"
                    disabled={snapshot.aiStatus.busy}
                    onClick={() => {
                      send({ type: 'trigger_ai_turn' });
                      setHostOpen(false);
                    }}
                  >
                    今すぐAI-DLに進行させる
                  </button>
                </div>

                <div className="card">
                  <div style={{ fontWeight: 700 }}>DLへの非公開指示（PLには見えません）</div>
                  <textarea
                    className="textarea"
                    value={dlDirective}
                    onChange={(e) => setDlDirective(e.target.value)}
                    placeholder="例: この場面はもっと短くまとめてください"
                  />
                  <button
                    className="btn btn-white"
                    type="button"
                    onClick={() => {
                      if (!dlDirective.trim()) return;
                      send({ type: 'dl_instruction', text: dlDirective.trim() });
                      setDlDirective('');
                    }}
                  >
                    指示を保存
                  </button>
                </div>

              </>
            )}

            {hostTab === 'aiconfig' && (
              <div className="card">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={snapshot.aiConfig.aiDlEnabled}
                  onChange={(e) =>
                    send({
                      type: 'update_ai_config',
                      aiConfig: { aiDlEnabled: e.target.checked },
                    })
                  }
                />
                AI-DLによる自動進行を有効にする
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
                <input
                  type="checkbox"
                  checked={snapshot.aiConfig.secretLeakCheck}
                  onChange={(e) =>
                    send({
                      type: 'update_ai_config',
                      aiConfig: { secretLeakCheck: e.target.checked },
                    })
                  }
                />
                秘密の言葉が描写に混ざったら、公開前に確認する
              </label>
              {llmPresets.length > 0 && (
                <>
                  <label className="label">
                    描写に使うプリセット
                    <select
                      className="select"
                      value={snapshot.aiConfig.dlPresetId ?? ''}
                      onChange={(e) =>
                        send({ type: 'update_ai_config', aiConfig: { dlPresetId: e.target.value || null } })
                      }
                    >
                      <option value="">（既定）</option>
                      {llmPresets.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
                    </select>
                  </label>
                  <label className="label">
                    判定が必要かを決めるプリセット
                    <select
                      className="select"
                      value={snapshot.aiConfig.gatePresetId ?? ''}
                      onChange={(e) =>
                        send({ type: 'update_ai_config', aiConfig: { gatePresetId: e.target.value || null } })
                      }
                    >
                      <option value="">（描写と同じ）</option>
                      {llmPresets.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
                    </select>
                  </label>
                  <label className="label">
                    記憶の要約に使うプリセット
                    <select
                      className="select"
                      value={snapshot.aiConfig.summaryPresetId ?? ''}
                      onChange={(e) =>
                        send({ type: 'update_ai_config', aiConfig: { summaryPresetId: e.target.value || null } })
                      }
                    >
                      <option value="">（描写と同じ）</option>
                      {llmPresets.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}
                    </select>
                  </label>
                </>
              )}
              </div>
            )}

            {hostTab === 'voice' && <VoiceSettings roomId={roomId} />}
            {hostTab === 'prep' && (
              <div className="card">
                <label className="label">
                  タイトル
                  <input className="input" value={prepTitle} onChange={(e) => setPrepTitle(e.target.value)} />
                </label>
                <label className="label">
                  概要
                  <textarea className="textarea" value={prepSummary} onChange={(e) => setPrepSummary(e.target.value)} />
                </label>
                <label className="label">
                  公開ハンドアウト
                  <textarea className="textarea" value={prepPublicHandout} onChange={(e) => setPrepPublicHandout(e.target.value)} />
                </label>
                <label className="label">
                  シナリオ本文（DLのみ）
                  <textarea className="textarea" style={{ minHeight: 120 }} value={prepBody} onChange={(e) => setPrepBody(e.target.value)} />
                </label>
                <label className="label">
                  ハウスルール
                  <textarea className="textarea" value={prepHouseRules} onChange={(e) => setPrepHouseRules(e.target.value)} />
                </label>
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>PL別 秘匿ハンドアウト・配慮事項</div>
                {snapshot.members.map((m) => (
                  <div key={m.playerId} className="stat-box" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{m.displayName}{m.character ? `（${m.character.name}）` : ''}</div>
                    {m.ngTopics && <div style={{ fontSize: 12, color: 'var(--danger-text)' }}>NG題材: {m.ngTopics}</div>}
                    <textarea
                      className="textarea"
                      style={{ minHeight: 60 }}
                      value={prepSecrets[m.playerId] ?? ''}
                      placeholder="秘匿ハンドアウト（該当PLとDLのみ参照）"
                      onChange={(e) => setPrepSecrets((prev) => ({ ...prev, [m.playerId]: e.target.value }))}
                    />
                  </div>
                ))}
                <button
                  className="btn btn-gold"
                  type="button"
                  onClick={() => {
                    void api
                      .updateRoomPrep(roomId, {
                        scenarioTitle: prepTitle,
                        summary: prepSummary,
                        scenarioBody: prepBody,
                        publicHandout: prepPublicHandout,
                        houseRules: prepHouseRules,
                        secretHandouts: prepSecrets,
                      })
                      .then(() => setNotice('準備内容を更新しました'))
                      .catch((err) => setError(err instanceof Error ? err.message : '更新失敗'));
                  }}
                >
                  準備内容を保存
                </button>
              </div>
            )}

            {hostTab === 'memory' && (
              <>
                <div className="card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ fontWeight: 700 }}>記憶（要約・事実・NPC）</div>
                    <button
                      className="btn"
                      type="button"
                      onClick={() => {
                        void api
                          .summarizeMemory(roomId)
                          .then(() => setNotice('ログを要約しました'))
                          .catch((err) => setError(err instanceof Error ? err.message : '要約失敗'));
                      }}
                    >
                      今すぐ要約
                    </button>
                  </div>
                  {(snapshot.memory ?? []).length === 0 ? (
                    <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>記憶はまだありません。</div>
                  ) : (
                    (snapshot.memory ?? []).map((mem) => (
                      <div key={mem.id} className="stat-box" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ fontSize: 12, color: 'var(--gold)' }}>
                          {mem.kind === 'summary' ? '要約' : mem.kind === 'npc' ? 'NPCメモ' : '確定した事実'}
                        </div>
                        {editingMemId === mem.id ? (
                          <>
                            <textarea
                              className="textarea"
                              value={editingMemContent}
                              onChange={(e) => setEditingMemContent(e.target.value)}
                            />
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                className="btn btn-white"
                                type="button"
                                onClick={() => {
                                  void api
                                    .updateMemory(roomId, mem.id, { kind: mem.kind, content: editingMemContent })
                                    .then(() => setEditingMemId(null))
                                    .catch((err) => setError(err instanceof Error ? err.message : '更新失敗'));
                                }}
                              >
                                保存
                              </button>
                              <button className="btn" type="button" onClick={() => setEditingMemId(null)}>取消</button>
                            </div>
                          </>
                        ) : (
                          <>
                            <div style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{mem.content}</div>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                className="btn"
                                style={{ minHeight: 30, fontSize: 12 }}
                                type="button"
                                onClick={() => {
                                  setEditingMemId(mem.id);
                                  setEditingMemContent(mem.content);
                                }}
                              >
                                編集
                              </button>
                              <button
                                className="btn btn-danger"
                                style={{ minHeight: 30, fontSize: 12 }}
                                type="button"
                                onClick={() => void api.deleteMemory(roomId, mem.id)}
                              >
                                削除
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    ))
                  )}
                </div>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>記憶を追加</div>
                  <select className="select" value={newMemKind} onChange={(e) => setNewMemKind(e.target.value as 'fact' | 'npc' | 'summary')}>
                    <option value="fact">確定した事実</option>
                    <option value="npc">NPCメモ</option>
                    <option value="summary">要約</option>
                  </select>
                  <textarea className="textarea" value={newMemContent} onChange={(e) => setNewMemContent(e.target.value)} />
                  <button
                    className="btn btn-white"
                    type="button"
                    onClick={() => {
                      if (!newMemContent.trim()) return;
                      void api
                        .addMemory(roomId, { kind: newMemKind, content: newMemContent.trim() })
                        .then(() => setNewMemContent(''))
                        .catch((err) => setError(err instanceof Error ? err.message : '追加失敗'));
                    }}
                  >
                    追加する
                  </button>
                </div>
              </>
            )}

            {hostTab === 'narration' && (
              <>
              {(snapshot.scenario?.sceneNames.length ?? 0) > 0 && plWithChar.length > 0 && (
              <div className="card">
                <div style={{ fontWeight: 700 }}>PCのいる場面（選ぶとすぐに変わります）</div>
                {plWithChar.map((m) => {
                  const current = m.sceneTitle ?? '';
                  return (
                    <label key={m.playerId} className="label">
                      {m.character?.name ?? m.displayName}
                      <select
                        className="select"
                        value={current}
                        onChange={(e) => send({ type: 'set_scene', characterId: m.characterId, sceneTitle: e.target.value })}
                      >
                        {[...new Set([current, ...snapshot.scenario!.sceneNames])].map((name) => (
                          <option key={name} value={name}>{name}</option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
              )}
              <div className="card">
                <div style={{ fontWeight: 700 }}>描写・セリフを書く</div>
                <label className="label">
                  全員の場面も変えるなら、その名前（任意）
                  <input className="input" list="scene-names" value={narScene} onChange={(e) => setNarScene(e.target.value)} placeholder={snapshot.session.sceneTitle} />
                  <datalist id="scene-names">
                    {snapshot.scenario?.sceneNames.map((name) => <option key={name} value={name} />)}
                  </datalist>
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
                    全員の行動宣言を取り消す
                  </button>
                </div>
              </div>
              </>
            )}

            {hostTab === 'check' && (
              <div className="card">
                <label className="label">
                  判定の種類
                  <select
                    className="select"
                    value={reqKind}
                    onChange={(e) => setReqKind(e.target.value as 'skill' | 'resonance' | 'opposed' | 'possession')}
                  >
                    <option value="skill">技能判定</option>
                    <option value="resonance">共鳴判定</option>
                    <option value="opposed">対抗判定</option>
                    <option value="possession">憑依判定</option>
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
                {reqKind === 'skill' || reqKind === 'opposed' ? (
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
                    {reqKind === 'opposed' && (
                      <>
                        <label className="label">
                          相手PC（空欄ならNPC）
                          <select className="select" value={reqOpponentPlayerId} onChange={(e) => setReqOpponentPlayerId(e.target.value)}>
                            <option value="">（NPC相手）</option>
                            {plWithChar.map((m) => (
                              <option key={m.playerId} value={m.playerId}>{m.character?.name}</option>
                            ))}
                          </select>
                        </label>
                        {reqOpponentPlayerId ? (
                          <label className="label">
                            相手PCの技能
                            <select className="select" value={reqOpponentSkillId} onChange={(e) => setReqOpponentSkillId(e.target.value)}>
                              {allSkills.filter((s) => s.kind !== 'resonance').map((s) => (
                                <option key={s.id} value={s.id}>〈{s.name}〉</option>
                              ))}
                            </select>
                          </label>
                        ) : (
                          <label className="label">
                            相手NPC名
                            <input className="input" value={reqOpponentNpc} onChange={(e) => setReqOpponentNpc(e.target.value)} placeholder="例: 追跡者" />
                          </label>
                        )}
                        <label className="label">
                          守備側（同数時の勝者）
                          <select className="select" value={reqDefender} onChange={(e) => setReqDefender(e.target.value as 'a' | 'b' | 'none')}>
                            <option value="b">相手側（b）</option>
                            <option value="a">対象側（a）</option>
                            <option value="none">なし（引き分け）</option>
                          </select>
                        </label>
                      </>
                    )}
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
                      {reqKind === 'resonance' && (
                        <label className="label" style={{ flex: 1 }}>
                          上昇値
                          <input className="input" type="number" min={1} value={reqIncrease} onChange={(e) => setReqIncrease(Number(e.target.value))} />
                        </label>
                      )}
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
                        : reqKind === 'opposed'
                          ? {
                              skillId: reqSkillId,
                              specialty: reqSpecialty,
                              diceBonus: reqBonus,
                              opponentPlayerId: reqOpponentPlayerId || undefined,
                              opponentSkillId: reqOpponentSkillId,
                              opponentNpc: reqOpponentNpc,
                              defender: reqDefender,
                            }
                          : { strength: reqStrength, increase: reqKind === 'possession' ? 1 : reqIncrease, emotion: reqEmotion, diceBonus: reqBonus }),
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

            {hostTab === 'round' && (
              <div className="card">
                <label className="label">
                  イニシアチブに使う能力値
                  <select className="select" value={roundAbility} onChange={(e) => setRoundAbility(e.target.value)}>
                    {ALLOCATABLE_ABILITIES.map((ab) => <option key={ab} value={ab}>{ab}</option>)}
                  </select>
                </label>
                <label className="label">
                  加算する技能
                  <select className="select" value={roundSkillId} onChange={(e) => setRoundSkillId(e.target.value)}>
                    <option value="">（なし）</option>
                    {allSkills.filter((s) => s.kind !== 'resonance').map((s) => (
                      <option key={s.id} value={s.id}>〈{s.name}〉</option>
                    ))}
                  </select>
                </label>
                <label className="label">
                  終了条件（PLの画面には出ません）
                  <input className="input" value={roundEnd} onChange={(e) => setRoundEnd(e.target.value)} placeholder="例: 怪異を退ける" />
                </label>
                <button
                  className="btn btn-gold"
                  type="button"
                  disabled={round !== null || snapshot.session.state !== 'playing' || snapshot.aiStatus.busy}
                  onClick={() => {
                    send({ type: 'start_round', ability: roundAbility, plusSkill: roundSkillId, endCondition: roundEnd });
                    setHostOpen(false);
                  }}
                >
                  {round ? 'ラウンド進行中です' : 'ラウンド進行を始める'}
                </button>
              </div>
            )}

            {hostTab === 'stat' && (
              <div className="card">
                <label className="label">
                  対象キャラクター
                  <select className="select" value={statTarget?.characterId ?? ''} onChange={(e) => { setStatCharId(e.target.value); clearStatInputs(); }}>
                    {plWithChar.map((m) => (
                      <option key={m.characterId!} value={m.characterId!}>{m.character?.name}</option>
                    ))}
                  </select>
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label className="label">
                    HP
                    <input className="input" type="number" value={statHp} onChange={(e) => setStatHp(e.target.value)} placeholder={statNow ? `今は ${statNow.hp} / ${statNow.maxHp}` : ''} />
                  </label>
                  <label className="label">
                    MP
                    <input className="input" type="number" value={statMp} onChange={(e) => setStatMp(e.target.value)} placeholder={statNow ? `今は ${statNow.mp} / ${statNow.maxMp}` : ''} />
                  </label>
                  <label className="label">
                    〈∞共鳴〉
                    <input className="input" type="number" value={statRes} onChange={(e) => setStatRes(e.target.value)} placeholder={statNow ? `今は ${statNow.resonanceLevel}` : ''} />
                  </label>
                  <label className="label">
                    〈根性〉
                    <input className="input" type="number" value={statKonjo} onChange={(e) => setStatKonjo(e.target.value)} placeholder={statNow ? `今は ${statNow.konjoLevel}` : ''} />
                  </label>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {ALL_CONDITIONS.map((cond) => (
                    <label key={cond} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13 }}>
                      <input
                        type="checkbox"
                        checked={(statConds ?? statNow?.conditions ?? []).includes(cond)}
                        onChange={(e) =>
                          setStatConds((prev) => {
                            const cur = prev ?? statNow?.conditions ?? [];
                            return e.target.checked ? [...cur, cond] : cur.filter((c) => c !== cond);
                          })
                        }
                      />
                      {cond}
                    </label>
                  ))}
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>空欄の数値と、触っていない状態は変わりません。</div>
                <label className="label">
                  修正理由
                  <input className="input" value={statReason} onChange={(e) => setStatReason(e.target.value)} />
                </label>
                <button
                  className="btn btn-white"
                  type="button"
                  onClick={() => {
                    const characterId = statTarget?.characterId;
                    if (!characterId) return;
                    const changes: Record<string, unknown> = statConds ? { conditions: statConds } : {};
                    if (statHp !== '') changes.hp = Number(statHp);
                    if (statMp !== '') changes.mp = Number(statMp);
                    if (statRes !== '') changes.resonanceLevel = Number(statRes);
                    if (statKonjo !== '') changes.konjoLevel = Number(statKonjo);
                    if (Object.keys(changes).length === 0) return;
                    send({ type: 'adjust_stat', characterId, changes, reason: statReason });
                    setStatReason('');
                    clearStatInputs();
                  }}
                >
                  数値を更新する
                </button>
              </div>
            )}

            {hostTab === 'secret' && (
              <>
                <div className="card">
                  <select className="select" aria-label="送る相手" value={secretTargetId || snapshot.members.find((m) => m.playerId !== snapshot.viewer.playerId)?.playerId || ''} onChange={(e) => setSecretTargetId(e.target.value)}>
                    {snapshot.members.filter((m) => m.playerId !== snapshot.viewer.playerId).map((m) => (
                      <option key={m.playerId} value={m.playerId}>{m.character?.name ?? m.displayName}</option>
                    ))}
                  </select>
                  <textarea className="textarea" aria-label="秘密メッセージの本文" value={secretText} onChange={(e) => setSecretText(e.target.value)} />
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
              </>
            )}

            {hostTab === 'redo' && (
              <>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>直前の描写を作り直す（判定結果は変えません）</div>
                  <input
                    className="input"
                    value={regenDirective}
                    onChange={(e) => setRegenDirective(e.target.value)}
                    placeholder="修正方針（任意）"
                  />
                  <button
                    className="btn"
                    type="button"
                    disabled={snapshot.aiStatus.busy}
                    onClick={() => {
                      send({ type: 'regenerate_narration', directive: regenDirective });
                      setRegenDirective('');
                      setHostOpen(false);
                    }}
                  >
                    作り直す
                  </button>
                </div>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>前の発言まで巻き戻す</div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>選んだ行より後の発言と判定を取り消し、HP・MP・共鳴を計算し直します。新しい順に20件まで表示します。</div>
                  {[...snapshot.events].reverse().flatMap((ev) => {
                    const label = rewindLabel(ev);
                    return label ? [{ ev, label }] : [];
                  }).slice(0, 20).map(({ ev, label }) => (
                    <div key={ev.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 13 }}>
                      <span className="host-rewind-label" title={label}>{label}</span>
                      <button
                        className="btn"
                        type="button"
                        aria-label={`「${label.slice(0, 40)}」まで戻す`}
                        onClick={() => {
                          if (window.confirm(`次の行より後を取り消しますか？\n${label.slice(0, 80)}`)) {
                            send({ type: 'rewind', targetSeq: ev.seq });
                          }
                        }}
                      >
                        ここまで戻す
                      </button>
                    </div>
                  ))}
                  <button
                    className="btn btn-danger"
                    type="button"
                    onClick={() => {
                      if (window.confirm('最初からすべて巻き戻しますか？')) send({ type: 'rewind', targetSeq: 0 });
                    }}
                  >
                    最初からやり直す
                  </button>
                </div>
              </>
            )}

            {hostTab === 'manage' && (
              <>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>ログの書き出し</div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button className="btn" type="button" onClick={() => void handleExportLog('txt', false)}>TXT（秘密なし）</button>
                    <button className="btn" type="button" onClick={() => void handleExportLog('txt', true)}>TXT（秘密あり）</button>
                    <button className="btn" type="button" onClick={() => void handleExportLog('html', false)}>HTML（秘密なし）</button>
                    <button className="btn" type="button" onClick={() => void handleExportLog('html', true)}>HTML（秘密あり）</button>
                  </div>
                </div>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>別のブラウザで入り直すための引き継ぎコード</div>
                  <select className="select" aria-label="引き継ぐ参加者" value={handoverTargetId || snapshot.members.find((m) => m.playerId !== snapshot.viewer.playerId)?.playerId || ''} onChange={(e) => setHandoverTargetId(e.target.value)}>
                    {snapshot.members.filter((m) => m.playerId !== snapshot.viewer.playerId).map((m) => (
                      <option key={m.playerId} value={m.playerId}>{m.displayName}</option>
                    ))}
                  </select>
                  <button className="btn btn-white" type="button" onClick={() => void handleIssueHandover()}>発行する</button>
                  {issuedCode && <div className="stat-log-card">引き継ぎコード: <b>{issuedCode}</b></div>}
                </div>
                <div className="card">
                  <div style={{ fontWeight: 700 }}>セッションの状態</div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>シナリオが終わったら「終了」にしてください。PLが［∞残響］を記入できるようになります。</div>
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
                  <div style={{ fontWeight: 700 }}>ルームを閉じる</div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    ログ、キャラクターの割り当て、記憶をすべて削除します。元に戻せません。書き出しが必要なら先に済ませてください。
                  </div>
                  <button className="btn btn-danger" type="button" onClick={() => void handleCloseRoom()}>ルームを閉じる</button>
                </div>
              </>
            )}
            </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
