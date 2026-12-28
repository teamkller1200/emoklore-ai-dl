import type { LlmRuntimeConfig } from './presets.ts';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ParsedToolCall {
  id: string;
  name: string;
  rawArguments: string;
  args: Record<string, unknown> | null;
}

export interface ChatCompletionResult {
  content: string;
  reasoning: string;
  toolCalls: ParsedToolCall[];
  finishReason: string | null;
  usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
  ttftMs: number | null;
  totalMs: number;
}

export interface ChatCompletionRequest {
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  toolChoice?: 'auto' | 'none' | { type: 'function'; function: { name: string } };
  maxTokens?: number;
  timeoutMs?: number;
  stream?: boolean;
}

function parseArgsJson(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function requestChatCompletion(
  config: LlmRuntimeConfig,
  req: ChatCompletionRequest,
): Promise<ChatCompletionResult> {
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  const body: Record<string, unknown> = {
    ...config.extraBody,
    model: config.model,
    messages: req.messages,
  };

  // 空欄のサンプリング項目は送らない（spec.md 2.1.1節）
  for (const key of ['temperature', 'top_p', 'top_k', 'presence_penalty'] as const) {
    const val = config.sampling[key];
    if (typeof val === 'number' && Number.isFinite(val)) body[key] = val;
  }
  if (typeof req.maxTokens === 'number') body.max_tokens = req.maxTokens;
  if (config.supportsTools && req.tools && req.tools.length > 0) {
    body.tools = req.tools;
    if (req.toolChoice) body.tool_choice = req.toolChoice;
  }

  const useStream = req.stream ?? true;
  if (useStream) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  } else {
    body.stream = false;
  }

  const t0 = performance.now();
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(req.timeoutMs ?? 60_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`LLM HTTP ${res.status}: ${errText.slice(0, 300)}`);
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!useStream || contentType.includes('application/json')) {
    const json = (await res.json()) as {
      usage?: ChatCompletionResult['usage'];
      choices?: Array<{
        finish_reason?: string | null;
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    const totalMs = Math.round(performance.now() - t0);
    const choice = json.choices?.[0];
    const message = choice?.message;
    const rawCalls = message?.tool_calls ?? [];
    return {
      content: message?.content ?? '',
      reasoning: message?.reasoning_content ?? '',
      toolCalls: rawCalls.map((c, idx) => {
        const rawArguments = c.function?.arguments ?? '{}';
        return {
          id: c.id ?? `call_${idx + 1}`,
          name: c.function?.name ?? '',
          rawArguments,
          args: parseArgsJson(rawArguments),
        };
      }),
      finishReason: choice?.finish_reason ?? null,
      usage: json.usage ?? null,
      ttftMs: totalMs,
      totalMs,
    };
  }

  if (!res.body) throw new Error('LLMの応答ストリームが空です');
  const decoder = new TextDecoder();
  let buf = '';
  let content = '';
  let reasoning = '';
  let finishReason: string | null = null;
  let usage: ChatCompletionResult['usage'] = null;
  let firstTokenAt: number | null = null;
  const calls: Array<{ id: string; name: string; arguments: string }> = [];

  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nlIdx: number;
    while ((nlIdx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nlIdx).trim();
      buf = buf.slice(nlIdx + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let parsed: {
        usage?: ChatCompletionResult['usage'];
        choices?: Array<{
          finish_reason?: string | null;
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };
      try {
        parsed = JSON.parse(data) as typeof parsed;
      } catch {
        continue;
      }
      if (parsed.usage) usage = parsed.usage;
      const choice = parsed.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta;
      if (delta) {
        if ((delta.content || delta.tool_calls?.length) && firstTokenAt === null) {
          firstTokenAt = performance.now();
        }
        if (delta.content) content += delta.content;
        if (delta.reasoning_content) reasoning += delta.reasoning_content;
        for (const tc of delta.tool_calls ?? []) {
          const idx = tc.index ?? 0;
          calls[idx] ??= { id: '', name: '', arguments: '' };
          if (tc.id) calls[idx]!.id = tc.id;
          if (tc.function?.name) calls[idx]!.name += tc.function.name;
          if (tc.function?.arguments) calls[idx]!.arguments += tc.function.arguments;
        }
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }
  }

  const totalMs = Math.round(performance.now() - t0);
  return {
    content,
    reasoning,
    toolCalls: calls
      .filter((c): c is { id: string; name: string; arguments: string } => Boolean(c && c.name))
      .map((c, idx) => ({
        id: c.id || `call_${idx + 1}`,
        name: c.name,
        rawArguments: c.arguments,
        args: parseArgsJson(c.arguments),
      })),
    finishReason,
    usage,
    ttftMs: firstTokenAt !== null ? Math.round(firstTokenAt - t0) : null,
    totalMs,
  };
}

export interface ConnectionTestItem {
  ok: boolean;
  skipped?: boolean;
  latencyMs: number;
  detail: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  chat: ConnectionTestItem;
  tools: ConnectionTestItem;
  gate: ConnectionTestItem;
}

export async function testLlmConnection(config: LlmRuntimeConfig): Promise<ConnectionTestResult> {
  // 1. 短い会話
  let chat: ConnectionTestItem;
  try {
    const res = await requestChatCompletion(config, {
      messages: [
        { role: 'system', content: 'あなたは日本語で簡潔に応答するテスト用アシスタントです。' },
        { role: 'user', content: '「接続確認完了」とだけ返してください。' },
      ],
      maxTokens: 64,
      timeoutMs: 20_000,
    });
    const preview = res.content.trim().slice(0, 80);
    chat = {
      ok: preview.length > 0,
      latencyMs: res.totalMs,
      detail: preview ? `応答: ${preview}` : '本文が空でした',
    };
  } catch (err) {
    chat = {
      ok: false,
      latencyMs: 0,
      detail: err instanceof Error ? err.message : '接続失敗',
    };
  }

  // 2. ツール呼び出し
  let tools: ConnectionTestItem;
  if (!config.supportsTools) {
    tools = {
      ok: true,
      skipped: true,
      latencyMs: 0,
      detail: 'supports_tools が無効のためスキップしました',
    };
  } else {
    try {
      const pingTool: ToolDefinition = {
        type: 'function',
        function: {
          name: 'ping_tool',
          description: '接続テスト用のツールです。必ず1回呼んでください。',
          parameters: {
            type: 'object',
            properties: { note: { type: 'string', description: '確認用の文字列' } },
            required: ['note'],
          },
        },
      };
      const res = await requestChatCompletion(config, {
        messages: [
          { role: 'system', content: '指示されたテスト用ツールを必ず呼び出してください。' },
          { role: 'user', content: 'note に "ok" を入れて ping_tool を呼んでください。' },
        ],
        tools: [pingTool],
        toolChoice: 'auto',
        maxTokens: 128,
        timeoutMs: 20_000,
      });
      const call = res.toolCalls.find((c) => c.name === 'ping_tool');
      if (call && call.args) {
        tools = {
          ok: true,
          latencyMs: res.totalMs,
          detail: `ping_tool 呼び出し成功: ${JSON.stringify(call.args)}`,
        };
      } else {
        tools = {
          ok: false,
          latencyMs: res.totalMs,
          detail: `ping_tool が呼ばれませんでした（本文: ${res.content.trim().slice(0, 60)}）`,
        };
      }
    } catch (err) {
      tools = {
        ok: false,
        latencyMs: 0,
        detail: err instanceof Error ? err.message : 'ツールテスト失敗',
      };
    }
  }

  // 3. gate 形式応答
  let gate: ConnectionTestItem;
  try {
    const res = await requestChatCompletion(config, {
      messages: [
        {
          role: 'system',
          content:
            'あなたはTRPGの判定係です。描写は書きません。{"check":"none"} または {"check":"skill","character":"テスト","skills":["＊調査"]} のJSONオブジェクトだけを出力します。',
        },
        {
          role: 'user',
          content: '【DL】明るい廊下に立っている。【テスト】廊下を軽く見回します。\n\n最後のPLの発言についてJSONだけを出力してください。',
        },
      ],
      maxTokens: 128,
      timeoutMs: 20_000,
    });
    const cleaned = res.content.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    let parsed: Record<string, unknown> | null = null;
    try {
      const obj = JSON.parse(cleaned) as unknown;
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsed = obj as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    const validChecks = ['none', 'skill', 'opposed', 'resonance', 'possession', 'dice'];
    const ok = Boolean(parsed && typeof parsed.check === 'string' && validChecks.includes(parsed.check));
    gate = {
      ok,
      latencyMs: res.totalMs,
      detail: ok ? `JSON応答: ${cleaned.slice(0, 80)}` : `JSON形式が不正: ${res.content.trim().slice(0, 80)}`,
    };
  } catch (err) {
    gate = {
      ok: false,
      latencyMs: 0,
      detail: err instanceof Error ? err.message : 'gateテスト失敗',
    };
  }

  return {
    ok: chat.ok && tools.ok && gate.ok,
    chat,
    tools,
    gate,
  };
}
