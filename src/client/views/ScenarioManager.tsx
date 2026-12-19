import { useRef, useState } from 'react';
import { api, type ScenarioSummaryItem } from '../api.ts';

interface ScenarioManagerProps {
  scenarios: ScenarioSummaryItem[];
  onChanged: () => Promise<void>;
}

// .json は項目をそのまま登録する。.txt / .md はLLMで項目を作り、失敗したら本文だけ登録する
async function readScenarioFile(file: File): Promise<{ payload: Record<string, unknown>; warning?: string }> {
  const text = await file.text();
  if (file.name.toLowerCase().endsWith('.json')) {
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('JSONの最上位はオブジェクトにしてください');
    return { payload: data as Record<string, unknown> };
  }
  const fallbackTitle = file.name.replace(/\.[^.]+$/, '');
  try {
    const { draft } = await api.draftScenario(text, fallbackTitle);
    return { payload: { ...draft, body: text } };
  } catch (err) {
    const reason = err instanceof Error ? err.message : '不明なエラー';
    return { payload: { title: fallbackTitle, body: text }, warning: `LLMでの項目作成に失敗したため、本文だけ登録しました（${reason}）` };
  }
}

export function ScenarioManager({ scenarios, onChanged }: ScenarioManagerProps) {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  // 読み込んだ項目は、確認・編集してから登録する。本文は長いので、JSONとは別に持つ
  const [pending, setPending] = useState<{ body: string; json: string } | null>(null);

  const handleFile = async (file: File) => {
    setError('');
    setNotice(file.name.toLowerCase().endsWith('.json') ? '' : 'LLMがシナリオから項目を作っています…');
    try {
      const { payload, warning } = await readScenarioFile(file);
      const { body, ...rest } = payload;
      setPending({ body: typeof body === 'string' ? body : '', json: JSON.stringify(rest, null, 2) });
      setNotice(`内容を確認し、必要なら編集して「登録」を押してください${warning ? `。${warning}` : ''}`);
    } catch (err) {
      setNotice('');
      setError(err instanceof Error ? err.message : '読み込みに失敗しました');
    }
  };

  const handleRegister = async () => {
    if (!pending) return;
    setError('');
    try {
      const rest: unknown = JSON.parse(pending.json);
      if (!rest || typeof rest !== 'object' || Array.isArray(rest)) throw new Error('JSONの最上位はオブジェクトにしてください');
      const res = await api.createScenario({ ...rest, body: pending.body });
      await onChanged();
      setPending(null);
      setNotice(`シナリオ「${res.scenario.title}」を登録しました`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登録に失敗しました');
    }
  };

  const handleDelete = async (sc: ScenarioSummaryItem) => {
    if (!window.confirm(`シナリオ「${sc.title}」を削除しますか？`)) return;
    setError('');
    try {
      await api.deleteScenario(sc.id);
      await onChanged();
      setNotice(`「${sc.title}」を削除しました`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '削除に失敗しました');
    }
  };

  return (
    <div className="wizard-grid">
      <div className="wizard-main">
        {error && <div className="error-box">{error}</div>}
        {notice && <div className="stat-log-card" style={{ borderColor: 'var(--gold)', color: 'var(--gold)' }}>{notice}</div>}

        {pending && (
          <div className="card">
            <div style={{ fontWeight: 700, fontSize: 16 }}>登録前の確認（本文 {pending.body.length}文字）</div>
            <textarea
              className="textarea"
              style={{ minHeight: 320, fontFamily: 'monospace', fontSize: 13 }}
              value={pending.json}
              onChange={(e) => setPending({ ...pending, json: e.target.value })}
              spellCheck={false}
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-gold" type="button" onClick={() => void handleRegister()}>登録</button>
              <button className="btn" type="button" onClick={() => { setPending(null); setNotice(''); }}>キャンセル</button>
            </div>
          </div>
        )}

        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>登録済みシナリオ</div>
            <button className="btn btn-gold" type="button" onClick={() => fileRef.current?.click()}>
              ファイルから登録
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,.txt,.md,application/json,text/plain,text/markdown"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleFile(file);
              }}
            />
          </div>
          <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
            .txt / .md を読み込むと、LLMが本文からタイトル・概要・公開ハンドアウト・NPC・怪異のJSONを作ります（数十秒かかります）。
            JSONを編集して「登録」を押すと保存します。LLMが失敗したときは、ファイル名をタイトルにしたJSONを出します。
            title、summary、body、publicHandout、npcs、mysteries、licenseNote を持つ .json も読み込めます。
          </div>
          {scenarios.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 14 }}>まだシナリオはありません。</div>
          ) : (
            scenarios.map((sc) => (
              <div key={sc.id} className="skill-card" style={{ justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 700 }}>{sc.title}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    NPC {sc.npcs.length}人 ／ 怪異 {sc.mysteries.length}体 ／ 本文 {sc.body.length}文字
                  </div>
                </div>
                <button className="btn btn-danger" type="button" onClick={() => void handleDelete(sc)}>削除</button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
