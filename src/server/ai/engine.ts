import type { DatabaseSync } from 'node:sqlite';
import {
  calcResonanceDice,
  calcSkillThreshold,
  getSkillCatalog,
  matchEmotion,
  resolveSkillForCheck,
  rollFormula,
} from '../../rules/index.ts';
import type { Abilities, CharacterSkill, CheckResult, ResonanceEmotions, SkillDef } from '../../rules/index.ts';
import { generateId } from '../auth.ts';
import {
  appendEvent,
  applyNarrationEdits,
  getActiveEvents,
  invalidateEventsByAiTurn,
  rebuildSessionState,
  type NarrationSegment,
  type SessionEventRecord,
} from '../events.ts';
import { requestChatCompletion, type ChatMessage, type ParsedToolCall } from './client.ts';
import { advanceGauge, parseGauge, runForeignFix, runGate, runProgressCheck, runResonanceCheck, runSceneCheck, withoutRandomness, type ValidatedGateDecision } from './gate.ts';
import { listMemories, shouldSummarizeMemory, summarizeMemory } from './memory.ts';
import {
  detectSecretLeak,
  filterPcSegments,
  listResonanceMarks,
  parseJsonRelaxed,
  findForeign,
  findRepeats,
  parseNarrationOutput,
  splitSentences,
  stripTtsTags,
  takeResonanceMark,
  type ResonanceMark,
} from './parser.ts';
import {
  parseSessionAiConfig,
  resolvePresetForPurpose,
} from './presets.ts';
import {
  buildNarrationMessages,
  buildRuleAnswerMessages,
  buildRulePickMessages,
  currentGauges,
  formatEventForPrompt,
  visibleLogs,
  type Gauge,
  type PromptContext,
  type PromptMember,
  type PromptMystery,
  type PromptNpc,
} from './prompt.ts';
import { loadRulebook, type RulebookSection } from '../rulebook.ts';
import { scenesOfRow } from '../scenario-catalog.ts';
import { allRuleData, executeNarrationTool, NARRATION_TOOL_DEFS } from './tools.ts';

export type AiStatusState =
  | { busy: false }
  | { busy: true; stage: 'gate' | 'narration' | 'summary'; message: string };

interface SessionRowForAi {
  id: string;
  title: string;
  host_player_id: string;
  scenario_id: string | null;
  state: 'prep' | 'rules' | 'playing' | 'ended';
  house_rules_json: string;
  quickstart: number;
  ai_config_json: string;
}

interface ScenarioRowForAi {
  body: string;
  summary: string;
  handouts_json: string;
  mysteries_json: string;
  npcs_json: string;
  backgrounds_json: string;
  scenes_json: string;
  custom_skills_json: string;
}

interface MemberRowForAi {
  player_id: string;
  role: 'host' | 'pl' | 'spectator';
  ng_topics: string;
  display_name: string;
  character_id: string | null;
  char_name: string | null;
  profile_json: string | null;
  abilities_json: string | null;
  skills_json: string | null;
  emotions_json: string | null;
  resonance_initial: number | null;
}

export interface RunTurnOptions {
  skipGate?: boolean;
  extraDirective?: string;
  afterChecks?: boolean; // 判定の結果で移動できたPCの場面を、描写の前に確かめる
  softenStop?: boolean;
  regenerateReminder?: string;
  secretReplyTo?: { playerId: string; playerName: string; characterName: string | null };
  ruleQuestion?: { playerName: string; characterName: string | null; text: string };
}

// 全員対象の共鳴判定やPC同士の対抗判定は、宣言した人の数だけ重複して返ることがある
export function dedupeDecisions(decisions: readonly ValidatedGateDecision[]): ValidatedGateDecision[] {
  const seen = new Set<string>();
  const isNew = (key: string): boolean => !seen.has(key) && Boolean(seen.add(key));
  return decisions.flatMap((d): ValidatedGateDecision[] => {
    if (d.check === 'resonance') {
      const targets = d.targets.filter((t) => isNew(`resonance:${d.emotion}:${t.characterId}`));
      return targets.length > 0 ? [{ ...d, targets }] : [];
    }
    // shortcut: 1ターンに同じダイスは1回だけ振る。PCごとに別の出目が要る場面が出たら、PCごとに分ける
    if (d.check === 'dice') return isNew(`dice:${d.count}D${d.sides}`) ? [d] : [];
    if (d.check === 'possession') return isNew(`possession:${d.emotion}:${d.target.characterId}`) ? [d] : [];
    if (d.check === 'opposed' && d.a.pc && d.b.pc) {
      return isNew(`opposed:${[d.a.pc.characterId, d.b.pc.characterId].sort().join(':')}`) ? [d] : [];
    }
    return [d];
  });
}

// LLMが {"refs":[番号]} で答えた節を取り出す
function pickedSections(content: string, sections: readonly RulebookSection[]): RulebookSection[] {
  const refs = (parseJsonRelaxed(content) as { refs?: unknown } | null)?.refs;
  return Array.isArray(refs) ? [...new Set(refs.map(Number))].flatMap((n) => sections[n - 1] ?? []) : [];
}

export class AiDlEngine {
  private readonly db: DatabaseSync;
  private readonly onUpdate: (sessionId: string) => void;
  private readonly onNarration: (event: SessionEventRecord) => void;
  private readonly rulebookPath: string;
  private readonly statuses = new Map<string, AiStatusState>();
  private disposed = false;

  constructor(
    db: DatabaseSync,
    onUpdate: (sessionId: string) => void,
    onNarration: (event: SessionEventRecord) => void,
    rulebookPath: string,
  ) {
    this.db = db;
    this.onUpdate = onUpdate;
    this.onNarration = onNarration;
    this.rulebookPath = rulebookPath;
  }

  dispose(): void {
    this.disposed = true;
    this.statuses.clear();
  }

  getStatus(sessionId: string): AiStatusState {
    return this.statuses.get(sessionId) ?? { busy: false };
  }

  private setStatus(sessionId: string, status: AiStatusState): void {
    if (this.disposed) return;
    if (status.busy) this.statuses.set(sessionId, status);
    else this.statuses.delete(sessionId);
    this.onUpdate(sessionId);
  }

  private loadContext(sessionId: string, opts: RunTurnOptions, contextLength: number): {
    session: SessionRowForAi;
    promptCtx: PromptContext;
    members: PromptMember[];
    customSkills: SkillDef[];
    scenarioBody: string;
    publicHandout: string;
    secretTexts: string[];
  } {
    const session = this.db
      .prepare(
        `SELECT id, title, host_player_id, scenario_id, state, house_rules_json, quickstart, ai_config_json
         FROM sessions WHERE id = ?`,
      )
      .get(sessionId) as SessionRowForAi | undefined;
    if (!session) throw new Error('セッションが見つかりません');

    const scenario = session.scenario_id
      ? (this.db
          .prepare(
            'SELECT body, summary, handouts_json, mysteries_json, npcs_json, backgrounds_json, scenes_json, custom_skills_json FROM scenarios WHERE id = ?',
          )
          .get(session.scenario_id) as ScenarioRowForAi | undefined)
      : undefined;

    const rebuilt = rebuildSessionState(this.db, sessionId);
    const events = applyNarrationEdits(getActiveEvents(this.db, sessionId));
    const memories = listMemories(this.db, sessionId).map((m) => ({
      kind: m.kind,
      content: m.content,
    }));

    const memberRows = this.db
      .prepare(
        `SELECT sm.player_id, sm.role, sm.ng_topics, p.display_name,
                c.id AS character_id, c.name AS char_name, c.profile_json,
                c.abilities_json, c.skills_json, c.emotions_json, c.resonance_initial
         FROM session_members sm
         JOIN players p ON p.id = sm.player_id
         LEFT JOIN characters c ON c.id = sm.character_id
         WHERE sm.session_id = ?
         ORDER BY sm.joined_at ASC`,
      )
      .all(sessionId) as unknown as MemberRowForAi[];

    const members: PromptMember[] = memberRows.map((r) => ({
      playerId: r.player_id,
      displayName: r.display_name,
      role: r.role,
      ngTopics: r.ng_topics ?? '',
      character:
        r.character_id && r.char_name && r.abilities_json
          ? {
              id: r.character_id,
              name: r.char_name,
              profile: JSON.parse(r.profile_json ?? '{}') as Record<string, string>,
              abilities: JSON.parse(r.abilities_json) as Abilities,
              skills: JSON.parse(r.skills_json ?? '[]') as CharacterSkill[],
              emotions: JSON.parse(r.emotions_json ?? '{"surface":"","back":"","roots":""}') as ResonanceEmotions,
              state: rebuilt.charStates[r.character_id]!,
            }
          : null,
    }));

    const rawHandouts = scenario
      ? (JSON.parse(scenario.handouts_json || '{}') as { public?: string; secrets?: Record<string, string> })
      : {};
    const publicHandout = rawHandouts.public ?? '';
    const secretMap = rawHandouts.secrets ?? {};
    const secretHandouts = Object.entries(secretMap)
      .map(([playerId, text]) => {
        const m = members.find((x) => x.playerId === playerId);
        return text?.trim()
          ? {
              playerId,
              playerName: m?.displayName ?? playerId,
              characterName: m?.character?.name ?? null,
              text: text.trim(),
            }
          : null;
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const mysteries = scenario ? (JSON.parse(scenario.mysteries_json || '[]') as PromptMystery[]) : [];
    const npcs = scenario ? (JSON.parse(scenario.npcs_json || '[]') as PromptNpc[]) : [];
    const customSkills = scenario ? (JSON.parse(scenario.custom_skills_json || '[]') as SkillDef[]) : [];
    const houseRulesObj = JSON.parse(session.house_rules_json || '{}') as { text?: string };
    const houseRules = typeof houseRulesObj.text === 'string' ? houseRulesObj.text : '';


    const promptCtx: PromptContext = {
      title: session.title,
      sceneTitle: rebuilt.sceneTitle,
      charScenes: rebuilt.charScenes,
      scenes: scenario ? scenesOfRow(scenario) : [],
      quickstart: Boolean(session.quickstart),
      houseRules,
      scenarioSummary: scenario?.summary ?? '',
      scenarioBody: scenario?.body ?? '',
      publicHandout,
      secretHandouts,
      mysteries,
      npcs,
      customSkills,
      members,
      memories,
      events,
      round: rebuilt.round,
      contextLength,
      extraDirective: opts.extraDirective,
      softenStop: opts.softenStop,
      regenerateReminder: opts.regenerateReminder,
      secretReplyTo: opts.secretReplyTo,
    };

    const dlSecretTexts = events
      .filter((e) => e.type === 'dl_secret' && typeof e.payload.text === 'string')
      .map((e) => String(e.payload.text));

    return {
      session,
      promptCtx,
      members,
      customSkills,
      scenarioBody: scenario?.body ?? '',
      publicHandout,
      secretTexts: [...secretHandouts.map((s) => s.text), ...dlSecretTexts],
    };
  }

  private moveCharacters(sessionId: string, ctx: PromptContext, moves: ReadonlyMap<string, string>): void {
    const pcs = ctx.members.flatMap((m) => m.character ?? []);
    const moved = pcs.filter((c) => moves.has(c.id) && moves.get(c.id) !== ctx.charScenes[c.id]);
    for (const sceneTitle of new Set(moved.map((c) => moves.get(c.id)!))) {
      const group = moved.filter((c) => moves.get(c.id) === sceneTitle);
      appendEvent(this.db, sessionId, 'scene_changed', {
        sceneTitle,
        ...(group.length < pcs.length
          ? { characterIds: group.map((c) => c.id), characterNames: group.map((c) => c.name) }
          : {}),
      });
    }
  }

  // 描写に書き写された共鳴判定の行から、その場にいるPCへの依頼を作る。感情が複数あれば、PCに最も合うものを使う
  private decisionsFromMark(mark: ResonanceMark, ctx: PromptContext): ValidatedGateDecision[] {
    if (mark.emotions.length === 0 || mark.strength < 1 || mark.strength > 10) return [];
    const pcs = ctx.members.flatMap((m) => (m.character ? [{ playerId: m.playerId, ...m.character }] : []));
    const actorId = ctx.events.findLast((e) => e.type === 'chat' && e.payload.kind === 'action')?.payload.characterId;
    const here = typeof actorId === 'string' ? ctx.charScenes[actorId] : undefined;
    return pcs
      .filter((pc) => here === undefined || ctx.charScenes[pc.id] === here)
      .map((pc) => {
        const by = (kind: string) => mark.emotions.find((e) => matchEmotion(pc.emotions, e, ctx.quickstart) === kind);
        return {
          check: 'resonance',
          targets: [{ playerId: pc.playerId, characterId: pc.id, characterName: pc.name }],
          strength: mark.strength,
          increase: Math.max(1, mark.increase),
          emotion: by('exact') ?? by('roots_category') ?? mark.emotions[0]!,
        };
      });
  }

  // 描写が共鳴判定の行を書き写さずにその場面へ進んだときの依頼を作る
  private async findMissedResonance(
    sessionId: string,
    opts: RunTurnOptions,
    preset: ReturnType<typeof resolvePresetForPurpose>,
  ): Promise<ValidatedGateDecision[]> {
    const { session, promptCtx } = this.loadContext(sessionId, opts, preset.contextLength);
    const marks = listResonanceMarks(promptCtx.scenarioBody);
    if (marks.length === 0 || session.state !== 'playing') return [];
    const { events } = promptCtx;
    const isSame = (e: (typeof events)[number], mark: ResonanceMark): boolean =>
      e.type === 'check_requested' && e.payload.kind === 'resonance' && e.payload.strength === mark.strength && mark.emotions.includes(String(e.payload.emotion));
    try {
      this.setStatus(sessionId, { busy: true, stage: 'gate', message: 'AI-DLが共鳴判定の要否を確認しています…' });
      const found = await runResonanceCheck(preset, promptCtx, marks.map((m) => ({ ...m, done: events.some((e) => isSame(e, m.mark)) })));
      if (!found || this.disposed) return [];
      const { mark, scene } = found;
      // 同じ場面にいる間は、同じPCに同じ判定を2回依頼しない
      const asked = new Set(events.slice(events.findLastIndex((e) => e.type === 'scene_changed') + 1).filter((e) => isSame(e, mark)).map((e) => e.payload.characterId));
      const targets = this.decisionsFromMark(mark, promptCtx).flatMap((d) => (d.check === 'resonance' && !asked.has(d.targets[0]!.characterId) ? [d] : []));
      // 描写が先に場面を進めたので、依頼の前に場面を合わせる。後で場面が変わると、同じ判定がもう一度依頼される
      if (scene) this.moveCharacters(sessionId, promptCtx, new Map(targets.map((d) => [d.targets[0]!.characterId, scene])));
      return targets;
    } catch (err) {
      if (this.disposed) return [];
      appendEvent(this.db, sessionId, 'host_notice', {
        message: `共鳴判定の要否を確認できませんでした。必要なら手で依頼してください: ${err instanceof Error ? err.message : '不明なエラー'}`,
      }, session.host_player_id);
      return [];
    }
  }

  private emitCheckEventsFromGate(
    session: SessionRowForAi,
    decision: ValidatedGateDecision,
    members: readonly PromptMember[],
    customSkills: readonly SkillDef[],
    aiTurnId?: string, // 描写と一緒に依頼した判定は、描写を作り直すと取り消される
  ): boolean {
    if (decision.check === 'none') return false;
    const rebuilt = rebuildSessionState(this.db, session.id);
    const catalog = getSkillCatalog(customSkills);

    if (decision.check === 'skill') {
      const member = members.find((m) => m.playerId === decision.target.playerId);
      if (!member?.character) return false;
      const resolved = resolveSkillForCheck(member.character.skills, decision.skillId, {
        catalog,
        specialty: decision.specialty,
        quickStart: Boolean(session.quickstart),
      });
      const threshold = calcSkillThreshold(
        resolved.skillDef,
        member.character.abilities,
        resolved.level,
        resolved.chosenAbility,
      );
      appendEvent(this.db, session.id, 'check_requested', {
        checkId: generateId(),
        kind: 'skill',
        targetPlayerId: member.playerId,
        targetPlayerName: member.displayName,
        characterId: member.character.id,
        characterName: member.character.name,
        skillId: resolved.skillDef.id,
        skillName: resolved.specialty ? `${resolved.skillDef.name}：${resolved.specialty}` : resolved.skillDef.name,
        specialty: resolved.specialty,
        diceBonus: decision.diceBonus,
        requiredSuccesses: decision.requiredSuccesses,
        usedBaseSkill: resolved.usedBaseSkill,
        numDice: resolved.level + decision.diceBonus,
        threshold,
        reason: 'AI-DL判定依頼（gate）',
      });
      return true;
    }

    if (decision.check === 'resonance') {
      for (const target of decision.targets) {
        const member = members.find((m) => m.playerId === target.playerId);
        if (!member?.character) continue;
        const curRes = rebuilt.charStates[member.character.id]?.resonanceLevel ?? 1;
        const match = matchEmotion(member.character.emotions, decision.emotion, Boolean(session.quickstart));
        const numDice = calcResonanceDice(curRes, match, 0);
        appendEvent(this.db, session.id, 'check_requested', {
          checkId: generateId(),
          kind: 'resonance',
          targetPlayerId: member.playerId,
          targetPlayerName: member.displayName,
          characterId: member.character.id,
          characterName: member.character.name,
          strength: decision.strength,
          increase: decision.increase,
          emotion: decision.emotion,
          diceBonus: 0,
          requiredSuccesses: 1,
          numDice,
          threshold: decision.strength,
          reason: 'AI-DL共鳴判定依頼（gate）',
          ...(aiTurnId ? { aiTurnId } : {}),
        });
      }
      return true;
    }

    if (decision.check === 'possession') {
      const member = members.find((m) => m.playerId === decision.target.playerId);
      if (!member?.character) return false;
      const curRes = rebuilt.charStates[member.character.id]?.resonanceLevel ?? 1;
      const match = matchEmotion(member.character.emotions, decision.emotion, Boolean(session.quickstart));
      const numDice = calcResonanceDice(curRes, match, 0);
      appendEvent(this.db, session.id, 'check_requested', {
        checkId: generateId(),
        kind: 'possession',
        targetPlayerId: member.playerId,
        targetPlayerName: member.displayName,
        characterId: member.character.id,
        characterName: member.character.name,
        strength: decision.strength,
        increase: 1,
        emotion: decision.emotion,
        diceBonus: 0,
        requiredSuccesses: 1,
        numDice,
        threshold: decision.strength,
        reason: 'AI-DL憑依判定依頼（gate）',
      });
      return true;
    }

    if (decision.check === 'opposed') {
      const opposedGroupId = generateId();
      const postPcSide = (
        side: typeof decision.a,
        label: 'a' | 'b',
        opponentName: string,
      ) => {
        if (!side.isPc || !side.pc) return;
        const member = members.find((m) => m.playerId === side.pc!.playerId);
        if (!member?.character) return;
        const resolved = resolveSkillForCheck(member.character.skills, side.skillId, {
          catalog,
          specialty: side.specialty,
          quickStart: Boolean(session.quickstart),
        });
        const threshold = calcSkillThreshold(
          resolved.skillDef,
          member.character.abilities,
          resolved.level,
          resolved.chosenAbility,
        );
        appendEvent(this.db, session.id, 'check_requested', {
          checkId: generateId(),
          kind: 'opposed',
          opposedGroupId,
          side: label,
          defender: decision.defender,
          opponentNpc: !decision.a.isPc || !decision.b.isPc ? opponentName : undefined,
          targetPlayerId: member.playerId,
          targetPlayerName: member.displayName,
          characterId: member.character.id,
          characterName: member.character.name,
          skillId: resolved.skillDef.id,
          skillName: resolved.specialty ? `${resolved.skillDef.name}：${resolved.specialty}` : resolved.skillDef.name,
          specialty: resolved.specialty,
          diceBonus: 0,
          requiredSuccesses: 1,
          usedBaseSkill: resolved.usedBaseSkill,
          numDice: resolved.level,
          threshold,
          reason: `対抗判定（相手: ${opponentName}）`,
        });
      };

      const nameA = decision.a.isPc ? decision.a.pc!.characterName : (decision.a.npcName ?? 'NPC');
      const nameB = decision.b.isPc ? decision.b.pc!.characterName : (decision.b.npcName ?? 'NPC');
      postPcSide(decision.a, 'a', nameB);
      postPcSide(decision.b, 'b', nameA);
      return true;
    }

    return false;
  }

  // 怪異の共鳴レベルなど、シナリオが先へ進む条件にしている数値を、判定のたびに進める
  private async advanceProgress(
    sessionId: string,
    opts: RunTurnOptions,
    preset: ReturnType<typeof resolvePresetForPurpose>,
  ): Promise<void> {
    const { promptCtx } = this.loadContext(sessionId, opts, preset.contextLength);
    const { events } = promptCtx;
    // 前の描写か前回の加算より後に振った判定だけを数える。取り消しだけで終わったときは数えない
    const from = events.findLastIndex((e) => e.type === 'gauge_changed' || (e.type === 'dl_narration' && e.payload.isRuleAnswer !== true));
    const successes = events.slice(from + 1).flatMap((e) =>
      e.type === 'check_rolled' && (e.payload.kind === 'skill' || e.payload.kind === 'opposed') ? [(e.payload.result as CheckResult).successes] : [],
    );
    if (successes.length === 0 || !promptCtx.scenarioBody.trim()) return;
    // shortcut: 数え始めた場面にいる間は、関係のない判定も数える。困る場面が出たら、判定ごとに数えるかを確かめる
    const last = events.findLastIndex((e) => e.type === 'gauge_changed');
    const lastGauge = events[last]?.payload as Gauge | undefined;
    let gauge = lastGauge && !lastGauge.reached && !events.slice(last).some((e) => e.type === 'scene_changed') ? lastGauge : null;
    if (!gauge) {
      this.setStatus(sessionId, { busy: true, stage: 'gate', message: 'AI-DLが場面の進み具合を確認しています…' });
      gauge = parseGauge(await runProgressCheck(preset, promptCtx), currentGauges(events));
      if (this.disposed) return;
    }
    if (gauge) appendEvent(this.db, sessionId, 'gauge_changed', { ...advanceGauge(gauge, successes) });
  }

  private async answerRuleQuestion(
    sessionId: string,
    opts: RunTurnOptions,
    question: NonNullable<RunTurnOptions['ruleQuestion']>,
    preset: ReturnType<typeof resolvePresetForPurpose>,
  ): Promise<void> {
    const { promptCtx, customSkills } = this.loadContext(sessionId, opts, preset.contextLength);
    const rulebook = loadRulebook(this.rulebookPath);
    const sections = rulebook.length === 0 ? [] : pickedSections(
      (await requestChatCompletion(withoutRandomness(preset), {
        messages: buildRulePickMessages(promptCtx, question.text, rulebook.map((s) => s.title)),
        maxTokens: 80,
        timeoutMs: 60_000,
      })).content,
      rulebook,
    ).slice(0, 6);
    if (this.disposed) return;
    const { content } = await requestChatCompletion(withoutRandomness(preset), {
      messages: buildRuleAnswerMessages(promptCtx, question, allRuleData(customSkills), sections),
      maxTokens: 800,
      timeoutMs: 60_000,
    });
    if (this.disposed) return;
    const answer = parseNarrationOutput(content).segments.map((s) => s.text).join('\n');
    const titles = [...new Set(pickedSections(content, sections).map((s) => s.title))];
    const text = [answer || '回答を生成できませんでした。もう一度送信してください。', ...titles.map((t) => `参照: ${t}`)].join('\n');
    appendEvent(this.db, sessionId, 'dl_narration', {
      aiTurnId: generateId(),
      segments: [{ speaker: 'narration', text }],
      isRuleAnswer: true,
    });
  }

  async runTurn(sessionId: string, opts: RunTurnOptions = {}): Promise<void> {
    if (this.disposed || this.statuses.get(sessionId)?.busy) return;

    const sessionMeta = this.db
      .prepare('SELECT id, host_player_id, ai_config_json FROM sessions WHERE id = ?')
      .get(sessionId) as { id: string; host_player_id: string; ai_config_json: string } | undefined;
    if (!sessionMeta) return;

    const aiConfig = parseSessionAiConfig(sessionMeta.ai_config_json);
    const dlPreset = resolvePresetForPurpose(this.db, aiConfig, 'dl');
    const gatePreset = resolvePresetForPurpose(this.db, aiConfig, 'gate');
    const summaryPreset = resolvePresetForPurpose(this.db, aiConfig, 'summary');

    try {
      if (opts.ruleQuestion) {
        this.setStatus(sessionId, { busy: true, stage: 'narration', message: 'AI-DLがルールを調べています…' });
        await this.answerRuleQuestion(sessionId, opts, opts.ruleQuestion, dlPreset);
        return;
      }

      let diceRolled = false;
      const rollers: string[] = [];
      // 1. gate（判定の要否確認）
      if (!opts.skipGate) {
        this.setStatus(sessionId, { busy: true, stage: 'gate', message: 'AI-DLが判定の要否を確認しています…' });
        const { session, promptCtx, members, customSkills } = this.loadContext(
          sessionId,
          opts,
          gatePreset.contextLength,
        );
        // 宣言した人ごとに確認する。宣言がなければ最後の発言について1回だけ確認する
        const declarers = rebuildSessionState(this.db, sessionId).declarations.flatMap((id) => {
          const m = members.find((x) => x.playerId === id);
          return m ? [m] : [];
        });
        const decisions: ValidatedGateDecision[] = [];
        const moves = new Map<string, string>();
        for (const target of declarers.length > 0 ? declarers : [undefined]) {
          const gateResult = await runGate(gatePreset, promptCtx, target && (target.character?.name ?? target.displayName));
          if (this.disposed) return;
          if (gateResult.fallbackWarning) {
            appendEvent(
              this.db,
              sessionId,
              'host_notice',
              { message: gateResult.fallbackWarning },
              session.host_player_id,
            );
          }
          decisions.push(gateResult.decision);
          // 移動先の答えが割れたら、本人の宣言を確かめたときの答えを優先する
          for (const [id, scene] of gateResult.moves) {
            if (scene !== promptCtx.charScenes[id] && (id === target?.character?.id || !moves.has(id))) moves.set(id, scene);
          }
        }
        this.moveCharacters(sessionId, promptCtx, moves);
        let requested = false;
        for (const decision of dedupeDecisions(decisions)) {
          if (decision.check === 'dice') {
            const formula = `${decision.count}D${decision.sides}`;
            appendEvent(this.db, sessionId, 'dice_rolled', {
              characterId: decision.target.characterId,
              characterName: decision.target.characterName,
              formula,
              ...rollFormula(formula),
            });
            diceRolled = true;
            rollers.push(decision.target.characterId);
          } else if (this.emitCheckEventsFromGate(session, decision, members, customSkills)) requested = true;
        }
        if (requested) {
          appendEvent(this.db, sessionId, 'declarations_cleared', { actorPlayerId: 'ai-dl' });
          return;
        }
      }

      if (opts.afterChecks || diceRolled) {
        await this.advanceProgress(sessionId, opts, gatePreset);
        if (this.disposed) return;
        const { promptCtx } = this.loadContext(sessionId, opts, gatePreset.contextLength);
        if (promptCtx.scenes.length > 0) {
          this.setStatus(sessionId, { busy: true, stage: 'gate', message: 'AI-DLがPCのいる場面を確認しています…' });
          const moves = await runSceneCheck(gatePreset, promptCtx);
          if (this.disposed) return;
          // LLMは宣言した人だけを動かすことがあるため、振った人と同じ場面にいたPCも一緒に動かす
          // shortcut: 振った人だけが移るシナリオでも全員が動く。そのときはホストが場面を戻す
          for (const roller of rollers) {
            const from = promptCtx.charScenes[roller];
            const to = moves.get(roller);
            if (!to || to === from) continue;
            for (const m of promptCtx.members) {
              const other = m.character?.id;
              if (other && promptCtx.charScenes[other] === from && (moves.get(other) ?? from) === from) moves.set(other, to);
            }
          }
          this.moveCharacters(sessionId, promptCtx, moves);
        }
      }

      // 2. 描写生成（ツール実行ループ最大4回）
      this.setStatus(sessionId, { busy: true, stage: 'narration', message: 'AI-DLが描写を作成しています…' });
      const aiTurnId = generateId();
      const loaded = this.loadContext(sessionId, opts, dlPreset.contextLength);
      const pcNames = loaded.members
        .map((m) => m.character?.name)
        .filter((n): n is string => Boolean(n));

      // すでに全員が知っている語は秘密として扱わない
      const publicTexts = [
        loaded.publicHandout,
        loaded.promptCtx.scenarioSummary,
        loaded.promptCtx.title,
        ...pcNames,
        ...visibleLogs(loaded.promptCtx.events),
      ];
      const findLeak = (segments: readonly NarrationSegment[]): string[] =>
        aiConfig.secretLeakCheck ? detectSecretLeak(segments, loaded.secretTexts, publicTexts) : [];
      // ツールに書いた文章も全員の画面や次の描写のプロンプトに出るため、描写と同じ検査をする
      const toolLeaks = (tc: ParsedToolCall): boolean => {
        if (['send_secret', 'search_scenario', 'search_rules'].includes(tc.name)) return false;
        if (opts.secretReplyTo && ['note_fact', 'reveal_handout', 'end_session'].includes(tc.name)) return true;
        return findLeak([{ speaker: 'narration', text: Object.values(tc.args ?? {}).join('\n') }]).length > 0;
      };

      const callNarration = async (extraReminder?: string, useTools = dlPreset.supportsTools): Promise<string> => {
        const ctx = extraReminder
          ? { ...loaded.promptCtx, regenerateReminder: extraReminder }
          : loaded.promptCtx;
        const messages: ChatMessage[] = buildNarrationMessages(ctx);
        let finalContent = '';

        for (let round = 0; round < 4; round++) {
          const res = await requestChatCompletion(dlPreset, {
            messages,
            tools: useTools ? NARRATION_TOOL_DEFS : undefined,
            toolChoice: useTools ? 'auto' : undefined,
            maxTokens: 1200,
            timeoutMs: 60_000,
          });
          if (this.disposed) return '';
          if (res.content.trim()) finalContent = res.content;

          if (!useTools || res.toolCalls.length === 0) break;

          messages.push({
            role: 'assistant',
            content: res.content || null,
            tool_calls: res.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: tc.rawArguments || '{}' },
            })),
          });
          for (const tc of res.toolCalls) {
            const out = toolLeaks(tc)
              ? { ok: false, error: '特定のPLだけの秘密が全員に伝わるため、実行しませんでした。秘密を除いて書いてください。' }
              : executeNarrationTool(tc, {
                  db: this.db,
                  sessionId,
                  aiTurnId,
                  hostPlayerId: loaded.session.host_player_id,
                  members: loaded.members,
                  customSkills: loaded.customSkills,
                  scenarioBody: loaded.scenarioBody,
                  publicHandout: loaded.publicHandout,
                });
            messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify(out),
            });
          }
          // ツール適用後に最終JSONが続くため次のループへ進める
          finalContent = '';
        }
        return finalContent;
      };

      let rawContent = await callNarration(opts.regenerateReminder);
      if (this.disposed) return;
      let parsed = parseNarrationOutput(rawContent);
      let filtered = filterPcSegments(parsed.segments, pcNames);

      if (filtered.dropped.length > 0) {
        appendEvent(
          this.db,
          sessionId,
          'host_notice',
          {
            aiTurnId,
            message: `PCのセリフ・行動を代弁した区切り（${filtered.dropped.length}件）を除外しました: ${filtered.dropped.map((s) => `${s.speaker}「${s.text.slice(0, 30)}」`).join(' / ')}`,
          },
          loaded.session.host_player_id,
        );
      }

      // 全区切りが捨てられた場合のみ1回再生成する
      if (filtered.kept.length === 0) {
        rawContent = await callNarration(
          'PCのセリフや行動は絶対に含めず、speaker を "narration" かNPCにして描写をJSONで返してください。',
        );
        if (this.disposed) return;
        parsed = parseNarrationOutput(rawContent);
        filtered = filterPcSegments(parsed.segments, pcNames);
        if (filtered.dropped.length > 0) {
          appendEvent(
            this.db,
            sessionId,
            'host_notice',
            {
              aiTurnId,
              message: `再生成でもPCの代弁区切り（${filtered.dropped.length}件）を除外しました。`,
            },
            loaded.session.host_player_id,
          );
        }
      }

      // 直近の描写を写しただけなら1回だけ書き直させ、それでも写していたら同じ文を除く
      const recentNarrations = loaded.promptCtx.events
        .filter(
          (e) =>
            (e.type === 'dl_narration' && e.payload.isRuleAnswer !== true) ||
            (e.type === 'dl_secret' && e.visibleTo === opts.secretReplyTo?.playerId),
        )
        .slice(-3)
        .flatMap((e) => formatEventForPrompt(e) ?? []);
      if (findRepeats(filtered.kept, recentNarrations).repeated) {
        // ツールは最初の生成で実行済みなので渡さない。渡すとダメージなどが二重に反映される
        const retry = await callNarration(
          '書いた文章が、直近の【DL】とほぼ同じでした。直近の【DL】の文を使わず、最後の行動宣言で新しく起きたことだけを短く書いてください。これまでの出来事を並べ直さないでください。',
          false,
        ).catch(() => '');
        if (this.disposed) return;
        const retried = filterPcSegments(parseNarrationOutput(retry).segments, pcNames).kept;
        if (retried.length > 0) filtered.kept = retried;
        if (findRepeats(filtered.kept, recentNarrations).repeated) {
          appendEvent(
            this.db,
            sessionId,
            'host_notice',
            { aiTurnId, message: '書き直しても直近の描写と同じ文が半分以上あったため、同じ文を除きました。' },
            loaded.session.host_player_id,
          );
        }
      }

      // 一部だけの写しも、ログに残すと次の描写でまた写されるため除く
      filtered.kept = findRepeats(filtered.kept, recentNarrations).rest;

      // PLが読む前に、外国語が混ざった文だけを直す
      const known = [
        loaded.scenarioBody,
        ...pcNames,
        ...loaded.promptCtx.npcs.map((n) => n.name),
        ...loaded.promptCtx.events.flatMap((e) => (e.type === 'chat' ? String(e.payload.text ?? '') : [])),
      ].join('\n');
      const foreign = [
        ...new Set(filtered.kept.flatMap((s) => splitSentences(s.text)).filter((s) => findForeign(s, known).length > 0)),
      ];
      if (foreign.length > 0) {
        const fixed = await runForeignFix(dlPreset, foreign, known);
        if (this.disposed) return;
        const fixes = new Map(foreign.map((s, i) => [s, fixed[i]!]));
        filtered.kept = filtered.kept.map((s) => ({ ...s, text: splitSentences(s.text).map((t) => fixes.get(t) ?? t).join('') }));
      }

      let requests: ValidatedGateDecision[] = [];
      let markNotice = '';
      let checkMissed = false;
      if (!opts.secretReplyTo) {
        const { mark, before, rest } = takeResonanceMark(filtered.kept);
        // 共鳴判定を振った直後の描写なら、済んだ判定の行を書き写しただけなので依頼しない
        const events = getActiveEvents(this.db, sessionId);
        const lastNarration = events.findLastIndex((e) => e.type === 'dl_narration' && e.payload.isRuleAnswer !== true);
        const alreadyRolled = events.slice(lastNarration + 1).some((e) => e.type === 'check_rolled' && e.payload.kind === 'resonance');
        if (mark && !alreadyRolled) requests = this.decisionsFromMark(mark, loaded.promptCtx);
        checkMissed = !mark && !alreadyRolled;
        filtered.kept = requests.length > 0 ? before : rest;
        if (mark && !alreadyRolled) {
          markNotice = requests.length === 0
            ? `描写に共鳴判定の指定がありましたが、読み取れませんでした。必要なら手で依頼してください: ${mark.raw}`
            : /強度[ :]*\d+[ ]*\+/.test(mark.raw)
              ? `共鳴判定を強度${mark.strength}で依頼しました。加算がある指定なので、違うときは取り消して依頼し直してください: ${mark.raw}`
              : '';
        }
      }
      const finalSegments: NarrationSegment[] =
        filtered.kept.length > 0
          ? filtered.kept
          : [{
              speaker: 'narration',
              text: opts.secretReplyTo ? '回答を生成できませんでした。もう一度送信してください。' : 'あたりは静まり返っている。各自の次の行動をどうぞ。',
            }];

      // 秘密メッセージへの返信は、送信元PL（とホスト）だけが見える dl_secret として記録する
      if (opts.secretReplyTo) {
        const alreadySent = getActiveEvents(this.db, sessionId).some(
          (e) =>
            e.type === 'dl_secret' &&
            e.payload.aiTurnId === aiTurnId &&
            e.payload.targetPlayerId === opts.secretReplyTo!.playerId,
        );
        if (!alreadySent) {
          appendEvent(
            this.db,
            sessionId,
            'dl_secret',
            {
              aiTurnId,
              targetPlayerId: opts.secretReplyTo.playerId,
              targetPlayerName: opts.secretReplyTo.playerName,
              text: finalSegments.map((s) => stripTtsTags(s.text)).join('\n'),
            },
            opts.secretReplyTo.playerId,
          );
        }
        return;
      }

      if (markNotice) {
        appendEvent(this.db, sessionId, 'host_notice', { aiTurnId, message: markNotice }, loaded.session.host_player_id);
      }

      // 3. 秘密漏れ検出（spec.md 6.5節）
      const matchedTerms = findLeak(finalSegments);
      if (matchedTerms.length > 0) {
        appendEvent(
          this.db,
          sessionId,
          'dl_narration_pending',
          {
            aiTurnId,
            segments: finalSegments,
            matchedTerms,
            reason: `秘匿情報に含まれる語句（${matchedTerms.join('、')}）が全体向け描写に含まれました。`,
          },
          loaded.session.host_player_id,
        );
        return;
      }

      // 4. 公開イベント追記
      this.onNarration(
        appendEvent(this.db, sessionId, 'dl_narration', {
          aiTurnId,
          segments: finalSegments,
        }),
      );

      if (checkMissed) requests = await this.findMissedResonance(sessionId, opts, gatePreset);
      if (this.disposed) return;
      for (const decision of requests) {
        this.emitCheckEventsFromGate(loaded.session, decision, loaded.members, loaded.customSkills, aiTurnId);
      }

      // 5. 閾値超過時の自動記憶要約（spec.md 6.4節）
      if (shouldSummarizeMemory(this.db, sessionId, dlPreset.contextLength, aiConfig.summaryThresholdRatio)) {
        this.setStatus(sessionId, { busy: true, stage: 'summary', message: 'これまでのログを要約しています…' });
        await summarizeMemory(this.db, sessionId, summaryPreset, false);
        if (this.disposed) return;
      }
    } catch (err) {
      if (this.disposed) return;
      appendEvent(
        this.db,
        sessionId,
        'host_notice',
        {
          message: `AI-DLの応答生成に失敗しました: ${err instanceof Error ? err.message : '不明なエラー'}`,
        },
        sessionMeta.host_player_id,
      );
    } finally {
      this.setStatus(sessionId, { busy: false });
    }
  }

  async regenerateLastNarration(sessionId: string, directive?: string): Promise<void> {
    if (this.disposed || this.statuses.get(sessionId)?.busy) return;
    const active = getActiveEvents(this.db, sessionId);
    const target = [...active]
      .reverse()
      .find((ev) => (ev.type === 'dl_narration' && ev.payload.isRuleAnswer !== true) || ev.type === 'dl_narration_pending');
    if (target) {
      const aiTurnId = typeof target.payload.aiTurnId === 'string' ? target.payload.aiTurnId : null;
      if (aiTurnId) {
        invalidateEventsByAiTurn(this.db, sessionId, aiTurnId);
      } else {
        this.db.prepare('UPDATE events SET invalidated = 1 WHERE id = ?').run(target.id);
      }
      rebuildSessionState(this.db, sessionId);
      this.onUpdate(sessionId);
    }
    await this.runTurn(sessionId, { skipGate: true, extraDirective: directive });
  }
}
