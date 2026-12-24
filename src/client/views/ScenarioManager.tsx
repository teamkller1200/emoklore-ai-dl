import type { ScenarioCatalogItem } from '../api.ts';

interface ScenarioManagerProps {
  scenarios: ScenarioCatalogItem[];
}

export function ScenarioManager({ scenarios }: ScenarioManagerProps) {
  return (
    <div className="wizard-grid">
      <div className="wizard-main">
        <div className="card">
          <div style={{ fontWeight: 700, fontSize: 16 }}>変換済みシナリオ</div>
          <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
            事前に変換したシナリオの一覧です。ルーム作成画面の「使用するシナリオ」から選びます。
            本文の読み込みと変換はアプリの外で行います。
          </div>
          {scenarios.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 14 }}>
              変換済みシナリオがありません。先に変換パイプラインで追加してください。
            </div>
          ) : (
            scenarios.map((sc) => (
              <div key={sc.id} className="skill-card" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
                <div style={{ fontWeight: 700 }}>{sc.title}</div>
                {sc.summary && <div style={{ fontSize: 13, color: 'var(--text-sub)' }}>{sc.summary}</div>}
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  NPC {sc.npcCount}人 ／ 怪異 {sc.mysteryCount}体 ／ 本文 {sc.bodyLength}文字
                </div>
                {sc.licenseNote && (
                  <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>権利メモ: {sc.licenseNote}</div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
