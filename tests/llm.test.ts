import { afterEach, describe, expect, it, vi } from "vitest";
import { createLlm, LlmError, resolveConfig } from "../src/llm/index.js";
import { parseAnswer } from "../src/bench/methods.js";

afterEach(() => vi.unstubAllGlobals());

describe("provider selection", () => {
  it("returns nothing without a key", () => {
    expect(resolveConfig({})).toBeUndefined();
  });
  it("infers the provider from the key that is set", () => {
    expect(resolveConfig({ ANTHROPIC_API_KEY: "a" })?.provider).toBe("anthropic");
    const or = resolveConfig({ OPENROUTER_API_KEY: "k" });
    expect(or).toMatchObject({ provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/auto" });
    expect(resolveConfig({ OPENAI_API_KEY: "k", LLM_MODEL: "m" })).toMatchObject({ provider: "openai", model: "m" });
  });
  it("lets LLM_PROVIDER, LLM_API_KEY and LLM_MODEL choose explicitly", () => {
    const c = resolveConfig({ LLM_PROVIDER: "openai-compatible", LLM_API_KEY: "k", LLM_BASE_URL: "http://localhost:11434/v1", LLM_MODEL: "llama3" });
    expect(c).toMatchObject({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1", model: "llama3" });
  });
  it("allows a keyless local server and rejects unknown providers", () => {
    expect(resolveConfig({ LLM_PROVIDER: "openai-compatible", LLM_BASE_URL: "http://localhost:1234/v1" })?.provider).toBe("openai-compatible");
    expect(() => resolveConfig({ LLM_PROVIDER: "nope" })).toThrow(LlmError);
  });
  it("needs a model for providers without a default", () => {
    expect(() => createLlm({ env: { OPENAI_API_KEY: "k" } })).toThrow(/LLM_MODEL/);
  });
});

describe("OpenAI-compatible adapter", () => {
  const llm = () => createLlm({ env: { OPENROUTER_API_KEY: "test-key", LLM_MODEL: "vendor/model" } });

  it("sends tools and maps tool calls, usage and cost back", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({
        model: "vendor/model",
        choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "c1", function: { name: "check_flight", arguments: '{"flightId":"DG101"}' } }] } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.002 },
      })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const r = await llm().complete({
      system: "s", maxTokens: 100, forceTool: true, singleTool: true,
      tools: [{ name: "check_flight", description: "d", inputSchema: { type: "object", properties: {} } }],
      messages: [{ role: "user", text: "hi" }],
    });
    expect(r.stop).toBe("tool_use");
    expect(r.toolCalls).toEqual([{ id: "c1", name: "check_flight", input: { flightId: "DG101" } }]);
    expect(r.usage).toEqual({ inputTokens: 10, outputTokens: 5, costUsd: 0.002 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-key");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ model: "vendor/model", tool_choice: "required", parallel_tool_calls: false });
    expect(body.tools[0].function.name).toBe("check_flight");
  });

  it("returns tool results as tool messages and images as a user message", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "done" } }] })));
    vi.stubGlobal("fetch", fetchMock);
    const r = await llm().complete({
      system: "s", maxTokens: 10,
      messages: [
        { role: "user", text: "q" },
        { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "open_asset", input: {} }] },
        { role: "tool", results: [{ callId: "c1", isError: false, parts: [{ type: "text", text: "ok" }, { type: "image", mimeType: "image/png", data: "AAA" }] }] },
      ],
    });
    expect(r).toMatchObject({ stop: "end", text: "done" });
    const sent = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).messages;
    expect(sent.map((m: { role: string }) => m.role)).toEqual(["system", "user", "assistant", "tool", "user"]);
    expect(sent[3].tool_call_id).toBe("c1");
    expect(sent[4].content[1].image_url.url).toBe("data:image/png;base64,AAA");
  });

  it("classifies auth and rate errors without leaking the key", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 })));
    const err = await llm().complete({ system: "s", maxTokens: 1, messages: [{ role: "user", text: "q" }] }).catch((e) => e as LlmError);
    expect(err).toBeInstanceOf(LlmError);
    expect(err).toMatchObject({ kind: "auth", status: 401 });
    expect((err as LlmError).message).not.toContain("test-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 429 })));
    await expect(llm().complete({ system: "s", maxTokens: 1, messages: [{ role: "user", text: "q" }] })).rejects.toMatchObject({ kind: "rate" });
  });
});

describe("parseAnswer", () => {
  it("reads bare JSON and JSON inside prose or a code fence", () => {
    expect(parseAnswer('{"verdict":"GO","reason":"ok"}')).toEqual({ verdict: "GO", reason: "ok" });
    expect(parseAnswer('Here you go:\n```json\n{"verdict":"NO_GO","reason":"a } brace"}\n```')).toEqual({ verdict: "NO_GO", reason: "a } brace" });
  });
  it("rejects answers without a valid verdict", () => {
    expect(parseAnswer("no json")).toBeUndefined();
    expect(parseAnswer('{"verdict":"MAYBE","reason":"x"}')).toBeUndefined();
  });
});
