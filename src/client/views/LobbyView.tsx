import { useRef, useState } from 'react';
import { findEmotion } from '../../rules/client.ts';
import {
  api,
  clearStoredToken,
  setStoredToken,
  type LlmPresetView,
  type PlayerInfo,
  type RoomSummary,
  type SavedCharacter,
  type ScenarioCatalogItem,
} from '../api.ts';
import { LlmSettingsView } from './LlmSettingsView.tsx';
import { RuleGuide } from './RuleGuide.tsx';
import { ScenarioManager } from './ScenarioManager.tsx';

interface LobbyViewProps {
  player: PlayerInfo | null;
  rooms: RoomSummary[];
  characters: SavedCharacter[];
  presets: LlmPresetView[];
  scenarios: ScenarioCatalogItem[];
  initialRoomId: string;
  onAuthenticated: (player: PlayerInfo) => void;
  onRefresh: () => Promise<void>;
  onOpenRoom: (roomId: string) => void;
  onNewCharacter: () => void;
  onEditCharacter: (character: SavedCharacter) => void;
  onCreateCharacterForRoom: (join: { roomId: string; passphrase: string; ngTopics: string }, quickStart: boolean) => void;
}

function emotionCategory(name: string): string {
  return findEmotion(name)?.category ?? '傷';
}

export function LobbyView(props: LobbyViewProps) {
  const [tab, setTab] = useState<'rooms' | 'characters' | 'rules' | 'scenarios' | 'llm'>('rooms');
  const [displayName, setDisplayName] = useState('');
  const [handoverCode, setHandoverCode] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // ルーム作成
  const [roomTitle, setRoomTitle] = useState('');
  const [sceneTitle, setSceneTitle] = useState('');
  const [createPass, setCreatePass] = useState('');
  const [quickstart, setQuickstart] = useState(false);
  const [selectedScenarioId, setSelectedScenarioId] = useState('');
  const [aiDlEnabled, setAiDlEnabled] = useState(true);
  const [dlPresetId, setDlPresetId] = useState('');
  const [hostCharId, setHostCharId] = useState('');

  // ルーム参加
  const [joinRoomId, setJoinRoomId] = useState(props.initialRoomId);
  const [joinPass, setJoinPass] = useState('');
  const [joinRole, setJoinRole] = useState<'pl' | 'spectator'>('pl');
  const [joinCharId, setJoinCharId] = useState(props.characters[0]?.id ?? '');
  const [ngTopics, setNgTopics] = useState('');

  const importRef = useRef<HTMLInputElement>(null);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await api.registerPlayer(displayName.trim());
      setStoredToken(res.token);
      props.onAuthenticated(res.player);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登録に失敗しました');
    }
  };

  const handleClaimHandover = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await api.claimHandover(handoverCode.trim());
      setStoredToken(res.token);
      props.onAuthenticated(res.player);
      props.onOpenRoom(res.roomId);
    } catch (err) {
      setError(err instanceof Error ? err.message : '引き継ぎに失敗しました');
    }
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!selectedScenarioId) {
      setError('使用するシナリオを選択してください');
      return;
    }
    try {
      const res = await api.createRoom({
        title: roomTitle.trim(),
        sceneTitle: sceneTitle.trim(),
        passphrase: createPass,
        quickstart,
        scenarioId: selectedScenarioId,
        characterId: hostCharId || null,
        aiConfig: {
          aiDlEnabled,
          dlPresetId: dlPresetId || null,
        },
      });
      await props.onRefresh();
      props.onOpenRoom(res.roomId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ルーム作成に失敗しました');
    }
  };

  const handleOpenRoom = async (roomId: string) => {
    setError('');
    try {
      await api.getRoomState(roomId);
      props.onOpenRoom(roomId);
    } catch (err) {
      // 閉じられたルームや、抜けたルームは一覧からも外す
      setError(err instanceof Error ? err.message : 'ルームを開けませんでした');
      await props.onRefresh();
    }
  };

  const handleLeaveRoom = async (roomId: string, title: string) => {
    if (!window.confirm(`「${title}」から抜けますか？ 再び入るにはルームID（合言葉があれば合言葉も）が必要です。`)) return;
    setError('');
    try {
      await api.leaveRoom(roomId);
      await props.onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ルームから抜けられませんでした');
    }
  };

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const rid = joinRoomId.trim();
      // 共鳴者が1つもないPLは、参加せずにウィザードで作る。保存したあとで参加する
      if (joinRole === 'pl' && props.characters.length === 0) {
        const { quickstart: qs } = await api.checkRoomJoin(rid, joinPass);
        props.onCreateCharacterForRoom({ roomId: rid, passphrase: joinPass, ngTopics }, qs);
        return;
      }
      await api.joinRoom(rid, {
        passphrase: joinPass,
        role: joinRole,
        characterId: joinRole === 'pl' ? joinCharId || null : null,
        ngTopics,
      });
      await props.onRefresh();
      props.onOpenRoom(rid);
    } catch (err) {
      setError(err instanceof Error ? err.message : '参加に失敗しました');
    }
  };

  const handleCopyCcfolia = async (ch: SavedCharacter) => {
    setError('');
    try {
      const piece = await api.getCcfolia(ch.id);
      await navigator.clipboard.writeText(JSON.stringify(piece));
      setNotice(`「${ch.name}」のココフォリア駒をコピーしました`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'コピーに失敗しました');
    }
  };

  const handleExportChar = async (ch: SavedCharacter) => {
    setError('');
    try {
      const data = await api.exportCharacter(ch.id);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${ch.name}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : '書き出しに失敗しました');
    }
  };

  const handleImportChar = async (file: File) => {
    setError('');
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      await api.importCharacter(parsed);
      await props.onRefresh();
      setNotice('キャラクターを読み込みました');
    } catch (err) {
      setError(err instanceof Error ? err.message : '読み込みに失敗しました');
    }
  };

  const handleDuplicate = async (ch: SavedCharacter) => {
    setError('');
    try {
      await api.duplicateCharacter(ch.id);
      await props.onRefresh();
      setNotice(`「${ch.name}」を複製しました`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '複製に失敗しました');
    }
  };

  const handleDelete = async (ch: SavedCharacter) => {
    if (!window.confirm(`「${ch.name}」を削除しますか？`)) return;
    setError('');
    try {
      await api.deleteCharacter(ch.id);
      await props.onRefresh();
      setNotice(`「${ch.name}」を削除しました`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '削除に失敗しました');
    }
  };

  if (!props.player) {
    return (
      <div className="page-shell">
        <div className="page-container" style={{ maxWidth: 560 }}>
          <div>
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>非公式オンラインセッションツール</div>
            <h1 className="wizard-h1" style={{ marginTop: 4 }}>エモクロアTRPG</h1>
          </div>
          {error && <div className="error-box">{error}</div>}
          <form className="card" onSubmit={handleRegister}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>表示名を決めてはじめる</div>
            <label className="label">
              表示名
              <input
                className="input"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="例: 湊"
                required
              />
            </label>
            <button className="btn btn-gold" type="submit">登録してロビーへ</button>
          </form>
          <form className="card" onSubmit={handleClaimHandover}>
            <div style={{ fontWeight: 700, fontSize: 15 }}>別のブラウザから引き継ぐ</div>
            <label className="label">
              ホストから受け取った引き継ぎコード
              <input
                className="input"
                value={handoverCode}
                onChange={(e) => setHandoverCode(e.target.value)}
                placeholder="コードを入力"
                required
              />
            </label>
            <button className="btn" type="submit">引き継いで参加</button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="page-shell">
      <div className="page-container">
        <header className="wizard-header">
          <div style={{ flex: '1 1 320px' }}>
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              ログイン中: <span style={{ color: 'var(--gold)' }}>{props.player.displayName}</span>
            </div>
            <h1 className="wizard-h1">ロビー</h1>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              className={`group-tab ${tab === 'rooms' ? 'active' : ''}`}
              type="button"
              onClick={() => setTab('rooms')}
            >
              ルーム
            </button>
            <button
              className={`group-tab ${tab === 'characters' ? 'active' : ''}`}
              type="button"
              onClick={() => setTab('characters')}
            >
              共鳴者一覧（{props.characters.length}）
            </button>
            <button
              className={`group-tab ${tab === 'rules' ? 'active' : ''}`}
              type="button"
              onClick={() => setTab('rules')}
            >
              ルール説明
            </button>
            <button
              className={`group-tab ${tab === 'scenarios' ? 'active' : ''}`}
              type="button"
              onClick={() => setTab('scenarios')}
            >
              シナリオ（{props.scenarios.length}）
            </button>
            <button
              className={`group-tab ${tab === 'llm' ? 'active' : ''}`}
              type="button"
              onClick={() => setTab('llm')}
            >
              LLM設定
            </button>
            <button
              className="btn"
              type="button"
              onClick={() => {
                clearStoredToken();
                location.reload();
              }}
            >
              切替
            </button>
          </div>
        </header>

        {error && <div className="error-box">{error}</div>}
        {notice && (
          <div className="stat-log-card" style={{ borderColor: 'var(--gold)', color: 'var(--gold)' }}>
            {notice}
          </div>
        )}

        {tab === 'rooms' ? (
          <div className="wizard-grid">
            <div className="wizard-main">
              <div className="card">
                <div style={{ fontWeight: 700, fontSize: 16 }}>参加中のルーム</div>
                {props.rooms.length === 0 ? (
                  <div style={{ color: 'var(--text-muted)', fontSize: 14 }}>まだ参加しているルームはありません。</div>
                ) : (
                  props.rooms.map((r) => (
                    <div key={r.id} className="skill-card" style={{ justifyContent: 'space-between' }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 16 }}>{r.title}</div>
                        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                          {r.sceneTitle} ／ {r.role === 'host' ? 'ホスト（DL）' : r.role === 'spectator' ? '観戦' : 'PL'}
                          {r.quickstart ? ' ／ クイックスタート' : ''}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>ルームID: {r.id}</div>
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button className="btn btn-white" type="button" onClick={() => void handleOpenRoom(r.id)}>
                          開く
                        </button>
                        {r.role !== 'host' && (
                          <button className="btn" type="button" onClick={() => void handleLeaveRoom(r.id, r.title)}>
                            抜ける
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <form className="card" onSubmit={handleJoinRoom}>
                <div style={{ fontWeight: 700, fontSize: 16 }}>ルームに参加する</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                  <label className="label">
                    ルームID
                    <input className="input" value={joinRoomId} onChange={(e) => setJoinRoomId(e.target.value)} required />
                  </label>
                  <label className="label">
                    合言葉（設定されている場合）
                    <input className="input" type="password" value={joinPass} onChange={(e) => setJoinPass(e.target.value)} />
                  </label>
                  <label className="label">
                    参加形式
                    <select className="select" value={joinRole} onChange={(e) => setJoinRole(e.target.value as 'pl' | 'spectator')}>
                      <option value="pl">プレイヤー（PL）</option>
                      <option value="spectator">観戦者</option>
                    </select>
                  </label>
                  {joinRole === 'pl' && (
                    <label className="label">
                      使用する共鳴者
                      <select className="select" value={joinCharId} onChange={(e) => setJoinCharId(e.target.value)}>
                        <option value="">（あとで選ぶ）</option>
                        {props.characters.filter((c) => c.status !== 'lost').map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                {joinRole === 'pl' && (
                  <label className="label">
                    扱ってほしくない感情・題材（任意）
                    <input className="input" value={ngTopics} onChange={(e) => setNgTopics(e.target.value)} placeholder="ホストにだけ伝わります" />
                  </label>
                )}
                <button className="btn btn-white" type="submit" style={{ alignSelf: 'flex-start' }}>参加する</button>
              </form>
            </div>

            <form className="wizard-aside" onSubmit={handleCreateRoom}>
              <div style={{ fontWeight: 700, fontSize: 16 }}>新しいルームを作る（ホスト）</div>
              <label className="label">
                ルーム名
                <input className="input" value={roomTitle} onChange={(e) => setRoomTitle(e.target.value)} placeholder="例: 共鳴する部屋" required />
              </label>
              <label className="label">
                最初の場面名
                <input className="input" value={sceneTitle} onChange={(e) => setSceneTitle(e.target.value)} placeholder="空欄なら、シナリオの最初の場面" />
              </label>
              <label className="label">
                合言葉（任意）
                <input className="input" type="password" value={createPass} onChange={(e) => setCreatePass(e.target.value)} placeholder="空欄なら、ルームIDを知る人は誰でも入れます" />
              </label>
              <label className="label">
                使用するシナリオ
                <select
                  className="select"
                  value={selectedScenarioId}
                  onChange={(e) => setSelectedScenarioId(e.target.value)}
                  required
                >
                  <option value="">選択してください</option>
                  {props.scenarios.map((s) => (
                    <option key={s.id} value={s.id}>{s.title}</option>
                  ))}
                </select>
              </label>
              {props.scenarios.length === 0 && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  変換済みシナリオがありません。先に変換パイプラインで追加してください。
                </div>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: 'var(--gold)' }}>
                <input type="checkbox" checked={aiDlEnabled} onChange={(e) => setAiDlEnabled(e.target.checked)} />
                AI-DLを有効にする
              </label>
              {aiDlEnabled && (
                <label className="label">
                  使用するLLMプリセット
                  <select className="select" value={dlPresetId} onChange={(e) => setDlPresetId(e.target.value)}>
                    <option value="">（既定のプリセット）</option>
                    {props.presets.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="label">
                ホストがPLを兼ねる場合の共鳴者（任意）
                <select className="select" value={hostCharId} onChange={(e) => setHostCharId(e.target.value)}>
                  <option value="">（DL専任）</option>
                  {props.characters.filter((c) => c.status !== 'lost').map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: 'var(--text-sub)' }}>
                <input type="checkbox" checked={quickstart} onChange={(e) => setQuickstart(e.target.checked)} />
                クイックスタートルールで遊ぶ
              </label>
              <button className="btn btn-gold" type="submit">ルームを作成</button>
            </form>
          </div>
        ) : tab === 'rules' ? (
          <RuleGuide />
        ) : tab === 'scenarios' ? (
          <ScenarioManager scenarios={props.scenarios} />
        ) : tab === 'llm' ? (
          <LlmSettingsView presets={props.presets} onChanged={props.onRefresh} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <button className="btn btn-gold" type="button" onClick={props.onNewCharacter}>
                新しい共鳴者を作る
              </button>
              <button className="btn" type="button" onClick={() => importRef.current?.click()}>
                JSONから読み込む
              </button>
              <input
                ref={importRef}
                type="file"
                accept="application/json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleImportChar(file);
                  e.target.value = '';
                }}
              />
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                ココフォリア駒のアバター画像はココフォリア上で設定してください。
              </span>
            </div>

            {props.characters.length === 0 ? (
              <div className="card" style={{ color: 'var(--text-muted)' }}>
                保存された共鳴者はまだありません。「新しい共鳴者を作る」から作成できます。
              </div>
            ) : (
              props.characters.map((ch) => (
                <div key={ch.id} className="skill-card" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div style={{ display: 'flex', gap: 14, alignItems: 'center', flex: '1 1 280px' }}>
                    <div className="self-avatar">
                      {ch.avatarUrl ? <img src={ch.avatarUrl} alt={ch.name} /> : ch.name.slice(0, 1)}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div className="font-display" style={{ fontSize: 20, fontWeight: 800, color: 'var(--gold)' }}>
                        {ch.name}{ch.status === 'lost' ? '【ロスト】' : ''}
                      </div>
                      <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                        {ch.profile.occupation || '職業未入力'} ／ HP {ch.maxHp} ／ MP {ch.maxMp} ／ 〈∞共鳴〉Lv{ch.resonanceInitial}
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {ch.emotions.surface && (
                          <span className={`emotion-pill emotion-${emotionCategory(ch.emotions.surface)}`}>
                            表 {ch.emotions.surface}
                          </span>
                        )}
                        {ch.emotions.back && (
                          <span className={`emotion-pill emotion-${emotionCategory(ch.emotions.back)}`}>
                            裏 {ch.emotions.back}
                          </span>
                        )}
                        {ch.emotions.roots && (
                          <span className={`emotion-pill emotion-${emotionCategory(ch.emotions.roots)}`}>
                            ルーツ {ch.emotions.roots}
                          </span>
                        )}
                      </div>
                      {ch.echoes.length > 0 && (
                        <div style={{ fontSize: 13, color: 'var(--lilac)' }}>
                          ［∞残響］{ch.echoes.map((e) => `${e.scenarioName}／${e.emotion}${e.used ? '（使用済み）' : ''}`).join('、')}
                        </div>
                      )}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button className="btn" type="button" onClick={() => props.onEditCharacter(ch)}>編集</button>
                    <button className="btn" type="button" onClick={() => void handleCopyCcfolia(ch)}>
                      ココフォリア駒をコピー
                    </button>
                    <button className="btn" type="button" onClick={() => void handleExportChar(ch)}>JSON</button>
                    <button className="btn" type="button" onClick={() => void handleDuplicate(ch)}>複製</button>
                    <button className="btn btn-danger" type="button" onClick={() => void handleDelete(ch)}>削除</button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
