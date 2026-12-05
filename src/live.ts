/**
 * The live read-only follower: `relate serve --read-only=live` tails the
 * working directory store's WAL and serves Relate's HTTP Query API, so a
 * dispatch board sees every commit (deferrals, decisions) while the MCP
 * server or another process is the single writer.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

/** The relate CLI: RELATE_BIN, the per-user Windows install, or relate on PATH. */
export function relateBin(): string {
  if (process.env.RELATE_BIN) return process.env.RELATE_BIN;
  const local = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs", "relate", "relate.exe") : "";
  if (local && existsSync(local)) return local;
  return "relate";
}

/** Environment for relate processes DeferGraph starts: anonymous usage metrics off. */
export function relateEnv(): NodeJS.ProcessEnv {
  return { ...process.env, DO_NOT_TRACK: "1", RELATE_TELEMETRY: "0" };
}

type Row = Record<string, unknown>;

/** Run one read-only Cypher statement against a follower's HTTP Query API v2. */
export async function followerQuery(port: number, statement: string, parameters: Record<string, unknown> = {}): Promise<Row[]> {
  const res = await fetch(`http://127.0.0.1:${port}/db/neo4j/query/v2`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ statement, parameters }),
  });
  const body = (await res.json()) as { data?: { fields: string[]; values: unknown[][] }; errors?: { message: string }[] };
  if (!res.ok || body.errors?.length) throw new Error(body.errors?.map((e) => e.message).join("; ") || `HTTP ${res.status}`);
  const fields = body.data?.fields ?? [];
  return (body.data?.values ?? []).map((v) => Object.fromEntries(fields.map((f, i) => [f, v[i]])));
}

/** Wait until a follower answers queries. */
export async function waitForFollower(port: number, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    try {
      await followerQuery(port, "RETURN 1 AS ok");
      return;
    } catch (err) {
      last = (err as Error).message;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error(`follower on port ${port} did not answer within ${timeoutMs} ms (${last})`);
}
