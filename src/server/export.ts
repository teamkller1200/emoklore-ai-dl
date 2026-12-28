import type { CheckResult } from '../rules/index.ts';
import { stripTtsTags } from './ai/parser.ts';
import { applyNarrationEdits, type NarrationSegment, type SessionEventRecord } from './events.ts';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

interface FormattedEntry {
  text: string;
  className?: string;
}

function normalizeChatKind(value: unknown): 'rp' | 'action' | 'secret_to_dl' | 'rule_question' {
  if (value === 'action' || value === 'secret_to_dl' || value === 'rule_question') return value;
  return 'rp';
}

function formatEventEntries(ev: SessionEventRecord): FormattedEntry[] {
  const p = ev.payload;
  const tag = ev.visibleTo ? '[秘密] ' : '';

  if (ev.type === 'dl_narration') {
    const segs = Array.isArray(p.segments) ? (p.segments as NarrationSegment[]) : [];
    return segs.map((s) => ({
      text: s.speaker === 'narration'
        ? `DL: ${stripTtsTags(s.text)}`
        : `${s.speaker.replace(/^npc:/, '')}: ${stripTtsTags(s.text)}`,
    }));
  }
  if (ev.type === 'dl_secret') {
    return [{
      text: `${tag}DL -> ${String(p.targetPlayerName ?? '')}: ${String(p.text ?? '')}`,
      className: 'kind-secret_to_dl',
    }];
  }
  if (ev.type === 'chat') {
    const who = String(p.characterName ?? p.playerName ?? '');
    const kind = normalizeChatKind(p.kind);
    const kindLabel =
      kind === 'action'
        ? '行動宣言'
        : kind === 'secret_to_dl'
          ? 'DLへ秘密'
          : kind === 'rule_question'
            ? 'ルール質問'
            : 'RP';
    return [{
      text: `${tag}${who}（${kindLabel}）: ${String(p.text ?? '')}`,
      className: `kind-${kind}`,
    }];
  }
  if (ev.type === 'check_rolled') {
    const r = p.result as CheckResult | undefined;
    const proxy = p.isProxy ? '（ホスト代理）' : '';
    if (p.kind === 'possession') {
      return [{
        text: `憑依判定 ${String(p.characterName ?? '')} ［${String(p.emotion ?? '')}］${proxy}: ${r?.numDice ?? 0}DM<=${r?.threshold ?? 0} [${(r?.dice ?? []).join(', ')}] -> 成功数${r?.successes ?? 0} ${r?.outcomeLabel ?? ''} 共鳴Lv${String(p.previousResonanceLevel ?? '')}->${String(p.newResonanceLevel ?? '')}`,
      }];
    }
    if (p.kind === 'opposed') {
      return [{
        text: `対抗判定 ${String(p.characterName ?? '')} 〈${String(p.skillName ?? '')}〉${proxy}: ${r?.numDice ?? 0}DM<=${r?.threshold ?? 0} [${(r?.dice ?? []).join(', ')}] -> 成功数${r?.successes ?? 0} ${r?.outcomeLabel ?? ''}${p.opposedOutcome ? ` / ${String(p.opposedOutcome)}` : ''}`,
      }];
    }
    const label = p.kind === 'resonance' ? `共鳴判定［${String(p.emotion ?? '')}］` : `〈${String(p.skillName ?? '')}〉`;
    const howling = p.howling
      ? ` / ハウリング 1D6=${String(p.howlingRoll ?? '')}${p.howlingText ? `「${String(p.howlingText)}」` : ''}`
      : '';
    return [{
      text: `判定 ${String(p.characterName ?? '')} ${label}${proxy}: ${r?.numDice ?? 0}DM<=${r?.threshold ?? 0} [${(r?.dice ?? []).join(', ')}] -> 成功数${r?.successes ?? 0} ${r?.outcomeLabel ?? ''}${howling}`,
    }];
  }
  if (ev.type === 'handout_revealed') {
    return [{ text: `[情報公開] ${String(p.title ?? p.id ?? '')}: ${String(p.text ?? '')}` }];
  }
  if (ev.type === 'dice_rolled') {
    return [{ text: `ダイス ${String(p.characterName ?? '')} ${String(p.formula)}: [${(p.rolls as number[]).join(', ')}] -> ${String(p.total)}` }];
  }
  if (ev.type === 'gauge_changed') {
    return [{ text: `進み具合 ${String(p.name)}: ${String(p.before)} -> ${String(p.after)} / ${String(p.goal)}（${String(p.base)}${p.plusSuccesses ? '+成功数' : ''} [${(p.rolls as number[]).join(', ')}]）` }];
  }
  if (ev.type === 'stat_adjusted') {
    return [{
      text: `数値修正 ${String(p.characterName ?? '')}（${String(p.actorName ?? '')}）: ${JSON.stringify(p.changes ?? {})} / ${String(p.reason ?? '')}`,
    }];
  }
  if (ev.type === 'echo_used') {
    const effect =
      p.effect === 'noise_gate'
        ? `ノイズゲート 1D3=${String(p.roll ?? '')} 共鳴Lv${String(p.previousResonanceLevel ?? '')}->${String(p.newResonanceLevel ?? '')}`
        : p.effect === 'echo'
          ? `エコー（振り直し前の成功数${(p.previousResult as CheckResult | undefined)?.successes ?? 0}）`
          : 'ハーモニー';
    return [{ text: `残響効果 ${String(p.characterName ?? '')}: ${effect}` }];
  }
  if (ev.type === 'echo_gained') {
    return [{ text: `残響獲得 ${String(p.characterName ?? '')}: ${String(p.scenarioName ?? '')}／${String(p.emotion ?? '')}` }];
  }
  if (ev.type === 'stop_signal') {
    return [{ text: `[配慮] ${String(p.message ?? 'ストップが押されました')}` }];
  }
  if (ev.type === 'scene_changed') {
    const who = Array.isArray(p.characterNames) ? `（${p.characterNames.join('、')}）` : '';
    return [{ text: `--- 場面: ${String(p.sceneTitle ?? '')}${who} ---` }];
  }
  return [];
}

export function exportSessionLog(
  title: string,
  events: readonly SessionEventRecord[],
  format: 'txt' | 'html',
  includeSecrets: boolean,
): string {
  const edited = applyNarrationEdits(events);
  const filtered = includeSecrets ? edited : edited.filter((ev) => ev.visibleTo === null);
  const entries = filtered.flatMap((ev) => formatEventEntries(ev));

  if (format === 'txt') {
    return [`# ${title}`, '', ...entries.map((e) => e.text)].join('\n');
  }

  const body = entries
    .map((entry) =>
      entry.className
        ? `<p class="${entry.className}">${escapeHtml(entry.text)}</p>`
        : `<p>${escapeHtml(entry.text)}</p>`,
    )
    .join('\n');
  return [
    '<!doctype html>',
    '<html lang="ja">',
    '<head>',
    '<meta charset="utf-8">',
    `<title>${escapeHtml(title)} - セッションログ</title>`,
    '<style>body{background:#121212;color:#ededed;font-family:"Zen Kaku Gothic New",sans-serif;max-width:820px;margin:0 auto;padding:24px;line-height:1.8}h1{font-family:"Shippori Mincho",serif}p{margin:0 0 10px;border-bottom:1px solid #262626;padding-bottom:8px}.kind-rp{color:#ededed}.kind-action{color:#f3ce84}.kind-rule_question{color:#9cd0ee}.kind-secret_to_dl{color:#e2b6f5}</style>',
    '</head>',
    '<body>',
    `<h1>${escapeHtml(title)}</h1>`,
    body,
    '</body>',
    '</html>',
  ].join('\n');
}
