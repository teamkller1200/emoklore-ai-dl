import { useEffect, useState } from 'react';
import { api, type VoiceView } from '../api.ts';

interface Candidate {
  preview: string;
  voice: { caption: string; text: string; audio: string };
}

const readBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ''));
    reader.onerror = () => reject(new Error('音声ファイルを読めませんでした'));
    reader.readAsDataURL(file);
  });

export function VoiceSettings({ roomId }: { roomId: string }) {
  const [voices, setVoices] = useState<VoiceView[]>([]);
  const [speaker, setSpeaker] = useState('narration');
  const [caption, setCaption] = useState('');
  const [recording, setRecording] = useState<File | null>(null);
  const [recordingText, setRecordingText] = useState('');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const select = (list: VoiceView[], name: string) => {
    setSpeaker(name);
    setCaption(list.find((v) => v.speaker === name)?.caption ?? '');
    setCandidates([]);
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try {
      await work();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '声の設定に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void run(async () => {
      const res = await api.listVoices(roomId);
      setVoices(res.voices);
      select(res.voices, 'narration');
    });
  }, [roomId]);

  const makeCandidates = () =>
    run(async () => {
      setCandidates([]);
      for (let i = 0; i < 3; i++) {
        const { audio, text = '' } = await api.previewVoice(roomId, { caption });
        setCandidates((prev) => [...prev, { preview: `data:audio/wav;base64,${audio}`, voice: { caption, text, audio } }]);
      }
    });

  const tryRecording = () =>
    run(async () => {
      if (!recording) return;
      const voice = { caption, text: recordingText.trim(), audio: await readBase64(recording) };
      const { audio } = await api.previewVoice(roomId, voice);
      setCandidates([{ preview: `data:audio/mpeg;base64,${audio}`, voice }]);
    });

  const save = (candidate: Candidate) =>
    run(async () => {
      const res = await api.saveVoice(roomId, { speaker, ...candidate.voice });
      setVoices(res.voices);
      setCandidates([]);
      setMessage('この声を登録しました');
    });

  const current = voices.find((v) => v.speaker === speaker);

  return (
    <div className="card">
      <div style={{ fontWeight: 700 }}>読み上げの声</div>
      <label className="label">
        話者
        <select className="select" value={speaker} disabled={busy} onChange={(e) => select(voices, e.target.value)}>
          {voices.map((v) => (
            <option key={v.speaker} value={v.speaker}>
              {v.speaker === 'narration' ? 'ディーラー（地の文。全ルーム共通）' : v.speaker}
              {v.audio ? '' : ' — 未登録'}
            </option>
          ))}
        </select>
      </label>
      {current?.audio ? (
        <audio controls aria-label="登録済みの声" src={`data:audio/wav;base64,${current.audio}`} />
      ) : (
        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>未登録のまま話すと、下の説明から自動で作られます。</div>
      )}
      <label className="label">
        声の説明（性別・年代・高さ・声質）
        <textarea className="textarea" value={caption} disabled={busy} onChange={(e) => setCaption(e.target.value)} />
      </label>
      <button className="btn btn-white" type="button" disabled={busy || !caption.trim()} onClick={() => void makeCandidates()}>
        {busy ? '処理中…' : '候補を3本作る'}
      </button>
      <details>
        <summary style={{ cursor: 'pointer', fontSize: 13 }}>録音した声を使う</summary>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            使えるのは、自分の声、本人が同意した声、ライセンス上問題のない音声だけです。3〜10秒のWAVで、落ち着いて話したものを選んでください。
          </div>
          <input type="file" aria-label="録音のWAVファイル" accept=".wav,audio/wav" disabled={busy} onChange={(e) => setRecording(e.target.files?.[0] ?? null)} />
          <label className="label">
            録音の中で話している言葉
            <input className="input" value={recordingText} disabled={busy} onChange={(e) => setRecordingText(e.target.value)} />
          </label>
          <button className="btn" type="button" disabled={busy || !recording || !recordingText.trim()} onClick={() => void tryRecording()}>
            この録音で試聴する
          </button>
        </div>
      </details>
      {candidates.map((c, i) => (
        <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <audio controls aria-label={`候補${i + 1}`} src={c.preview} />
          <button className="btn btn-gold" type="button" disabled={busy} onClick={() => void save(c)}>この声にする</button>
        </div>
      ))}
      <div role="status" style={{ fontSize: 13 }}>{message}</div>
    </div>
  );
}
