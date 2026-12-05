/**
 * DeferGraph agent: Claude reasoning over the local graph through the
 * DeferGraph MCP server.
 *
 *   npm run agent -- "Can DG101 to Honolulu go tomorrow?"
 *   npm run agent                     # interactive
 *   npm run agent -- --replay build/agent-transcripts/<file>.jsonl
 *
 * The agent loop runs on this machine: the MCP server opens the Relate store
 * in-process, tools execute locally, and only the conversation is sent to the
 * Claude API. Credentials come from the environment (ANTHROPIC_API_KEY, or an
 * `ant auth login` profile). Every run is saved as a JSONL transcript.
 */
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { ROOT } from "../paths.js";
import { SYSTEM_PROMPT } from "./prompt.js";

const MODEL = "claude-opus-5-5";
const MAX_TOOL_ROUNDS = 30;

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;

type McpContent = { type: string; text?: string; data?: string; mimeType?: string };

/** MCP tool output -> Claude tool_result content, keeping images as images. */
function toToolResultContent(content: McpContent[]): Anthropic.Beta.BetaToolResultBlockParam["content"] {
  const out: Exclude<Anthropic.Beta.BetaToolResultBlockParam["content"], string | undefined> = [];
  for (const c of content) {
    if (c.type === "text" && c.text !== undefined) out.push({ type: "text", text: c.text });
    else if (c.type === "image" && c.data && c.mimeType) {
      out.push({
        type: "image",
        source: { type: "base64", media_type: c.mimeType as "image/png" | "image/jpeg" | "image/webp" | "image/gif", data: c.data },
      });
    }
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
  claude: Anthropic,
  mcp: Client,
  tools: Anthropic.Beta.BetaTool[],
  messages: Anthropic.Beta.BetaMessageParam[],
  transcript: Transcript,
): Promise<void> {
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const response = await claude.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
      cache_control: { type: "ephemeral" },
      system: SYSTEM_PROMPT,
      tools,
      messages,
    });
    // Keep the full content (thinking included) so the next request continues the same reasoning.
    messages.push({ role: "assistant", content: response.content });
    transcript.write({ type: "assistant", stop_reason: response.stop_reason, model: response.model, content: response.content, usage: response.usage });

    for (const block of response.content) {
      if (block.type === "thinking" && block.thinking) console.log(dim(`  (thinking) ${block.thinking.replace(/\s+/g, " ").slice(0, 300)}`));
      if (block.type === "text" && block.text) console.log(`\n${block.text}\n`);
    }

    if (response.stop_reason === "refusal") {
      console.log(`The model declined this request${response.stop_details?.category ? ` (${response.stop_details.category})` : ""}.`);
      return;
    }
    if (response.stop_reason === "max_tokens") {
      console.log("The answer hit the output limit and was cut off.");
      return;
    }
    if (response.stop_reason === "pause_turn") continue;
    if (response.stop_reason !== "tool_use") return;

    const calls = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    const results = await Promise.all(
      calls.map(async (call): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
        printToolCall(call.name, call.input);
        try {
          const res = (await mcp.callTool({ name: call.name, arguments: call.input as Record<string, unknown> })) as {
            content: McpContent[];
            isError?: boolean;
          };
          printToolResult(res.content, !!res.isError);
          transcript.write({ type: "tool", name: call.name, input: call.input, isError: !!res.isError, content: res.content.filter((c) => c.type === "text") });
          return { type: "tool_result", tool_use_id: call.id, content: toToolResultContent(res.content), is_error: !!res.isError };
        } catch (err) {
          const message = (err as Error).message;
          printToolResult([{ type: "text", text: message }], true);
          return { type: "tool_result", tool_use_id: call.id, content: message, is_error: true };
        }
      }),
    );
    // All results for one assistant turn go back in a single user message.
    messages.push({ role: "user", content: results });
  }
  console.log(`Stopped after ${MAX_TOOL_ROUNDS} tool rounds.`);
}

function replay(file: string) {
  for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
    const e = JSON.parse(line) as { type: string; text?: string; name?: string; input?: unknown; content?: McpContent[] | Anthropic.Beta.BetaContentBlock[]; isError?: boolean };
    if (e.type === "user") console.log(bold(`\n> ${e.text}\n`));
    else if (e.type === "assistant") {
      for (const b of (e.content ?? []) as Anthropic.Beta.BetaContentBlock[]) {
        if (b.type === "thinking" && b.thinking) console.log(dim(`  (thinking) ${b.thinking.replace(/\s+/g, " ").slice(0, 300)}`));
        if (b.type === "text" && b.text) console.log(`\n${b.text}\n`);
      }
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
  if (values.today) process.env.DEFERGRAPH_TODAY = values.today;
  const today = process.env.DEFERGRAPH_TODAY ?? new Date().toISOString().slice(0, 10);

  const claude = new Anthropic();
  const mcp = await connectServer();
  const { tools: mcpTools } = await mcp.listTools();
  const tools: Anthropic.Beta.BetaTool[] = mcpTools.map((t) => ({
    name: t.name,
    description: t.description ?? t.title ?? t.name,
    input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
  }));
  const transcript = new Transcript();
  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  console.log(dim(`DeferGraph agent (${MODEL}), ${tools.length} tools, today ${today}. Transcript: ${transcript.path}`));

  const ask = async (question: string) => {
    transcript.write({ type: "user", text: question });
    messages.push({ role: "user", content: `Today is ${today}.\n\n${question}` });
    try {
      await runTurn(claude, mcp, tools, messages, transcript);
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        console.error("No valid Claude credentials. Set ANTHROPIC_API_KEY, or run `ant auth login`.");
      } else if (err instanceof Anthropic.RateLimitError) {
        console.error("Rate limited by the Claude API. Wait a moment and ask again.");
      } else if (err instanceof Anthropic.APIError) {
        console.error(`Claude API error ${err.status}: ${err.message}`);
      } else throw err;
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
