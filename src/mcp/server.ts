/**
 * DeferGraph MCP server.
 *
 * Opens the local Relate store in-process (no database server) and exposes the
 * dispatch, what-if, MMEL, evidence and decision tools to any MCP client:
 * Claude Code, Claude Desktop, Cursor, or DeferGraph's own agent.
 *
 *   npm run mcp                      # stdio, store at build/store (directory store)
 *   DEFERGRAPH_STORE=... npm run mcp
 *
 * Relate allows one writer per store. Over stdio (main.ts) the server opens the
 * store only on the first tool call, and if the dispatch board app is already
 * running it forwards calls to the app's /mcp endpoint instead, so the two never
 * fight over the store. Only record_decision commits; what-ifs and read-only
 * Cypher run in transactions that are rolled back.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Connection } from "../db.js";
import { callTool, TOOLS, type ToolContext } from "../agent/tools.js";

export const SERVER_NAME = "defergraph";

/** What a tool call returns over MCP. */
export type ToolResult = { isError?: boolean; content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] };
/** Runs one tool call somewhere: in this process, or in the running app. */
export type ToolRunner = (name: string, input: unknown) => Promise<ToolResult>;

/** Run tools in this process against an open store. */
export function localRunner(conn: Connection, ctx: ToolContext): ToolRunner {
  return async (name, input) => {
    try {
      const out = await callTool(conn, name, input, ctx);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(out.json, null, 2) },
          ...(out.images ?? []).map((img) => ({ type: "image" as const, data: img.base64, mimeType: img.mimeType })),
        ],
      };
    } catch (err) {
      return { isError: true, content: [{ type: "text" as const, text: (err as Error).message }] };
    }
  };
}

export function createServer(conn: Connection, ctx: ToolContext): McpServer {
  return createServerWith(localRunner(conn, ctx));
}

export function createServerWith(run: ToolRunner): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: "0.2.0" },
    {
      instructions:
        "DeferGraph answers aircraft dispatch questions from a local graph of the real Boeing 737NG and Airbus A320ceo MMELs, " +
        "a system dependency model, a fictional demo fleet, and connected evidence files. Ground every claim in tool results and cite graph ids. " +
        "Research prototype: never use it to dispatch a real aircraft.",
    },
  );
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: { readOnlyHint: !tool.writes, destructiveHint: false, idempotentHint: !tool.writes, openWorldHint: false },
      },
      async (input: unknown) => {
        try {
          return await run(tool.name, input);
        } catch (err) {
          return { isError: true, content: [{ type: "text" as const, text: (err as Error).message }] };
        }
      },
    );
  }
  return server;
}

