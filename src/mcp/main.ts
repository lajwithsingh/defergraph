/**
 * Entry point: run the DeferGraph MCP server over stdio. See server.ts.
 *
 * Relate allows one writer per store, and the dispatch board app is a writer
 * too. So this server touches nothing at start-up. On the first tool call it
 * looks for the app: if the app is running, calls go to the app's /mcp endpoint
 * (decisions then show up on the board live); otherwise it opens the store
 * itself. If the app stops while calls are forwarded, the next call picks again.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { defaultContext } from "../agent/tools.js";
import { openStore } from "../db.js";
import { embedQuery, modelAvailable } from "../embeddings.js";
import { DEFAULT_STORE, ROOT } from "../paths.js";
import { createServerWith, localRunner, type ToolResult, type ToolRunner } from "./server.js";

const store = process.env.DEFERGRAPH_STORE ?? DEFAULT_STORE;
const appUrl = (process.env.DEFERGRAPH_APP_URL ?? `http://localhost:${process.env.PORT ?? 4173}`).replace(/\/$/, "");

async function appRunning(): Promise<boolean> {
  try {
    const res = await fetch(`${appUrl}/api/fleet`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function remoteRunner(): Promise<ToolRunner> {
  const identity = mcp.server.getClientVersion();
  const client = new Client(identity ?? { name: "defergraph-stdio-bridge", version: "0.2.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${appUrl}/mcp`)));
  return async (name, input) => (await client.callTool({ name, arguments: input as Record<string, unknown> })) as ToolResult;
}

function openLocal(): ToolRunner {
  const { conn } = openStore(store);
  // Meaning search only when the model is already on disk: the server never downloads anything.
  const meaning = modelAvailable();
  const ctx = { ...defaultContext(process.env.DEFERGRAPH_ROOT ?? ROOT), ...(meaning ? { embed: (t: string) => embedQuery(t) } : {}) };
  console.error(`defergraph: opened store ${store} (search: ${meaning ? "words + meaning" : "words only"})`);
  return localRunner(conn, ctx);
}

let backend: Promise<{ run: ToolRunner; remote: boolean }> | undefined;

async function pick(): Promise<{ run: ToolRunner; remote: boolean }> {
  if (await appRunning()) {
    console.error(`defergraph: the dispatch board is running, forwarding tool calls to ${appUrl}/mcp`);
    return { run: await remoteRunner(), remote: true };
  }
  try {
    return { run: openLocal(), remote: false };
  } catch (err) {
    throw new Error(
      `Could not open the DeferGraph store (${(err as Error).message}). Another process is probably using it: ` +
        `start the dispatch board (npm run app) and these tools will use it, or close the other process.`,
    );
  }
}

const run: ToolRunner = async (name, input) => {
  backend ??= pick();
  let current;
  try {
    current = await backend;
  } catch (err) {
    backend = undefined; // try again on the next call
    throw err;
  }
  try {
    return await current.run(name, input);
  } catch (err) {
    if (!current.remote) throw err;
    // The app went away: choose again (app back up, or open the store here) and retry once.
    backend = undefined;
    backend = pick();
    return (await backend).run(name, input);
  }
};

const mcp = createServerWith(run);
await mcp.connect(new StdioServerTransport());
// stdout carries the protocol; diagnostics go to stderr.
console.error(`defergraph MCP server ready (store ${store}, opened on first use; app ${appUrl})`);
