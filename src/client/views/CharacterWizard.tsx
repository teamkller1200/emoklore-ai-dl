import { useMemo, useState } from 'react';
import {
  ALLOCATABLE_ABILITIES,
  DEFAULT_SKILLS,
  EMOTIONS,
  SKILL_POINTS_BUDGET,
  calcMaxHp,
  calcMaxMp,
  calcSkillCost,
  calcSkillThreshold,
  validateCharacterCreation,
} from '../../rules/client.ts';
import type {
  Abilities,
  AbilityKey,
  CharacterSkill,
  EmotionCategory,
  ResonanceEmotions,
  SkillDef,
  SkillGroup,
} from '../../rules/client.ts';
import { api, type CharacterProfile, type SavedCharacter } from '../api.ts';
import { RuleGuide } from './RuleGuide.tsx';

interface CharacterWizardProps {
  initial?: SavedCharacter | null;
  // クイックスタートのルームでは、技能と共鳴感情の段階を省く（spec.md 3.11節）
  quickStart?: boolean;
  onSaved: (saved: SavedCharacter) => Promise<void>;
  onCancel: () => void;
}

const STEP_TITLES = [
  '設定',
  '能力値',
  '運勢',
  '技能',
  '共鳴感情',
  'アバター',
  '確認',
] as const;

const SKILL_GROUPS: SkillGroup[] = ['知覚', '調査', '交渉', '情報', '運動', '生存', '特殊'];
const EMOTION_CATEGORIES: EmotionCategory[] = ['欲望', '情念', '理想', '関係', '傷'];

const DEFAULT_ABILITIES: Abilities = {
  身体: 4,
  器用: 3,
  精神: 3,
  五感: 3,
  知力: 4,
  魅力: 3,
  社会: 5,
  運勢: 0,
};

function randomAbilities(): Record<(typeof ALLOCATABLE_ABILITIES)[number], number> {
  const vals = [1, 1, 1, 1, 1, 1, 1];
  let rem = 25 - 7;
  while (rem > 0) {
    const i = Math.floor(Math.random() * 7);
    if ((vals[i] ?? 0) < 6) {
      vals[i] = (vals[i] ?? 0) + 1;
      rem--;
    }
  }
  return {
    身体: vals[0]!,
    器用: vals[1]!,
    精神: vals[2]!,
    五感: vals[3]!,
    知力: vals[4]!,
    魅力: vals[5]!,
    社会: vals[6]!,
  };
}

function buildSkillRuleText(skill: SkillDef, baseName?: string): string {
  const parts: string[] = [];
  if (skill.formula === 'strength') {
    parts.push('判定値: 共鳴判定の強度');
  } else if (skill.formula === 'ceil(ability/2)') {
    parts.push(`判定値: ${skill.abilities.join(' or ')} ÷ 2（切り上げ）`);
  } else if (skill.formula === 'ability') {
    parts.push(`判定値: ${skill.abilities.join(' or ')}`);
  } else {
    parts.push(`判定値: ${skill.abilities.join(' or ')} + Lv`);
  }
  if (baseName) parts.push(`代わり: 〈${baseName}〉`);
  if (skill.uniquePerCharacter) parts.push('1人1つまで');
  if (skill.named) parts.push('分野名が必要');
  return parts.join(' ／ ');
}

export function CharacterWizard({ initial, quickStart = false, onSaved, onCancel }: CharacterWizardProps) {
  const [step, setStep] = useState(initial ? 3 : 0);
  const [name, setName] = useState(initial?.name ?? '');
  const [profile, setProfile] = useState<CharacterProfile>(initial?.profile ?? {});
  const [abilities, setAbilities] = useState<Abilities>(initial?.abilities ?? DEFAULT_ABILITIES);
  const [skills, setSkills] = useState<CharacterSkill[]>(initial?.skills ?? []);
  const [emotions, setEmotions] = useState<ResonanceEmotions>(
    initial?.emotions ?? { surface: '', back: '', roots: '' },
  );
  const [avatarUrl, setAvatarUrl] = useState<string | null>(initial?.avatarUrl ?? null);
  const [group, setGroup] = useState<SkillGroup>('知覚');
  const [namedDraft, setNamedDraft] = useState<Record<string, { specialty: string; level: number; chosenAbility?: AbilityKey }>>({});
  const [emotionSlot, setEmotionSlot] = useState<'surface' | 'back' | 'roots'>('surface');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const abilitySum = ALLOCATABLE_ABILITIES.reduce((acc, k) => acc + abilities[k], 0);
  const spent = useMemo(
    () =>
      skills.reduce((sum, entry) => {
        const def = DEFAULT_SKILLS.find((s) => s.id === entry.skillId);
        if (!def) return sum;
        const c = calcSkillCost(def, entry.level);
        return sum + (Number.isNaN(c) ? 0 : c);
      }, 0),
    [skills],
  );
  const left = SKILL_POINTS_BUDGET - spent;
  const validation = useMemo(
    () => validateCharacterCreation({ abilities, skills, emotions }, { quickStart }),
    [abilities, skills, emotions, quickStart],
  );

  const setSimpleSkill = (skill: SkillDef, level: number, chosenAbility?: AbilityKey) => {
    setSkills((prev) => {
      const rest = prev.filter((s) => s.skillId !== skill.id);
      if (skill.kind === 'resonance' && level <= 1) return rest;
      if (level <= 0) return rest;
      const existing = prev.find((s) => s.skillId === skill.id);
      const ability = chosenAbility ?? existing?.chosenAbility ?? skill.abilities[0];
      return [...rest, { skillId: skill.id, level, ...(ability ? { chosenAbility: ability } : {}) }];
    });
  };

  const addNamedSkill = (skill: SkillDef) => {
    const draft = namedDraft[skill.id] ?? { specialty: '', level: 1, chosenAbility: skill.abilities[0] };
    const specialty = draft.specialty.trim();
    if (!specialty) return;
    setSkills((prev) => {
      const filtered = prev.filter((s) => !(s.skillId === skill.id && s.specialty === specialty));
      return [
        ...filtered,
        {
          skillId: skill.id,
          level: draft.level,
          specialty,
          ...(draft.chosenAbility ? { chosenAbility: draft.chosenAbility } : {}),
        },
      ];
    });
    setNamedDraft((prev) => ({ ...prev, [skill.id]: { ...draft, specialty: '' } }));
  };

  const removeSkillEntry = (skillId: string, specialty?: string) => {
    setSkills((prev) => prev.filter((s) => !(s.skillId === skillId && s.specialty === specialty)));
  };

  const handleRollLuck = async () => {
    if (abilities.運勢 >= 1) return;
    setError('');
    try {
      const res = await api.rollLuck();
      setAbilities((prev) => ({ ...prev, 運勢: res.value }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '運勢ロールに失敗しました');
    }
  };

  const handleUploadAvatar = async (file: File) => {
    setError('');
    try {
      const res = await api.uploadAvatar(file);
      setAvatarUrl(res.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : '画像のアップロードに失敗しました');
    }
  };

  const handleSave = async () => {
    setError('');
    if (!name.trim()) {
      setError('キャラクター名を入力してください');
      return;
    }
    if (!validation.valid) {
      setError(validation.errors.map((e) => e.message).join(' / '));
      return;
    }
    setBusy(true);
    try {
      const payload = {
        name: name.trim(),
        profile,
        abilities,
        skills,
        emotions,
        avatarUrl,
        quickStart,
      };
      const res = initial
        ? await api.updateCharacter(initial.id, payload)
        : await api.createCharacter(payload);
      await onSaved(res.character);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  const stepHeading =
    step === 0
      ? 'キャラクター設定'
      : step === 1
        ? '能力値を割り振る'
        : step === 2
          ? '運勢を振る'
          : step === 3
            ? '技能を選ぶ'
            : step === 4
              ? '共鳴感情を選ぶ'
              : step === 5
                ? 'アバターを設定'
                : '内容を確認して保存';

  const nextAction = () => {
    if (step < 6) setStep(quickStart && step === 2 ? 5 : step + 1);
    else void handleSave();
  };

  const visibleSkills = DEFAULT_SKILLS.filter((s) => s.group === group);

  return (
    <div className="page-shell">
      <div className="page-container">
        <header className="wizard-header">
          <div style={{ flex: '1 1 320px' }}>
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              {initial ? '共鳴者を編集' : '新しい共鳴者'} ／{' '}
              <span style={{ color: 'var(--gold)' }}>{name || '名前未入力'}</span>
            </div>
            <h1 className="wizard-h1">{stepHeading}</h1>
          </div>
          {!quickStart && (
            <div className="points-box">
              <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>残り技能ポイント</span>
              <span className="points-num">{left}</span>
              <span style={{ fontSize: 14, color: 'var(--text-muted)' }}>/ {SKILL_POINTS_BUDGET}</span>
            </div>
          )}
          <button className="btn" type="button" onClick={onCancel}>ロビーへ戻る</button>
        </header>

        <nav aria-label="作成の段階" className="step-nav">
          {STEP_TITLES.map((title, idx) => {
            if (quickStart && (idx === 3 || idx === 4)) return null;
            const label =
              idx === 1
                ? `${idx + 1} ${title} ${abilitySum}/25`
                : idx === 2
                  ? `${idx + 1} ${title} ${abilities.運勢 || '?'}`
                  : `${idx + 1} ${title}`;
            const cls = idx === step ? 'step-chip active' : idx < step ? 'step-chip' : 'step-chip future';
            return (
              <button key={title} type="button" className={cls} onClick={() => setStep(idx)}>
                {label}
              </button>
            );
          })}
        </nav>

        {error && <div className="error-box">{error}</div>}

        <details className="rule-guide-details">
          <summary>ルール説明を見る</summary>
          <RuleGuide />
        </details>

        <div className="wizard-grid">
          <section className="wizard-main" aria-label={stepHeading}>
            {step === 0 && (
              <div className="card">
                <label className="label">
                  名前（必須）
                  <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例: 芹沢 湊" />
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                  <label className="label">
                    年齢
                    <input className="input" value={profile.age ?? ''} onChange={(e) => setProfile({ ...profile, age: e.target.value })} />
                  </label>
                  <label className="label">
                    性別
                    <input className="input" value={profile.gender ?? ''} onChange={(e) => setProfile({ ...profile, gender: e.target.value })} />
                  </label>
                  <label className="label">
                    職業
                    <input className="input" value={profile.occupation ?? ''} onChange={(e) => setProfile({ ...profile, occupation: e.target.value })} />
                  </label>
                </div>
                <label className="label">
                  外見
                  <textarea className="textarea" value={profile.appearance ?? ''} onChange={(e) => setProfile({ ...profile, appearance: e.target.value })} />
                </label>
                <label className="label">
                  性格
                  <textarea className="textarea" value={profile.personality ?? ''} onChange={(e) => setProfile({ ...profile, personality: e.target.value })} />
                </label>
                <label className="label">
                  経歴
                  <textarea className="textarea" value={profile.history ?? ''} onChange={(e) => setProfile({ ...profile, history: e.target.value })} />
                </label>
                <label className="label">
                  好き嫌い
                  <input className="input" value={profile.likesDislikes ?? ''} onChange={(e) => setProfile({ ...profile, likesDislikes: e.target.value })} />
                </label>
              </div>
            )}

            {step === 1 && (
              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ fontSize: 15 }}>
                    7つの合計: <b style={{ color: abilitySum === 25 ? 'var(--gold)' : 'var(--danger-text)' }}>{abilitySum} / 25</b>
                  </div>
                  <button
                    className="btn"
                    type="button"
                    onClick={() => setAbilities((prev) => ({ ...prev, ...randomAbilities() }))}
                  >
                    ランダム配分
                  </button>
                </div>
                {ALLOCATABLE_ABILITIES.map((key) => (
                  <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <span style={{ width: 52, fontWeight: 700 }}>{key}</span>
                    <input
                      type="range"
                      min={1}
                      max={6}
                      value={abilities[key]}
                      style={{ flex: 1, accentColor: 'var(--gold)' }}
                      onChange={(e) => setAbilities((prev) => ({ ...prev, [key]: Number(e.target.value) }))}
                    />
                    <span style={{ width: 28, textAlign: 'right', fontSize: 20, fontWeight: 700 }}>{abilities[key]}</span>
                  </div>
                ))}
              </div>
            )}

            {step === 2 && (
              <div className="card" style={{ alignItems: 'flex-start' }}>
                <div style={{ fontSize: 15, color: 'var(--text-sub)' }}>
                  サーバーが1D6を振って運勢を決めます（振り直しはできません）。
                </div>
                <div className="dice-face dice-crit" style={{ width: 72, height: 72, fontSize: 32 }}>
                  {abilities.運勢 >= 1 ? abilities.運勢 : '?'}
                </div>
                <button className="btn btn-gold" type="button" disabled={abilities.運勢 >= 1} onClick={() => void handleRollLuck()}>
                  {abilities.運勢 >= 1 ? `運勢は ${abilities.運勢} に決まりました` : '1D6を振る'}
                </button>
              </div>
            )}

            {step === 3 && (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {SKILL_GROUPS.map((g) => (
                    <button
                      key={g}
                      type="button"
                      className={`group-tab ${group === g ? 'active' : ''}`}
                      onClick={() => setGroup(g)}
                    >
                      {g === '特殊' ? '特殊' : `${g}系`}
                    </button>
                  ))}
                </div>
                {visibleSkills.map((skill) => {
                  const baseName = skill.baseSkill
                    ? DEFAULT_SKILLS.find((s) => s.id === skill.baseSkill)?.name
                    : undefined;
                  const ownedEntries = skills.filter((s) => s.skillId === skill.id);
                  const currentSimple = ownedEntries[0];
                  const curLevel =
                    skill.kind === 'base'
                      ? 1
                      : skill.kind === 'resonance'
                        ? (currentSimple?.level ?? 1)
                        : (currentSimple?.level ?? 0);
                  const chosen = currentSimple?.chosenAbility ?? skill.abilities[0];
                  const displayValue =
                    skill.kind === 'resonance'
                      ? '強度'
                      : curLevel === 0
                        ? '—'
                        : String(
                            calcSkillThreshold(
                              skill,
                              abilities,
                              curLevel,
                              chosen,
                            ),
                          );
                  const draft = namedDraft[skill.id] ?? { specialty: '', level: 1, chosenAbility: skill.abilities[0] };

                  return (
                    <div key={skill.id} className="skill-card">
                      <div style={{ flex: '1 1 220px' }}>
                        <div style={{ fontWeight: 700, fontSize: 16 }}>
                          〈{skill.name}〉{' '}
                          <span style={{ fontSize: 12, fontWeight: 400, color: skill.kind === 'ex' ? 'var(--text)' : 'var(--text-muted)' }}>
                            {skill.kind === 'base' ? 'ベース' : skill.kind === 'ex' ? 'EX技能' : skill.kind === 'resonance' ? '初期Lv1' : ''}
                          </span>
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>{buildSkillRuleText(skill, baseName)}</div>
                        {!skill.named && skill.abilities.length > 1 && (
                          <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                            {skill.abilities.map((ab) => (
                              <button
                                key={ab}
                                type="button"
                                className={`step-chip ${chosen === ab ? 'active' : 'future'}`}
                                style={{ minHeight: 32, padding: '2px 10px', fontSize: 12 }}
                                onClick={() => setSimpleSkill(skill, curLevel || 1, ab)}
                              >
                                {ab}
                              </button>
                            ))}
                          </div>
                        )}
                        {skill.named && ownedEntries.length > 0 && (
                          <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                            {ownedEntries.map((entry) => (
                              <span key={entry.specialty} className="step-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                {entry.specialty} Lv{entry.level}（判定値 {calcSkillThreshold(skill, abilities, entry.level, entry.chosenAbility)}）
                                <button
                                  type="button"
                                  style={{ background: 'none', border: 0, color: 'var(--danger-text)', padding: 0 }}
                                  onClick={() => removeSkillEntry(skill.id, entry.specialty)}
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {skill.named ? (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                          <input
                            className="input"
                            style={{ width: 140 }}
                            placeholder="分野名"
                            value={draft.specialty}
                            onChange={(e) => setNamedDraft((p) => ({ ...p, [skill.id]: { ...draft, specialty: e.target.value } }))}
                          />
                          {skill.abilities.length > 1 && (
                            <select
                              className="select"
                              value={draft.chosenAbility}
                              onChange={(e) => setNamedDraft((p) => ({ ...p, [skill.id]: { ...draft, chosenAbility: e.target.value as AbilityKey } }))}
                            >
                              {skill.abilities.map((ab) => (
                                <option key={ab} value={ab}>{ab}</option>
                              ))}
                            </select>
                          )}
                          <select
                            className="select"
                            value={draft.level}
                            onChange={(e) => setNamedDraft((p) => ({ ...p, [skill.id]: { ...draft, level: Number(e.target.value) } }))}
                          >
                            <option value={1}>Lv1</option>
                            <option value={2}>Lv2</option>
                            <option value={3}>Lv3</option>
                          </select>
                          <button className="btn" type="button" onClick={() => addNamedSkill(skill)}>追加</button>
                        </div>
                      ) : (
                        <>
                          <div style={{ fontSize: 13, color: 'var(--text-sub)', width: 108 }}>
                            判定値 <b style={{ fontSize: 18, color: 'var(--text)' }}>{displayValue}</b>
                          </div>
                          <div style={{ display: 'flex', gap: 4 }} role="group" aria-label={`${skill.name}のレベル`}>
                            {(skill.kind === 'base' ? [1] : skill.kind === 'resonance' ? [1, 2, 3] : [0, 1, 2, 3]).map((lv) => (
                              <button
                                key={lv}
                                type="button"
                                aria-pressed={curLevel === lv}
                                className={`lv-btn ${curLevel === lv ? 'active' : ''}`}
                                onClick={() => {
                                  if (skill.kind !== 'base') setSimpleSkill(skill, lv, chosen);
                                }}
                              >
                                {lv === 0 ? '—' : `Lv${lv}`}
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </>
            )}

            {step === 4 && (
              <div className="card">
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {([
                    ['surface', '表'],
                    ['back', '裏'],
                    ['roots', 'ルーツ'],
                  ] as const).map(([slot, label]) => (
                    <button
                      key={slot}
                      type="button"
                      className={`group-tab ${emotionSlot === slot ? 'active' : ''}`}
                      onClick={() => setEmotionSlot(slot)}
                    >
                      {label}: {emotions[slot] || '未選択'}
                    </button>
                  ))}
                </div>
                {EMOTION_CATEGORIES.map((cat) => (
                  <div key={cat} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>{cat}</div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {EMOTIONS.filter((e) => e.category === cat).map((em) => {
                        const selected = emotions[emotionSlot] === em.name;
                        const usedElsewhere =
                          (emotionSlot !== 'surface' && emotions.surface === em.name) ||
                          (emotionSlot !== 'back' && emotions.back === em.name) ||
                          (emotionSlot !== 'roots' && emotions.roots === em.name);
                        return (
                          <button
                            key={em.name}
                            type="button"
                            disabled={usedElsewhere}
                            className={`emotion-pill emotion-${cat} ${selected ? `selected-${cat}` : ''}`}
                            style={{ minHeight: 36, opacity: usedElsewhere ? 0.35 : 1 }}
                            onClick={() => setEmotions((prev) => ({ ...prev, [emotionSlot]: em.name }))}
                          >
                            {em.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {step === 5 && (
              <div className="card" style={{ alignItems: 'flex-start' }}>
                <div className="self-avatar" style={{ width: 96, height: 96, fontSize: 34 }}>
                  {avatarUrl ? <img src={avatarUrl} alt={name} /> : (name || '？').slice(0, 1)}
                </div>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleUploadAvatar(file);
                  }}
                />
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  PNG / JPEG / WebP（最大5 MB）。未設定なら名前の頭文字を表示します。
                </div>
              </div>
            )}

            {step === 6 && (
              <div className="card">
                <div style={{ fontWeight: 700, fontSize: 18 }}>{name || '（名前未入力）'}</div>
                <div style={{ fontSize: 14, color: 'var(--text-sub)' }}>
                  {profile.occupation || '職業未入力'} ／ HP {calcMaxHp(abilities)} ／ MP {calcMaxMp(abilities)} ／ 消費技能ポイント {spent}/{SKILL_POINTS_BUDGET}
                </div>
                <div style={{ fontSize: 14, color: 'var(--text-sub)' }}>
                  表: {emotions.surface || '—'} ／ 裏: {emotions.back || '—'} ／ ルーツ: {emotions.roots || '—'}
                </div>
                <div style={{ fontSize: 14, color: 'var(--text-sub)', lineHeight: 1.9 }}>
                  {skills.length === 0
                    ? '追加取得した技能なし（ベース技能Lv1で判定します）'
                    : skills
                        .map((entry) => {
                          const def = DEFAULT_SKILLS.find((s) => s.id === entry.skillId);
                          if (!def) return null;
                          const label = entry.specialty ? `${def.name}：${entry.specialty}` : def.name;
                          const th = def.formula === 'strength' ? '強度' : calcSkillThreshold(def, abilities, entry.level, entry.chosenAbility);
                          return `〈${label}〉Lv${entry.level} 判定値${th}`;
                        })
                        .filter(Boolean)
                        .join(' ／ ')}
                </div>
                {validation.errors.length > 0 && (
                  <div className="error-box">
                    {validation.errors.map((e) => <div key={e.field + e.message}>{e.message}</div>)}
                  </div>
                )}
                {validation.warnings.length > 0 && (
                  <div className="warn-box">
                    {validation.warnings.map((w) => <div key={w.field + w.message}>{w.message}</div>)}
                  </div>
                )}
              </div>
            )}
          </section>

          <aside className="wizard-aside">
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>能力値</div>
            <div className="ability-grid">
              {[...ALLOCATABLE_ABILITIES, '運勢' as const].map((k) => (
                <div key={k} className="ability-cell">
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{k}</div>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>{k === '運勢' && abilities[k] === 0 ? '?' : abilities[k]}</div>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 14, fontSize: 14 }}>
              <span>HP <b>{calcMaxHp(abilities)}</b></span>
              <span>MP <b>{calcMaxMp(abilities)}</b></span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>コスト</div>
            <div style={{ fontSize: 14, color: 'var(--text-sub)', lineHeight: 1.9 }}>
              Lv1＝1点 ／ Lv2＝5点 ／ Lv3＝15点
              <br />
              ★EX技能は2倍
              <br />
              ＊ベース技能はLv1固定・無料
            </div>
            {left < 0 && <div className="error-box">ポイントが {-left} 点足りません</div>}
            <button className="btn btn-gold" type="button" disabled={busy} onClick={nextAction}>
              {step < 6 ? `次へ：${STEP_TITLES[step + 1]}` : busy ? '保存中…' : '共鳴者を保存する'}
            </button>
          </aside>
        </div>
      </div>
    </div>
  );
}
