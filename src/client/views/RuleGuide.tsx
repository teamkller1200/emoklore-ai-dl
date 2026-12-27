import { useState, type ReactNode } from 'react';
import { calcResonanceDice, evaluateDice, type CheckResult, type EmotionMatch } from '../../rules/client.ts';

export function diceFaceClass(val: number, threshold: number): string {
  if (val === 1) return 'dice-face dice-crit';
  if (val === 10) return 'dice-face dice-fumble';
  if (val <= threshold) return 'dice-face dice-hit';
  return 'dice-face dice-miss';
}

function NumberSelect(props: { label: string; value: number; max: number; onChange: (value: number) => void }) {
  return (
    <label className="label">
      {props.label}
      <select className="select" value={props.value} onChange={(e) => props.onChange(Number(e.target.value))}>
        {Array.from({ length: props.max }, (_, i) => (
          <option key={i} value={i + 1}>{i + 1}</option>
        ))}
      </select>
    </label>
  );
}

// 練習なので、出目はこの画面だけで決めて記録しない
function PracticeRoll({ numDice, threshold, note }: { numDice: number; threshold: number; note: (r: CheckResult) => string }) {
  const [result, setResult] = useState<CheckResult | null>(null);
  return (
    <>
      <button
        className="btn btn-gold"
        type="button"
        style={{ alignSelf: 'flex-start' }}
        onClick={() => setResult(evaluateDice(Array.from({ length: numDice }, () => 1 + Math.floor(Math.random() * 10)), threshold))}
      >
        {numDice}個振る（判定値{threshold}）
      </button>
      {result && (
        <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="dice-row">
            {result.dice.map((v, i) => (
              <div key={i} className={diceFaceClass(v, result.threshold)}>{v}</div>
            ))}
          </div>
          <div>
            {result.threshold}以下が{result.hits}個 ＋ 1が{result.criticals}個 − 10が{result.fumbles}個 ＝ 成功数{result.successes}
            （{result.outcomeLabel}）。{note(result)}
          </div>
        </div>
      )}
    </>
  );
}

function SkillPractice() {
  const [ability, setAbility] = useState(4);
  const [level, setLevel] = useState(2);
  return (
    <div className="skill-card" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
      <strong>練習: 〈聞き耳〉で物音を聞き取る</strong>
      <NumberSelect label="五感" value={ability} max={6} onChange={setAbility} />
      <NumberSelect label="〈聞き耳〉のレベル" value={level} max={3} onChange={setLevel} />
      <PracticeRoll
        key={`${ability}-${level}`}
        numDice={level}
        threshold={ability + level}
        note={(r) => (r.passed ? '物音に気づきました。' : r.successes < 0 ? '大失敗です。悪いことが起きます。' : '何も聞こえませんでした。')}
      />
    </div>
  );
}

const MATCH_LABELS: Array<[EmotionMatch, string]> = [
  ['exact', '3つの感情のどれかと同じ（レベル×2個）'],
  ['roots_category', '「ルーツ」と同じ種類（レベル+1個）'],
  ['none', 'どちらでもない（レベルと同じ個数）'],
];

function ResonancePractice() {
  const [level, setLevel] = useState(2);
  const [strength, setStrength] = useState(5);
  const [match, setMatch] = useState<EmotionMatch>('exact');
  return (
    <div className="skill-card" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
      <strong>練習: 《怪異》に出会う（上昇1）</strong>
      <NumberSelect label="〈∞共鳴〉のレベル" value={level} max={9} onChange={setLevel} />
      <NumberSelect label="強度" value={strength} max={10} onChange={setStrength} />
      <label className="label">
        《怪異》の感情が、自分の感情と
        <select className="select" value={match} onChange={(e) => setMatch(e.target.value as EmotionMatch)}>
          {MATCH_LABELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <PracticeRoll
        key={`${level}-${strength}-${match}`}
        numDice={calcResonanceDice(level, match)}
        threshold={strength}
        note={(r) =>
          r.passed
            ? `〈∞共鳴〉が${level}から${level + 1}に上がりました。${r.successes >= 3 ? 'さらにハウリングが起きます。' : ''}${level + 1 >= 10 ? '【逸脱】です。' : ''}`
            : '〈∞共鳴〉は上がりませんでした。'}
      />
    </div>
  );
}

// 数値は spec.md 3章に合わせる。公式ルールブックの文は写さない（spec.md 1.2節）
const STEPS: Array<[title: string, body: ReactNode]> = [
  ['遊び方', (
    <>
      <p>あなたは「共鳴者」を1人演じます。共鳴者は、《怪異》の強い感情に心が引き寄せられてしまう人です。</p>
      <ol>
        <li>DL（進行役）が、場面と登場人物の様子を語ります。</li>
        <li>あなたは「扉に耳を当てる」のように、共鳴者の行動を入力欄に書きます。</li>
        <li>成功するか分からない行動では、DLが判定を求めます。ダイスを振ると、結果に沿って話が進みます。</li>
      </ol>
      <p>共鳴者のセリフや気持ちを決めるのは、いつもあなたです。</p>
    </>
  )],
  ['共鳴者を作る', (
    <>
      <p>ロビーの「共鳴者一覧」から作ります。決めるものは次の4つです。</p>
      <ol>
        <li><strong>能力値</strong>: 身体・器用・精神・五感・知力・魅力・社会に1〜6を割り振り、合計を25にします。得意なことを5〜6、苦手なことを2にすると、個性が出ます。</li>
        <li><strong>運勢</strong>: ダイスを1回振って決めます。振り直せません。</li>
        <li><strong>技能</strong>: 30点で買います。レベル1は1点、レベル2は5点、レベル3は15点です。★が付く技能は2倍かかります。＊が付く技能は、全員が最初から持っています。</li>
        <li><strong>共鳴感情</strong>: 違う感情を3つ選びます。「表」は人に見せる感情、「裏」は隠している感情、「ルーツ」は人格のもとになった感情です。</li>
      </ol>
      <p>技能に迷ったら、よく使いそうなものをレベル2で5つ（25点）、レベル1で5つ（5点）買うと、ちょうど30点です。</p>
    </>
  )],
  ['判定', (
    <>
      <ol>
        <li>技能レベルと同じ個数の10面ダイスを振ります。</li>
        <li>判定値以下の目が成功です。判定値は、多くの技能で「能力値＋技能レベル」です。</li>
        <li>1の目は成功2個分です。10の目は成功を1個消します。</li>
        <li>成功数が1以上なら成功です。多いほど良い結果になり、マイナスなら大失敗（ファンブル）です。</li>
      </ol>
      <p>持っていない技能を求められたら、同じ系統の＊の技能（レベル1）で代わりに振ります。計算はアプリがします。</p>
      <SkillPractice />
    </>
  )],
  ['共鳴判定', (
    <>
      <p>《怪異》の感情に触れると、共鳴判定をします。成功すると心が引き寄せられるので、<strong>成功しないほうが安全</strong>です。</p>
      <ol>
        <li>判定値は、DLが示す「強度」です。</li>
        <li>ダイスの数は〈∞共鳴〉レベルで決まります。《怪異》の感情が自分の感情に近いほど増えます。</li>
        <li>成功すると〈∞共鳴〉レベルが上がります。</li>
        <li>成功数が3以上なら「ハウリング」が起き、思わぬ反応をしてしまいます。</li>
        <li>レベルが10になると【逸脱】です。逸脱したまま話が終わると、その共鳴者は二度と使えません。</li>
      </ol>
      <ResonancePractice />
    </>
  )],
  ['HPとMP、終わったあと', (
    <>
      <ul>
        <li><strong>HP</strong>（身体＋10）が0になると、心肺停止です。仲間が手当てしないと、死亡することがあります。</li>
        <li><strong>MP</strong>（精神＋知力）が0になると、気を失うことがあります。</li>
        <li>生還すると［∞残響］を1つもらえます。次の話から、判定のダイスを増やす、振り直す、〈∞共鳴〉を下げる、のどれかに1回使えます。</li>
      </ul>
      <p>つらい展開になったら、画面の「ストップ」をいつでも押せます。押した人の名前は出ません。</p>
      <p>分からないことは、ルームの入力欄から「ルール質問」で聞けます。セッションの開始前でも送れます。</p>
    </>
  )],
];

export function RuleGuide() {
  const [step, setStep] = useState(0);
  const [title, body] = STEPS[step]!;
  return (
    <section className="card rule-guide" aria-label="ルール説明">
      <nav className="step-nav" aria-label="説明の段階">
        {STEPS.map(([name], i) => (
          <button
            key={name}
            type="button"
            className={i === step ? 'step-chip active' : 'step-chip future'}
            aria-current={i === step ? 'step' : undefined}
            onClick={() => setStep(i)}
          >
            {i + 1} {name}
          </button>
        ))}
      </nav>
      <h2>{title}</h2>
      {body}
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn" type="button" disabled={step === 0} onClick={() => setStep(step - 1)}>戻る</button>
        <button className="btn btn-white" type="button" disabled={step === STEPS.length - 1} onClick={() => setStep(step + 1)}>次へ</button>
      </div>
    </section>
  );
}
