import { useCallback, useEffect, useState } from 'react';
import {
  api,
  clearStoredToken,
  getStoredToken,
  type LlmPresetView,
  type PlayerInfo,
  type RoomSummary,
  type SavedCharacter,
  type ScenarioSummaryItem,
} from './api.ts';
import { CharacterWizard } from './views/CharacterWizard.tsx';
import { LobbyView } from './views/LobbyView.tsx';
import { SessionView } from './views/SessionView.tsx';

type ViewState =
  | { kind: 'lobby' }
  | { kind: 'wizard'; editing: SavedCharacter | null; join?: { roomId: string; passphrase: string; ngTopics: string }; quickStart?: boolean }
  | { kind: 'session'; roomId: string };

export function App() {
  const [player, setPlayer] = useState<PlayerInfo | null>(null);
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [characters, setCharacters] = useState<SavedCharacter[]>([]);
  const [presets, setPresets] = useState<LlmPresetView[]>([]);
  const [scenarios, setScenarios] = useState<ScenarioSummaryItem[]>([]);
  const [view, setView] = useState<ViewState>({ kind: 'lobby' });
  const [booting, setBooting] = useState(true);

  const initialRoomId = new URLSearchParams(location.search).get('room') ?? '';

  const refresh = useCallback(async () => {
    const [r, c, p, s] = await Promise.all([
      api.listRooms(),
      api.listCharacters(),
      api.listLlmPresets(),
      api.listScenarios(),
    ]);
    setRooms(r.rooms);
    setCharacters(c.characters);
    setPresets(p.presets);
    setScenarios(s.scenarios);
  }, []);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setBooting(false);
      return;
    }
    api
      .me()
      .then(async (res) => {
        setPlayer(res.player);
        await refresh();
      })
      .catch(() => {
        clearStoredToken();
      })
      .finally(() => setBooting(false));
  }, [refresh]);

  // タブに戻ったとき、ほかの人が閉じたルームを一覧から外す
  useEffect(() => {
    if (!player || view.kind !== 'lobby') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [player, view.kind, refresh]);

  if (booting) {
    return (
      <div className="page-shell">
        <div className="page-container" style={{ color: 'var(--text-muted)' }}>読み込み中…</div>
      </div>
    );
  }

  if (view.kind === 'wizard') {
    return (
      <CharacterWizard
        initial={view.editing}
        quickStart={view.quickStart ?? false}
        onSaved={async (saved) => {
          // 参加前に作った共鳴者を指定して、ここで初めてルームに参加する
          if (view.join) {
            await api.joinRoom(view.join.roomId, {
              passphrase: view.join.passphrase,
              role: 'pl',
              characterId: saved.id,
              ngTopics: view.join.ngTopics,
            });
          }
          await refresh();
          setView(view.join ? { kind: 'session', roomId: view.join.roomId } : { kind: 'lobby' });
        }}
        onCancel={() => setView({ kind: 'lobby' })}
      />
    );
  }

  if (view.kind === 'session') {
    return (
      <SessionView
        roomId={view.roomId}
        onExit={() => {
          void refresh();
          setView({ kind: 'lobby' });
        }}
      />
    );
  }

  return (
    <LobbyView
      player={player}
      rooms={rooms}
      characters={characters}
      presets={presets}
      scenarios={scenarios}
      initialRoomId={initialRoomId}
      onAuthenticated={(p) => {
        setPlayer(p);
        void refresh();
      }}
      onRefresh={refresh}
      onOpenRoom={(roomId) => setView({ kind: 'session', roomId })}
      onNewCharacter={() => setView({ kind: 'wizard', editing: null })}
      onEditCharacter={(character) => setView({ kind: 'wizard', editing: character })}
      onCreateCharacterForRoom={(join, quickStart) =>
        setView({ kind: 'wizard', editing: null, join, quickStart })}
    />
  );
}
