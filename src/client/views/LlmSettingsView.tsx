import { useState } from 'react';
import { api, type ConnectionTestResult, type LlmPresetView } from '../api.ts';
import { SpeechSettings } from './SpeechSettings.tsx';

interface LlmSettingsViewProps {
  presets: LlmPresetView[];
  onChanged: () => Promise<void>;
}

export function LlmSettingsView({ presets, onChanged }: LlmSettingsViewProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:47831/v1');
  const [model, setModel] = useState('strata');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [temperature, setTemperature] = useState('0.7');
  const [topP, setTopP] = useState('0.5');
  const [topK, setTopK] = useState('20');
  const [presencePenalty, setPresencePenalty] = useState('0');
  const [extraBody, setExtraBody] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState('none');
  const [contextLength, setContextLength] = useState('262144');
  const [supportsTools, setSupportsTools] = useState(true);
  const [isDefault, setIsDefault] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setBaseUrl('http://127.0.0.1:47831/v1');
    setModel('strata');
    setApiKey('');
    setClearKey(false);
    setTemperature('0.7');
    setTopP('0.5');
    setTopK('20');
    setPresencePenalty('0');
    setExtraBody('');
    setReasoningEffort('none');
    setContextLength('262144');
    setSupportsTools(true);
    setIsDefault(false);
    setTestResult(null);
  };

  const loadPreset = (p: LlmPresetView) => {
    setEditingId(p.id);
    setName(p.name);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    setApiKey('');
    setClearKey(false);
    setTemperature(p.sampling.temperature !== undefined ? String(p.sampling.temperature) : '');
    setTopP(p.sampling.top_p !== undefined ? String(p.sampling.top_p) : '');
    setTopK(p.sampling.top_k !== undefined ? String(p.sampling.top_k) : '');
    setPresencePenalty(p.sampling.presence_penalty !== undefined ? String(p.sampling.presence_penalty) : '');
    const { reasoning_effort: effort, ...restBody } = p.extraBody;
    setReasoningEffort(typeof effort === 'string' ? effort : '');
    setExtraBody(Object.keys(restBody).length > 0 ? JSON.stringify(restBody) : '');
    setContextLength(String(p.contextLength));
    setSupportsTools(p.supportsTools);
    setIsDefault(p.isDefault);
    setTestResult(null);
    setError('');
    setNotice('');
  };

  const buildPayload = () => {
    const sampling: Record<string, number> = {};
    if (temperature.trim() !== '') sampling.temperature = Number(temperature);
    if (topP.trim() !== '') sampling.top_p = Number(topP);
    if (topK.trim() !== '') sampling.top_k = Number(topK);
    if (presencePenalty.trim() !== '') sampling.presence_penalty = Number(presencePenalty);
    const body: Record<string, unknown> = extraBody.trim() ? JSON.parse(extraBody) : {};
    if (reasoningEffort) body.reasoning_effort = reasoningEffort;
    else delete body.reasoning_effort;
    const payload: Record<string, unknown> = {
      name: name.trim(),
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      sampling,
      extraBody: body,
      contextLength: Number(contextLength) || 262144,
      supportsTools,
      isDefault,
    };
    if (clearKey) payload.apiKey = '';
    else if (apiKey.trim()) payload.apiKey = apiKey.trim();
    return payload;
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      const payload = buildPayload();
      if (editingId) {
        await api.updateLlmPreset(editingId, payload);
        setNotice(`プリセット「${name.trim()}」を更新しました`);
      } else {
        await api.createLlmPreset(payload);
        setNotice(`プリセット「${name.trim()}」を追加しました`);
        resetForm();
      }
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存に失敗しました');
    }
  };

  const handleTest = async (presetId?: string) => {
    setError('');
    setNotice('');
    setTestResult(null);
    setTesting(true);
    try {
      const body = presetId
        ? { presetId }
        : {
            ...buildPayload(),
            ...(editingId ? { presetId: editingId } : {}),
          };
      const res = await api.testLlmConnection(body);
      setTestResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '接続テストに失敗しました');
    } finally {
      setTesting(false);
    }
  };

  const handleDelete = async (p: LlmPresetView) => {
    if (!window.confirm(`プリセット「${p.name}」を削除しますか？`)) return;
    setError('');
    try {
      await api.deleteLlmPreset(p.id);
      if (editingId === p.id) resetForm();
      await onChanged();
      setNotice(`「${p.name}」を削除しました`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '削除に失敗しました');
    }
  };

  return (
    <div className="wizard-grid">
      <div className="wizard-main">
        {error && <div className="error-box">{error}</div>}
        {notice && <div className="stat-log-card" style={{ borderColor: 'var(--gold)', color: 'var(--gold)' }}>{notice}</div>}

        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div style={{ fontWeight: 700, fontSize: 16 }}>保存済みプリセット</div>
            <button className="btn" type="button" onClick={resetForm}>新規作成</button>
          </div>
          {presets.map((p) => (
            <div key={p.id} className="skill-card" style={{ justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div style={{ fontWeight: 700, fontSize: 15 }}>
                  {p.name}{' '}
                  {p.isDefault && <span className="emotion-pill emotion-欲望">既定</span>}
                  {!p.supportsTools && <span className="emotion-pill emotion-傷">ツールなし</span>}
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {p.baseUrl} ／ model: {p.model} ／ ctx: {p.contextLength}
                  {p.hasApiKey ? ` ／ APIキー: ****${p.apiKeyLast4}` : ' ／ APIキーなし'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn" type="button" disabled={testing} onClick={() => void handleTest(p.id)}>
                  接続テスト
                </button>
                <button className="btn" type="button" onClick={() => loadPreset(p)}>編集</button>
                <button className="btn btn-danger" type="button" onClick={() => void handleDelete(p)}>削除</button>
              </div>
            </div>
          ))}
        </div>

        {testResult && (
          <div className="card" style={{ borderColor: testResult.ok ? 'var(--green)' : 'var(--danger-border)' }}>
            <div style={{ fontWeight: 700, color: testResult.ok ? 'var(--green)' : 'var(--danger-text)' }}>
              接続テスト結果: {testResult.ok ? 'すべて成功' : '一部失敗'}
            </div>
            {([
              ['会話応答', testResult.chat],
              ['ツール呼び出し', testResult.tools],
              ['gate形式応答', testResult.gate],
            ] as const).map(([label, item]) => (
              <div key={label} style={{ fontSize: 13, color: item.ok ? 'var(--text-sub)' : 'var(--danger-text)' }}>
                <b>{label}</b>: {item.skipped ? 'スキップ' : item.ok ? `OK (${item.latencyMs} ms)` : 'NG'} ／ {item.detail}
              </div>
            ))}
          </div>
        )}
        <SpeechSettings />
      </div>

      <form className="wizard-aside" onSubmit={handleSave}>
        <div style={{ fontWeight: 700, fontSize: 16 }}>
          {editingId ? 'プリセットを編集' : 'プリセットを追加'}
        </div>
        <label className="label">
          プリセット名
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} required placeholder="例: Strata (Qwen4-35B-A3B)" />
        </label>
        <label className="label">
          base_url
          <input className="input" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} required />
        </label>
        <label className="label">
          model
          <input className="input" value={model} onChange={(e) => setModel(e.target.value)} required />
        </label>
        <label className="label">
          api_key（空欄なら維持／暗号化保存）
          <input className="input" type="password" value={apiKey} onChange={(e) => { setApiKey(e.target.value); setClearKey(false); }} placeholder="必要な場合のみ入力" />
        </label>
        {editingId && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-muted)' }}>
            <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} />
            保存済みのAPIキーを削除する
          </label>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <label className="label">
            temperature
            <input className="input" value={temperature} onChange={(e) => setTemperature(e.target.value)} placeholder="空で未送信" />
          </label>
          <label className="label">
            top_p
            <input className="input" value={topP} onChange={(e) => setTopP(e.target.value)} placeholder="空で未送信" />
          </label>
          <label className="label">
            top_k
            <input className="input" value={topK} onChange={(e) => setTopK(e.target.value)} placeholder="空で未送信" />
          </label>
          <label className="label">
            presence_penalty
            <input className="input" value={presencePenalty} onChange={(e) => setPresencePenalty(e.target.value)} placeholder="空で未送信" />
          </label>
        </div>
        <label className="label">
          reasoning_effort（思考の量）
          <select className="select" value={reasoningEffort} onChange={(e) => setReasoningEffort(e.target.value)}>
            <option value="">送らない</option>
            {['none', 'low', 'high', 'xhigh'].map((v) => (
              <option key={v} value={v}>{v}</option>
            ))}
          </select>
        </label>
        <label className="label">
          extra_body（JSON。reasoning_effort は上のドロップダウンで指定）
          <input className="input" value={extraBody} onChange={(e) => setExtraBody(e.target.value)} placeholder='{"chat_template_kwargs":{"enable_thinking":false}}' />
        </label>
        <label className="label">
          context_length
          <input className="input" type="number" min={2048} value={contextLength} onChange={(e) => setContextLength(e.target.value)} />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: 'var(--text-sub)' }}>
          <input type="checkbox" checked={supportsTools} onChange={(e) => setSupportsTools(e.target.checked)} />
          ツール呼び出し（supports_tools）を使う
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: 'var(--text-sub)' }}>
          <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
          既定のプリセットにする
        </label>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-gold" type="submit" style={{ flex: 1 }}>保存</button>
          <button className="btn" type="button" disabled={testing || !baseUrl.trim() || !model.trim()} onClick={() => void handleTest()}>
            {testing ? 'テスト中…' : 'この設定でテスト'}
          </button>
        </div>
      </form>
    </div>
  );
}
