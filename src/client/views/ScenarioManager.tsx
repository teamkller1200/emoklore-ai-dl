import { useRef, useState } from 'react';
import { EMOTIONS } from '../../rules/client.ts';
import { api, type ScenarioMystery, type ScenarioNpc, type ScenarioSummaryItem } from '../api.ts';

interface ScenarioManagerProps {
  scenarios: ScenarioSummaryItem[];
  onChanged: () => Promise<void>;
}

const EMPTY_RESONANCE_TABLE = ['', '', '', '', '', ''];

export function ScenarioManager({ scenarios, onChanged }: ScenarioManagerProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [publicHandout, setPublicHandout] = useState('');
  const [npcsText, setNpcsText] = useState('');
  const [licenseNote, setLicenseNote] = useState('');
  const [mysteries, setMysteries] = useState<ScenarioMystery[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setSummary('');
    setBody('');
    setPublicHandout('');
    setNpcsText('');
    setLicenseNote('');
    setMysteries([]);
  };

  const loadScenario = (sc: ScenarioSummaryItem) => {
    setEditingId(sc.id);
    setTitle(sc.title);
    setSummary(sc.summary);
    setBody(sc.body);
    setPublicHandout(sc.publicHandout);
    setNpcsText(sc.npcs.map((n) => (n.note ? `${n.name} | ${n.note}` : n.name)).join('\n'));
    setLicenseNote(sc.licenseNote);
    setMysteries(sc.mysteries);
    setError('');
    setNotice('');
  };

  const parseNpcs = (): ScenarioNpc[] =>
    npcsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, idx) => {
        const [rawName, ...rest] = line.split('|');
        const name = (rawName ?? '').trim();
        const note = rest.join('|').trim();
        return { id: `npc_${idx + 1}`, name, initial: name.slice(0, 1), ...(note ? { note } : {}) };
      })
      .filter((n) => n.name.length > 0);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const payload = {
        title: title.trim(),
        summary: summary.trim(),
        body,
        publicHandout,
        npcs: parseNpcs(),
        mysteries,
        licenseNote: licenseNote.trim(),
      };
      if (editingId) {
        await api.updateScenario(editingId, payload);
        setNotice(`シナリオ「${title.trim()}」を更新しました`);
      } else {
        await api.createScenario(payload);
        setNotice(`シナリオ「${title.trim()}」を登録しました`);
        resetForm();
      }
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存に失敗しました');
    }
  };

  const handleDelete = async (sc: ScenarioSummaryItem) => {
    if (!window.confirm(`シナリオ「${sc.title}」を削除しますか？`)) return;
    setError('');
    try {
      await api.deleteScenario(sc.id);
      if (editingId === sc.id) resetForm();
      await onChanged();
      setNotice(`「${sc.title}」を削除しました`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '削除に失敗しました');
    }
  };

  const addMystery = () => {
    setMysteries((prev) => [
      ...prev,
      {
        id: `m_${Date.now()}`,
        name: '',
        emotion: EMOTIONS[0]?.name ?? '孤独',
        resonanceTable: [...EMPTY_RESONANCE_TABLE],
        possessionNote: '',
      },
    ]);
  };

  const updateMystery = (index: number, patch: Partial<ScenarioMystery>) => {
    setMysteries((prev) => prev.map((m, i) => (i === index ? { ...m, ...patch } : m)));
  };

  return (
    <div className="wizard-grid">
      <div className="wizard-main">
        {error && <div className="error-box">{error}</div>}
        {notice && <div className="stat-log-card" style={{ borderColor: 'var(--gold)', color: 'var(--gold)' }}>{notice}</div>}

        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>登録済みシナリオ</div>
            {editingId && (
              <button className="btn" type="button" onClick={resetForm}>新規登録</button>
            )}
          </div>
          {scenarios.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 14 }}>
              まだシナリオはありません。右のフォームから本文を貼り付けるか、テキストファイルを読み込んで登録できます。
            </div>
          ) : (
            scenarios.map((sc) => (
              <div key={sc.id} className="skill-card" style={{ justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 700 }}>{sc.title}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    NPC {sc.npcs.length}人 ／ 怪異 {sc.mysteries.length}体 ／ 本文 {sc.body.length}文字
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn" type="button" onClick={() => loadScenario(sc)}>編集</button>
                  <button className="btn btn-danger" type="button" onClick={() => void handleDelete(sc)}>削除</button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <form className="wizard-aside" style={{ flex: '1 1 420px', maxWidth: 560 }} onSubmit={handleSave}>
        <div style={{ fontWeight: 700, fontSize: 16 }}>
          {editingId ? 'シナリオを編集' : 'シナリオを登録'}
        </div>
        <label className="label">
          タイトル
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required />
        </label>
        <label className="label">
          概要（舞台・推奨人数・想定時間）
          <textarea className="textarea" value={summary} onChange={(e) => setSummary(e.target.value)} />
        </label>
        <label className="label">
          公開ハンドアウト
          <textarea className="textarea" value={publicHandout} onChange={(e) => setPublicHandout(e.target.value)} />
        </label>
        <label className="label">
          シナリオ本文（DLのみ参照。PLには送信されません）
          <div style={{ display: 'flex', gap: 8, marginBottom: 4 }}>
            <button className="btn" type="button" onClick={() => fileRef.current?.click()}>
              .txt / .md を読み込む
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.md,text/plain,text/markdown"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void file.text().then((txt) => setBody(txt));
                e.target.value = '';
              }}
            />
          </div>
          <textarea className="textarea" style={{ minHeight: 160 }} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <label className="label">
          NPC一覧（1行に「名前 | 設定メモ」）
          <textarea className="textarea" value={npcsText} onChange={(e) => setNpcsText(e.target.value)} placeholder="管理人 | 無口で古い鍵を預かる" />
        </label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>登場する《怪異》と共鳴表</span>
            <button className="btn" type="button" onClick={addMystery}>怪異を追加</button>
          </div>
          {mysteries.map((m, idx) => (
            <div key={m.id} className="card" style={{ padding: 12 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={m.name}
                  placeholder="怪異名"
                  onChange={(e) => updateMystery(idx, { name: e.target.value })}
                />
                <select
                  className="select"
                  value={m.emotion}
                  onChange={(e) => updateMystery(idx, { emotion: e.target.value })}
                >
                  {EMOTIONS.map((em) => (
                    <option key={em.name} value={em.name}>{em.name}（{em.category}）</option>
                  ))}
                </select>
                <button className="btn btn-danger" type="button" onClick={() => setMysteries((prev) => prev.filter((_, i) => i !== idx))}>
                  削除
                </button>
              </div>
              <input
                className="input"
                value={m.possessionNote ?? ''}
                placeholder="憑依時の扱い（任意）"
                onChange={(e) => updateMystery(idx, { possessionNote: e.target.value })}
              />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 4 }}>
                {[0, 1, 2, 3, 4, 5].map((row) => (
                  <input
                    key={row}
                    className="input"
                    style={{ minHeight: 34, fontSize: 13 }}
                    value={m.resonanceTable[row] ?? ''}
                    placeholder={`共鳴表 ${row + 1}`}
                    onChange={(e) => {
                      const next = [...EMPTY_RESONANCE_TABLE];
                      for (let k = 0; k < 6; k++) next[k] = m.resonanceTable[k] ?? '';
                      next[row] = e.target.value;
                      updateMystery(idx, { resonanceTable: next });
                    }}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
        <label className="label">
          権利表記・メモ（ダイスタス・コモンズ条件など）
          <input className="input" value={licenseNote} onChange={(e) => setLicenseNote(e.target.value)} />
        </label>
        <button className="btn btn-gold" type="submit">保存</button>
      </form>
    </div>
  );
}
