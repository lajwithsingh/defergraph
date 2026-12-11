/**
 * DeferGraph agent: a model (Anthropic, OpenRouter, OpenAI or any OpenAI-compatible
 * endpoint) reasoning over the local graph through the DeferGraph MCP server.
 *
 *   npm run agent -- "Can DG101 to Honolulu go tomorrow?"
 *   npm run agent                     # interactive
 *   npm run agent -- --replay build/agent-transcripts/<file>.jsonl
 *
 * The agent loop runs on this machine: the MCP server opens the Relate store
 * in-process, tools execute locally, and only the conversation is sent to the
 * model API. Credentials come from the environment or .env (ANTHROPIC_API_KEY,
 * OPENROUTER_API_KEY, OPENAI_API_KEY or LLM_API_KEY; see src/llm/index.ts).
 * Every run is saved as a JSONL transcript.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { ROOT } from "../paths.js";
import { createLlm, LlmError, loadDotEnv, type ChatMessage, type LlmClient, type ToolDef, type ToolResultPart } from "../llm/index.js";
import { SYSTEM_PROMPT } from "./prompt.js";

const MAX_TOOL_ROUNDS = 30;

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;

type McpContent = { type: string; text?: string; data?: string; mimeType?: string };

/** MCP tool output -> neutral result parts, keeping images as images. */
function toParts(content: McpContent[]): ToolResultPart[] {
  const out: ToolResultPart[] = [];
  for (const c of content) {
    if (c.type === "text" && c.text !== undefined) out.push({ type: "text", text: c.text });
    else if (c.type === "image" && c.data && c.mimeType) out.push({ type: "image", mimeType: c.mimeType, data: c.data });
  }
  return out.length ? out : [{ type: "text", text: "(no content)" }];
}

class Transcript {
  readonly path: string;
  constructor() {
    const dir = join(ROOT, "build", "agent-transcripts");
    mkdirSync(dir, { recursive: true });
    this.path = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
  }
  write(event: Record<string, unknown>) {
    appendFileSync(this.path, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
  }
}

function printToolCall(name: string, input: unknown) {
  const args = JSON.stringify(input);
  console.log(cyan(`  -> ${name} ${args.length > 160 ? `${args.slice(0, 157)}...` : args}`));
}

function printToolResult(content: McpContent[], isError: boolean) {
  const text = content.find((c) => c.type === "text")?.text ?? "";
  const images = content.filter((c) => c.type === "image").length;
  const first = text.replace(/\s+/g, " ").slice(0, 140);
  console.log(dim(`     ${isError ? "error: " : ""}${first}${text.length > 140 ? "..." : ""}${images ? `  [+${images} image]` : ""}`));
}

async function connectServer(): Promise<Client> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", join(ROOT, "src", "mcp", "main.ts")],
    env,
    cwd: ROOT,
    stderr: "pipe",
  });
  const mcp = new Client({ name: "defergraph-agent", version: "0.2.0" });
  await mcp.connect(transport);
  return mcp;
}

async function runTurn(
  llm: LlmClient,
  mcp: Client,
  tools: ToolDef[],
  messages: ChatMessage[],
  transcript: Transcript,
): Promise<void> {
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const response = await llm.complete({ maxTokens: 16000, reasoning: true, system: SYSTEM_PROMPT, tools, messages });
    // Keep the provider's own content (thinking included) so the next request continues the same reasoning.
    messages.push({ role: "assistant", text: response.text, toolCalls: response.toolCalls, raw: response.raw });
    transcript.write({
      type: "assistant", stop_reason: response.stop, model: response.model, text: response.text,
      toolCalls: response.toolCalls, thinking: response.thinking, usage: response.usage,
    });

    if (response.thinking) console.log(dim(`  (thinking) ${response.thinking.replace(/\s+/g, " ").slice(0, 300)}`));
    if (response.text) console.log(`\n${response.text}\n`);

    if (response.stop === "refusal") {
      console.log("The model declined this request.");
      return;
    }
    if (response.stop === "length") {
      console.log("The answer hit the output limit and was cut off.");
      return;
    }
    if (response.stop !== "tool_use") return;

    const results = await Promise.all(
      response.toolCalls.map(async (call) => {
        printToolCall(call.name, call.input);
        try {
          const res = (await mcp.callTool({ name: call.name, arguments: call.input as Record<string, unknown> })) as {
            content: McpContent[];
            isError?: boolean;
          };
          printToolResult(res.content, !!res.isError);
          transcript.write({ type: "tool", name: call.name, input: call.input, isError: !!res.isError, content: res.content.filter((c) => c.type === "text") });
          return { callId: call.id, parts: toParts(res.content), isError: !!res.isError };
        } catch (err) {
          const message = (err as Error).message;
          printToolResult([{ type: "text", text: message }], true);
          return { callId: call.id, parts: [{ type: "text" as const, text: message }], isError: true };
        }
      }),
    );
    // All results for one assistant turn go back in a single message.
    messages.push({ role: "tool", results });
  }
  console.log(`Stopped after ${MAX_TOOL_ROUNDS} tool rounds.`);
}

function replay(file: string) {
  for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
    const e = JSON.parse(line) as { type: string; text?: string; thinking?: string; name?: string; input?: unknown; content?: McpContent[] | { type: string; text?: string; thinking?: string }[]; isError?: boolean };
    if (e.type === "user") console.log(bold(`\n> ${e.text}\n`));
    else if (e.type === "assistant") {
      // Older transcripts stored Anthropic content blocks; newer ones store text and thinking directly.
      const blocks = Array.isArray(e.content) ? (e.content as { type: string; text?: string; thinking?: string }[]) : [];
      const thinking = e.thinking ?? blocks.find((b) => b.type === "thinking")?.thinking;
      const text = e.text ?? blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      if (thinking) console.log(dim(`  (thinking) ${thinking.replace(/\s+/g, " ").slice(0, 300)}`));
      if (text) console.log(`\n${text}\n`);
    } else if (e.type === "tool") {
      printToolCall(e.name ?? "", e.input);
      printToolResult((e.content ?? []) as McpContent[], !!e.isError);
    }
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { replay: { type: "string" }, today: { type: "string" } },
  });
  if (values.replay) {
    replay(values.replay);
    return;
  }
  loadDotEnv();
  if (values.today) process.env.DEFERGRAPH_TODAY = values.today;
  // The demo data is set up for 2026-11-29, as in the app. Pass --today or DEFERGRAPH_TODAY to change it.
  const today = (process.env.DEFERGRAPH_TODAY ||= "2026-11-29");

  const llm = createLlm();
  const mcp = await connectServer();
  const { tools: mcpTools } = await mcp.listTools();
  const tools: ToolDef[] = mcpTools.map((t) => ({
    name: t.name,
    description: t.description ?? t.title ?? t.name,
    inputSchema: t.inputSchema as Record<string, unknown>,
  }));
  const transcript = new Transcript();
  const messages: ChatMessage[] = [];
  console.log(dim(`DeferGraph agent (${llm.provider}: ${llm.model}), ${tools.length} tools, today ${today}. Transcript: ${transcript.path}`));

  const ask = async (question: string) => {
    transcript.write({ type: "user", text: question });
    messages.push({ role: "user", text: `Today is ${today}.\n\n${question}` });
    try {
      await runTurn(llm, mcp, tools, messages, transcript);
    } catch (err) {
      if (err instanceof LlmError) console.error(err.kind === "auth" ? `${err.message} Check your key in the environment or .env.` : err.message);
      else throw err;
    }
  };

  try {
    if (positionals.length) await ask(positionals.join(" "));
    else {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      for (;;) {
        const q = (await rl.question(bold("\n> "))).trim();
        if (!q || q === "exit" || q === "quit") break;
        await ask(q);
      }
      rl.close();
    }
  } finally {
    await mcp.close();
  }
}

await main();
