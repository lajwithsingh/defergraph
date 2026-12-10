import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { ToolContext } from "../agent/tools.js";
import type { Connection } from "../db.js";
import { createServer, createServerWith, localRunner } from "../mcp/server.js";

interface ClientSession {
  transport: StreamableHTTPServerTransport;
  name: string;
  lastSeenAt: number;
  lastTool?: string;
  streams: number;
}

const IDLE_SESSION_MS = 30 * 60_000;
const RECENT_ACTIVITY_MS = 60_000;

function protocolError(res: ServerResponse, status: number, code: number, message: string) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } }));
}

function sameOrigin(req: IncomingMessage): boolean {
  if (!req.headers.origin) return true; // Desktop clients and CLIs don't send an Origin header.
  return [`http://${req.headers.host}`, `https://${req.headers.host}`].includes(req.headers.origin);
}

export function createMcpHttp(conn: Connection, ctx: ToolContext) {
  const sessions = new Map<string, ClientSession>();
  const run = localRunner(conn, ctx);

  const retireIdle = setInterval(() => {
    const cutoff = Date.now() - IDLE_SESSION_MS;
    for (const session of sessions.values()) {
      if (!session.streams && session.lastSeenAt < cutoff) void session.transport.close();
    }
  }, 60_000).unref();

  async function handle(req: IncomingMessage, res: ServerResponse, body?: unknown) {
    if (!sameOrigin(req)) return protocolError(res, 403, -32000, "Invalid request origin.");
    const id = req.headers["mcp-session-id"];
    if (id !== undefined) {
      const session = typeof id === "string" ? sessions.get(id) : undefined;
      if (!session) return protocolError(res, 404, -32001, "MCP session expired. Reconnect to DeferGraph.");
      session.lastSeenAt = Date.now();
      if (req.method === "GET") {
        session.streams++;
        res.once("close", () => session.streams--);
      }
      return session.transport.handleRequest(req, res, body);
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return protocolError(res, 405, -32000, "Initialize an MCP session with POST first.");
    }

    // Public deployments and clients that send requests without a handshake still use stateless HTTP.
    if (ctx.readOnly || !isInitializeRequest(body)) {
      const mcp = createServer(conn, ctx);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.once("close", () => void mcp.close());
      await mcp.connect(transport);
      return transport.handleRequest(req, res, body);
    }

    if (sessions.size >= 32) return protocolError(res, 503, -32000, "Too many local MCP sessions.");
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => { sessions.set(id, session); },
    });
    const session: ClientSession = {
      transport, name: body.params.clientInfo.name.trim().slice(0, 80) || "MCP client", lastSeenAt: Date.now(), streams: 0,
    };
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    const mcp = createServerWith((name, input) => {
      session.lastTool = name;
      session.lastSeenAt = Date.now();
      return run(name, input);
    });
    await mcp.connect(transport);
    try {
      await transport.handleRequest(req, res, body);
    } finally {
      if (!transport.sessionId) await mcp.close();
    }
  }

  return {
    handle,
    clients() {
      if (ctx.readOnly) return null;
      const now = Date.now();
      return [...sessions.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt)
        .map(({ name, lastSeenAt, lastTool, streams }) => ({
          name, lastSeenAt, lastTool, state: streams ? "connected" : now - lastSeenAt < RECENT_ACTIVITY_MS ? "recent" : "idle",
        }));
    },
    close() {
      clearInterval(retireIdle);
      for (const { transport } of sessions.values()) void transport.close();
      sessions.clear();
    },
  };
}
