import { useEffect, useState } from 'react';
import { api, type AppSettingsView } from '../api.ts';

export function SpeechSettings() {
  const [settings, setSettings] = useState<AppSettingsView | null>(null);
  const [ttsUrl, setTtsUrl] = useState('');
  const [error, setError] = useState('');

  const apply = async (request: Promise<AppSettingsView>) => {
    setError('');
    try {
      const next = await request;
      setSettings(next);
      return next;
    } catch (err) {
      setError(err instanceof Error ? err.message : '設定を保存できませんでした');
    }
  };

  useEffect(() => void apply(api.getSettings()).then((s) => setTtsUrl(s?.ttsUrl ?? '')), []);

  const uploadAvatar = async (file: File): Promise<AppSettingsView> =>
    api.updateSettings({ dlAvatarUrl: (await api.uploadAvatar(file)).url });

  return (
    <div className="card">
      <div style={{ fontWeight: 700, fontSize: 16 }}>読み上げとDLの画像</div>
      {error && <div className="error-box">{error}</div>}
      <label className="label">
        読み上げの接続先（irodori-cpu。空にすると読み上げない）
        <input className="input" value={ttsUrl} disabled={!settings} onChange={(e) => setTtsUrl(e.target.value)} placeholder="http://127.0.0.1:8081/v1" />
      </label>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <button className="btn btn-white" type="button" disabled={!settings} onClick={() => void apply(api.updateSettings({ ttsUrl }))}>
          保存して接続を確かめる
        </button>
        {settings?.ttsUrl && (
          <span role="status" style={{ fontSize: 13, color: settings.ttsOk ? 'var(--green)' : 'var(--danger-text)' }}>
            {settings.ttsOk ? 'つながりました' : 'つながりません'}
          </span>
        )}
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <div className="speaker-circle font-display">
          {settings?.dlAvatarUrl ? <img src={settings.dlAvatarUrl} alt="DL" /> : 'DL'}
        </div>
        <label className="label">
          DLの画像（PNG / JPEG / WebP、5 MBまで）
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void apply(uploadAvatar(file));
            }}
          />
        </label>
        {settings?.dlAvatarUrl && (
          <button className="btn" type="button" onClick={() => void apply(api.updateSettings({ dlAvatarUrl: '' }))}>画像を外す</button>
        )}
      </div>
    </div>
  );
}
