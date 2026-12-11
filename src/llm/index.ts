/**
 * Provider-neutral chat client with tool calling.
 *
 * One interface, two wire formats:
 *   - Anthropic Messages API (native SDK)
 *   - OpenAI-compatible Chat Completions (OpenRouter, OpenAI, Groq, Together, Ollama, vLLM, LM Studio, ...)
 *
 * Choose with environment variables (or `.env`, never committed):
 *   LLM_PROVIDER   anthropic | openrouter | openai | openai-compatible. Optional; inferred from the keys below.
 *   LLM_API_KEY    key for the chosen provider. Provider-specific keys also work:
 *                  ANTHROPIC_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY.
 *   LLM_MODEL      model id, for example `claude-opus-5-5` or an OpenRouter slug. Required except for
 *                  anthropic and openrouter, which have defaults.
 *   LLM_BASE_URL   API root for openai-compatible, for example http://localhost:11434/v1.
 */
import Anthropic from "@anthropic-ai/sdk";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../paths.js";

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}
export type ToolResultPart = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };
export type ChatMessage =
  | { role: "user"; text: string }
  | { role: "assistant"; text: string; toolCalls: ToolCall[]; raw?: unknown }
  | { role: "tool"; results: { callId: string; parts: ToolResultPart[]; isError: boolean }[] };

export interface CompleteRequest {
  system: string;
  messages: ChatMessage[];
  tools?: ToolDef[];
  /** Require a tool call this turn. */
  forceTool?: boolean;
  /** At most one tool call per turn. */
  singleTool?: boolean;
  /** Ask for extended reasoning where the provider supports it. */
  reasoning?: boolean;
  maxTokens: number;
  signal?: AbortSignal;
}
export interface CompleteResponse {
  text: string;
  toolCalls: ToolCall[];
  stop: "end" | "tool_use" | "length" | "refusal" | "other";
  model: string;
  usage: { inputTokens: number; outputTokens: number; costUsd?: number };
  thinking?: string;
  /** Provider-native assistant content, passed back on the next request. */
  raw?: unknown;
}
export interface LlmClient {
  readonly provider: ProviderId;
  readonly model: string;
  complete(req: CompleteRequest): Promise<CompleteResponse>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly kind: "config" | "auth" | "rate" | "api" | "network",
    readonly status?: number,
  ) {
    super(message);
  }
}

export type ProviderId = "anthropic" | "openrouter" | "openai" | "openai-compatible";
interface ProviderConfig {
  provider: ProviderId;
  apiKey: string;
  model: string;
  baseUrl?: string;
}

const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
const OPENROUTER_URL = "https://openrouter.ai/api/v1";
const OPENAI_URL = "https://api.openai.com/v1";
type Env = Record<string, string | undefined>;

let dotenvLoaded = false;
/** Reads `.env` next to package.json once; real environment variables win. */
export function loadDotEnv(): void {
  if (dotenvLoaded) return;
  dotenvLoaded = true;
  const file = join(ROOT, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

/** Which provider the environment selects, or undefined when no key is set. */
export function resolveConfig(env: Env = process.env, modelOverride?: string): ProviderConfig | undefined {
  const explicit = env.LLM_PROVIDER?.trim().toLowerCase();
  const pick = (provider: ProviderId): ProviderConfig | undefined => {
    const specific =
      provider === "anthropic" ? env.ANTHROPIC_API_KEY
      : provider === "openrouter" ? env.OPENROUTER_API_KEY
      : provider === "openai" ? env.OPENAI_API_KEY
      : undefined;
    const apiKey = (env.LLM_API_KEY || specific)?.trim();
    // Local OpenAI-compatible servers often need no key.
    if (!apiKey && !(provider === "openai-compatible" && env.LLM_BASE_URL)) return undefined;
    const model = (modelOverride || env.LLM_MODEL)?.trim()
      || (provider === "anthropic" ? DEFAULT_ANTHROPIC_MODEL : provider === "openrouter" ? "openrouter/auto" : "");
    const baseUrl = provider === "openrouter" ? OPENROUTER_URL : provider === "openai" ? OPENAI_URL : env.LLM_BASE_URL?.trim();
    return { provider, apiKey: apiKey ?? "", model, baseUrl: env.LLM_BASE_URL?.trim() && provider !== "anthropic" ? env.LLM_BASE_URL.trim() : baseUrl };
  };
  if (explicit) {
    if (!["anthropic", "openrouter", "openai", "openai-compatible"].includes(explicit)) {
      throw new LlmError(`LLM_PROVIDER must be anthropic, openrouter, openai or openai-compatible, not "${explicit}".`, "config");
    }
    return pick(explicit as ProviderId);
  }
  return pick("anthropic") ?? pick("openrouter") ?? pick("openai") ?? (env.LLM_BASE_URL ? pick("openai-compatible") : undefined);
}

export function llmConfigured(): boolean {
  loadDotEnv();
  try {
    return resolveConfig() !== undefined;
  } catch {
    return false;
  }
}

/** One line for health output and logs. Never includes the key. */
export function describeLlm(): string {
  loadDotEnv();
  try {
    const c = resolveConfig();
    return c ? `${c.provider}${c.model ? ` (${c.model})` : ""}` : "none (set ANTHROPIC_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY or LLM_API_KEY; optional)";
  } catch (err) {
    return (err as Error).message;
  }
}

export const NO_KEY_MESSAGE =
  "No model key found. Set ANTHROPIC_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY or LLM_API_KEY (plus LLM_MODEL and LLM_BASE_URL for other providers), in your environment or in .env.";

export function createLlm(options: { model?: string; timeoutMs?: number; env?: Env } = {}): LlmClient {
  if (!options.env) loadDotEnv();
  const config = resolveConfig(options.env ?? process.env, options.model);
  if (!config) throw new LlmError(NO_KEY_MESSAGE, "config");
  if (!config.model) throw new LlmError(`Set LLM_MODEL for provider ${config.provider}.`, "config");
  if (config.provider === "anthropic") return new AnthropicClient(config, options.timeoutMs);
  if (!config.baseUrl) throw new LlmError("Set LLM_BASE_URL for provider openai-compatible.", "config");
  return new OpenAiCompatibleClient(config, options.timeoutMs);
}

// ---------- Anthropic ----------

class AnthropicClient implements LlmClient {
  readonly provider = "anthropic" as const;
  readonly model: string;
  private readonly sdk: Anthropic;
  constructor(config: ProviderConfig, timeoutMs?: number) {
    this.model = config.model;
    this.sdk = new Anthropic({ apiKey: config.apiKey, ...(timeoutMs ? { timeout: timeoutMs, maxRetries: 0 } : {}) });
  }

  async complete(req: CompleteRequest): Promise<CompleteResponse> {
    const messages: Anthropic.Beta.BetaMessageParam[] = req.messages.map((m) => {
      if (m.role === "user") return { role: "user", content: m.text };
      if (m.role === "assistant") {
        if (m.raw) return { role: "assistant", content: m.raw as Anthropic.Beta.BetaContentBlockParam[] };
        return {
          role: "assistant",
          content: [
            ...(m.text ? [{ type: "text" as const, text: m.text }] : []),
            ...m.toolCalls.map((c) => ({ type: "tool_use" as const, id: c.id, name: c.name, input: c.input as Record<string, unknown> })),
          ],
        };
      }
      return {
        role: "user",
        content: m.results.map((r): Anthropic.Beta.BetaToolResultBlockParam => ({
          type: "tool_result",
          tool_use_id: r.callId,
          is_error: r.isError,
          content: r.parts.map((p) =>
            p.type === "text"
              ? { type: "text" as const, text: p.text }
              : { type: "image" as const, source: { type: "base64" as const, media_type: p.mimeType as "image/png" | "image/jpeg" | "image/webp" | "image/gif", data: p.data } },
          ),
        })),
      };
    });
    try {
      const response = await this.sdk.beta.messages.create(
        {
          model: this.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages,
          ...(req.tools?.length
            ? {
                tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema })),
                ...(req.forceTool || req.singleTool
                  ? { tool_choice: { type: req.forceTool ? ("any" as const) : ("auto" as const), disable_parallel_tool_use: true } }
                  : {}),
              }
            : {}),
          ...(req.reasoning
            ? {
                betas: ["server-side-fallback-2026-07-01"],
                fallbacks: "default" as const,
                thinking: { type: "adaptive" as const, display: "summarized" as const },
                output_config: { effort: "high" as const },
                cache_control: { type: "ephemeral" as const },
              }
            : {}),
        },
        req.signal ? { signal: req.signal } : undefined,
      );
      const toolCalls = response.content
        .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use")
        .map((b) => ({ id: b.id, name: b.name, input: b.input }));
      const stop =
        response.stop_reason === "tool_use" ? "tool_use"
        : response.stop_reason === "max_tokens" ? "length"
        : response.stop_reason === "refusal" ? "refusal"
        : response.stop_reason === "end_turn" || response.stop_reason === "stop_sequence" ? "end"
        : "other";
      const u = response.usage;
      return {
        text: response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n"),
        toolCalls,
        stop,
        model: response.model,
        usage: {
          inputTokens: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          outputTokens: u.output_tokens,
        },
        thinking: response.content.flatMap((b) => (b.type === "thinking" && b.thinking ? [b.thinking] : [])).join("\n") || undefined,
        raw: response.content,
      };
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw new LlmError("Anthropic rejected the API key.", "auth", err.status);
      if (err instanceof Anthropic.RateLimitError) throw new LlmError("Rate limited by the Anthropic API.", "rate", err.status);
      if (err instanceof Anthropic.APIError) throw new LlmError(`Anthropic API error ${err.status}: ${err.message}`, "api", err.status);
      throw err;
    }
  }
}

// ---------- OpenAI-compatible ----------

type OaMessage = Record<string, unknown>;

class OpenAiCompatibleClient implements LlmClient {
  readonly model: string;
  readonly provider: ProviderId;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  constructor(config: ProviderConfig, timeoutMs = 120_000) {
    this.provider = config.provider;
    this.model = config.model;
    this.baseUrl = (config.baseUrl ?? "").replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.timeoutMs = timeoutMs;
  }

  private toWire(req: CompleteRequest): OaMessage[] {
    const out: OaMessage[] = [{ role: "system", content: req.system }];
    for (const m of req.messages) {
      if (m.role === "user") out.push({ role: "user", content: m.text });
      else if (m.role === "assistant") {
        out.push({
          role: "assistant",
          content: m.text || null,
          ...(m.toolCalls.length
            ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })) }
            : {}),
        });
      } else {
        const images: OaMessage[] = [];
        for (const r of m.results) {
          const text = r.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
          const imageCount = r.parts.filter((p) => p.type === "image").length;
          out.push({ role: "tool", tool_call_id: r.callId, content: `${r.isError ? "ERROR: " : ""}${text || "(no content)"}${imageCount ? `\n[${imageCount} image attached in the next message]` : ""}` });
          for (const p of r.parts) if (p.type === "image") images.push({ type: "image_url", image_url: { url: `data:${p.mimeType};base64,${p.data}` } });
        }
        // Tool messages carry text only in this format, so images follow as a user message.
        if (images.length) out.push({ role: "user", content: [{ type: "text", text: "Images from the tool results above." }, ...images] });
      }
    }
    return out;
  }

  async complete(req: CompleteRequest): Promise<CompleteResponse> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: this.toWire(req),
      max_tokens: req.maxTokens,
      ...(req.tools?.length
        ? {
            tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
            tool_choice: req.forceTool ? "required" : "auto",
            ...(req.singleTool ? { parallel_tool_calls: false } : {}),
          }
        : {}),
      ...(this.provider === "openrouter" ? { usage: { include: true } } : {}),
    };
    const signal = req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
          ...(this.provider === "openrouter" ? { "x-title": "DeferGraph" } : {}),
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      throw new LlmError(`Could not reach ${this.baseUrl}: ${(err as Error).message}`, "network");
    }
    const raw = await res.text();
    if (!res.ok) {
      const detail = (() => {
        try {
          const j = JSON.parse(raw) as { error?: { message?: string } | string };
          return typeof j.error === "string" ? j.error : j.error?.message ?? raw;
        } catch {
          return raw;
        }
      })().slice(0, 300);
      if (res.status === 401 || res.status === 403) throw new LlmError(`${this.provider} rejected the API key (${res.status}).`, "auth", res.status);
      if (res.status === 429) throw new LlmError(`Rate limited by ${this.provider}.`, "rate", res.status);
      throw new LlmError(`${this.provider} API error ${res.status}: ${detail}`, "api", res.status);
    }
    let json: {
      model?: string;
      choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null; reasoning?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
      error?: { message?: string };
    };
    try {
      json = JSON.parse(raw);
    } catch {
      throw new LlmError(`${this.provider} returned a response that is not JSON.`, "api", res.status);
    }
    const choice = json.choices?.[0];
    if (!choice?.message) throw new LlmError(`${this.provider} returned no answer${json.error?.message ? `: ${json.error.message}` : ""}.`, "api", res.status);
    const toolCalls: ToolCall[] = (choice.message.tool_calls ?? []).map((c) => {
      let input: unknown = {};
      try {
        input = c.function.arguments ? JSON.parse(c.function.arguments) : {};
      } catch {
        input = { __unparsed: c.function.arguments };
      }
      return { id: c.id, name: c.function.name, input };
    });
    const finish = choice.finish_reason;
    const stop: CompleteResponse["stop"] =
      toolCalls.length ? "tool_use"
      : finish === "length" ? "length"
      : finish === "content_filter" || choice.message.refusal ? "refusal"
      : finish === "stop" || finish === undefined || finish === null ? "end"
      : "other";
    return {
      text: choice.message.content ?? "",
      toolCalls,
      stop,
      model: json.model ?? this.model,
      usage: {
        inputTokens: json.usage?.prompt_tokens ?? 0,
        outputTokens: json.usage?.completion_tokens ?? 0,
        ...(typeof json.usage?.cost === "number" ? { costUsd: json.usage.cost } : {}),
      },
      thinking: choice.message.reasoning ?? undefined,
    };
  }
}
