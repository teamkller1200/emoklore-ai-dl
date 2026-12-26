import type { DatabaseSync } from 'node:sqlite';
import {
  calcResonanceDice,
  calcSkillThreshold,
  getSkillCatalog,
  matchEmotion,
  resolveSkillForCheck,
} from '../../rules/index.ts';
import type { Abilities, CharacterSkill, ResonanceEmotions, SkillDef } from '../../rules/index.ts';
import { generateId } from '../auth.ts';
import {
  appendEvent,
  applyNarrationEdits,
  getActiveEvents,
  invalidateEventsByAiTurn,
  rebuildSessionState,
  type NarrationSegment,
} from '../events.ts';
import { requestChatCompletion, type ChatMessage } from './client.ts';
import { runGate, type ValidatedGateDecision } from './gate.ts';
import { listMemories, shouldSummarizeMemory, summarizeMemory } from './memory.ts';
import {
  detectSecretLeak,
  filterPcSegments,
  parseNarrationOutput,
  stripTtsTags,
} from './parser.ts';
import {
  parseSessionAiConfig,
  resolvePresetForPurpose,
} from './presets.ts';
import {
  buildNarrationMessages,
  type PromptContext,
  type PromptMember,
  type PromptMystery,
  type PromptNpc,
} from './prompt.ts';
import type { ScenarioCatalogScene } from '../scenario-catalog.ts';
import { executeNarrationTool, narrationToolDefs, searchRuleData } from './tools.ts';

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
    if (d.check === 'possession') return isNew(`possession:${d.emotion}:${d.target.characterId}`) ? [d] : [];
    if (d.check === 'opposed' && d.a.pc && d.b.pc) {
      return isNew(`opposed:${[d.a.pc.characterId, d.b.pc.characterId].sort().join(':')}`) ? [d] : [];
    }
    return [d];
  });
}

export class AiDlEngine {
  private readonly db: DatabaseSync;
  private readonly onUpdate: (sessionId: string) => void;
  private readonly statuses = new Map<string, AiStatusState>();
  private disposed = false;

  constructor(db: DatabaseSync, onUpdate: (sessionId: string) => void) {
    this.db = db;
    this.onUpdate = onUpdate;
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
    scenes: ScenarioCatalogScene[];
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
      ruleQuestion: opts.ruleQuestion
        ? {
            ...opts.ruleQuestion,
            ruleContext: searchRuleData(opts.ruleQuestion.text, customSkills),
          }
        : undefined,
    };

    // 場面一覧のないシナリオでは、背景画像のファイル名を場面一覧として使う
    const listedScenes = JSON.parse(scenario?.scenes_json || '[]') as ScenarioCatalogScene[];
    const scenes = listedScenes.length > 0
      ? listedScenes
      : Object.keys(JSON.parse(scenario?.backgrounds_json || '{}') as Record<string, string>).map((name) => ({ name }));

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
      scenes,
      secretTexts: [...secretHandouts.map((s) => s.text), ...dlSecretTexts],
    };
  }

  private emitCheckEventsFromGate(
    session: SessionRowForAi,
    decision: ValidatedGateDecision,
    members: readonly PromptMember[],
    customSkills: readonly SkillDef[],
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
          return m ? [m.character?.name ?? m.displayName] : [];
        });
        const decisions: ValidatedGateDecision[] = [];
        for (const target of declarers.length > 0 ? declarers : [undefined]) {
          const gateResult = await runGate(gatePreset, promptCtx, target);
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
        }
        let requested = false;
        for (const decision of dedupeDecisions(decisions)) {
          if (this.emitCheckEventsFromGate(session, decision, members, customSkills)) requested = true;
        }
        if (requested) {
          appendEvent(this.db, sessionId, 'declarations_cleared', { actorPlayerId: 'ai-dl' });
          return;
        }
      }

      // 2. 描写生成（ツール実行ループ最大4回）
      this.setStatus(sessionId, { busy: true, stage: 'narration', message: 'AI-DLが描写を作成しています…' });
      const aiTurnId = generateId();
      const loaded = this.loadContext(sessionId, opts, dlPreset.contextLength);
      const pcNames = loaded.members
        .map((m) => m.character?.name)
        .filter((n): n is string => Boolean(n));

      const callNarration = async (extraReminder?: string): Promise<string> => {
        const ctx = extraReminder
          ? { ...loaded.promptCtx, regenerateReminder: extraReminder }
          : loaded.promptCtx;
        const messages: ChatMessage[] = buildNarrationMessages(ctx);
        let finalContent = '';

        for (let round = 0; round < 4; round++) {
          const res = await requestChatCompletion(dlPreset, {
            messages,
            tools: dlPreset.supportsTools ? narrationToolDefs(loaded.scenes) : undefined,
            toolChoice: dlPreset.supportsTools ? 'auto' : undefined,
            maxTokens: 1200,
            timeoutMs: 60_000,
          });
          if (this.disposed) return '';
          if (res.content.trim()) finalContent = res.content;

          if (!dlPreset.supportsTools || res.toolCalls.length === 0) break;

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
            const out = executeNarrationTool(tc, {
              db: this.db,
              sessionId,
              aiTurnId,
              hostPlayerId: loaded.session.host_player_id,
              members: loaded.members,
              customSkills: loaded.customSkills,
              scenarioBody: loaded.scenarioBody,
              publicHandout: loaded.publicHandout,
              scenes: loaded.scenes,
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

      const specialReply = Boolean(opts.secretReplyTo || opts.ruleQuestion);
      const finalSegments: NarrationSegment[] =
        filtered.kept.length > 0
          ? filtered.kept
          : [{
              speaker: 'narration',
              text: specialReply ? '回答を生成できませんでした。もう一度送信してください。' : 'あたりは静まり返っている。各自の次の行動をどうぞ。',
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

      // 3. 秘密漏れ検出（spec.md 6.5節）。ルール質問の回答はルール数値データだけに基づくため対象外
      if (!opts.ruleQuestion && aiConfig.secretLeakCheck && loaded.secretTexts.length > 0) {
        const publicTexts = [
          loaded.publicHandout,
          loaded.promptCtx.scenarioSummary,
          loaded.promptCtx.title,
        ];
        const matchedTerms = detectSecretLeak(finalSegments, loaded.secretTexts, publicTexts);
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
      }

      // 4. 公開イベント追記
      appendEvent(this.db, sessionId, 'dl_narration', {
        aiTurnId,
        segments: finalSegments,
        ...(opts.ruleQuestion ? { isRuleAnswer: true } : {}),
      });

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
      .find((ev) => ev.type === 'dl_narration' || ev.type === 'dl_narration_pending');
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
