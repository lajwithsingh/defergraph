/**
 * DeferGraph dispatch app.
 *
 *   npm run app            # http://localhost:4173
 *
 * One process owns the Relate store (the single writer) and serves:
 *   - the dispatch board (static files in ./public)
 *   - a JSON API for the board, including rolled-back what-ifs
 *   - the MCP endpoint over HTTP at /mcp, so Claude Code or Claude Desktop can
 *     work on the same live store while the board is open
 * A second process, `relate serve --read-only=live`, follows the store's WAL;
 * the board's live feed reads decisions through it, so a decision an agent
 * records over MCP shows up on the board within moments.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { callTool, defaultContext, READ_ONLY_MESSAGE, ReadOnlyError, type ToolContext } from "../agent/tools.js";
import { openStore, type Connection } from "../db.js";
import { embedQuery, modelAvailable } from "../embeddings.js";
import {
  evaluateDispatch,
  evaluateFlight,
  findMelItems,
  flightCheckDate,
  getEvidence,
  getFlight,
  rehearseChanges,
  type DispatchReport,
  type ProposedDeferral,
} from "../engine.js";
import { followerQuery, relateBin, relateEnv, waitForFollower } from "../live.js";
import { createServer as createMcpServer } from "../mcp/server.js";
import { DEFAULT_STORE, ROOT } from "../paths.js";
import { verdictLabel } from "../report.js";
import { waysToGo } from "../ways.js";
import { forecast } from "../forecast.js";
import { buildCascade, capabilityLabel, describeIds } from "./cascade.js";
import { AIRPORTS, plainSystem } from "./plain.js";
import { buildStoryGraph } from "./storygraph.js";
import { assetNeighbours, brokenList, buildReasons, featuredProof, flightHeadline, focusIds, switchesFor } from "./story.js";

const PUBLIC_DIR = fileURLToPath(new URL("./public", import.meta.url));
const PORT = Number(process.env.PORT ?? 4173);
const FOLLOWER_PORT = Number(process.env.FOLLOWER_PORT ?? 7490);
const STORE = process.env.DEFERGRAPH_STORE ?? DEFAULT_STORE;
const TODAY = process.env.DEFERGRAPH_TODAY ?? "2026-11-29";

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

// ---------- report shaping ----------

function shapeReport(conn: Connection, r: DispatchReport, verdictLabel: string) {
  return {
    aircraftId: r.aircraftId,
    typeId: r.typeId,
    model: r.model,
    asOf: r.asOf,
    verdict: r.verdict,
    plannedCapabilities: r.plannedCapabilities.map((c) => ({ id: c, label: capabilityLabel(c) })),
    lostCapabilities: r.lostCapabilities.map((c) => ({ id: c.id, label: capabilityLabel(c.id) })),
    findings: r.findings.map((f) => ({ level: f.level, code: f.code, message: f.message, paths: f.paths ?? [f.evidence] })),
    openDeferrals: r.openDeferrals,
    inoperative: r.inoperative.map((s) => ({ id: s.id, name: s.name, cause: s.cause.kind, round: s.cause.round })),
    procedures: r.procedures,
    cascade: buildCascade(conn, r, verdictLabel),
  };
}

function openWriteUps(conn: Connection, aircraftId: string, asOf: string) {
  return conn
    .query(
      `MATCH (t:TechLogEntry {status: 'OPEN'})-[:WRITTEN_UP_ON]->(:Aircraft {id: $a})
       WHERE t.reportedOn <= $asOf
       RETURN t.id AS id, t.text AS text, t.reportedBy AS by, t.reportedAt AS at ORDER BY id`,
      { a: aircraftId, asOf },
    )
    .rows.map((r) => ({
      id: str(r.id),
      text: str(r.text),
      by: str(r.by),
      at: str(r.at),
      candidates: findMelItems(conn, { aircraftId, techLogId: str(r.id) }, 3),
    }));
}

function decisionsFor(conn: Connection, subjectId: string) {
  return conn
    .query(
      `MATCH (d:Decision)-[:DECIDES]->({id: $id})
       RETURN d.id AS id, d.verdict AS verdict, d.summary AS summary, d.decidedAt AS at, d.decidedBy AS by ORDER BY id DESC`,
      { id: subjectId },
    )
    .rows;
}

// ---------- API ----------

function fleet(conn: Connection) {
  const aircraft = conn.query("MATCH (a:Aircraft)-[:OF_TYPE]->(t) RETURN a.id AS id, a.model AS model, t.id AS type ORDER BY id").rows;
  return aircraft.map((a) => {
    const id = str(a.id);
    const standard = evaluateDispatch(conn, id, { asOf: TODAY });
    const flights = conn
      .query(
        `MATCH (f:Flight {status: 'PLANNED'})-[:FLOWN_BY]->(:Aircraft {id: $id}) RETURN f.id AS id ORDER BY f.date, id`,
        { id },
      )
      .rows.map((f) => {
        const r = evaluateFlight(conn, str(f.id), { asOf: TODAY });
        return {
          id: r.flight.id,
          number: r.flight.number,
          from: r.flight.from,
          to: r.flight.to,
          fromCity: AIRPORTS[r.flight.from] ?? r.flight.from,
          toCity: AIRPORTS[r.flight.to] ?? r.flight.to,
          date: r.flight.date,
          verdict: r.verdict,
          needs: r.flight.plannedCapabilities.map(capabilityLabel),
        };
      });
    return {
      id,
      model: str(a.model),
      type: str(a.type),
      verdictToday: standard.verdict,
      openDeferrals: standard.openDeferrals.map((d) => ({ id: d.id, title: d.title, ata: d.ata, dueOn: d.dueOn, category: d.category })),
      openWriteUps: openWriteUps(conn, id, TODAY).map(({ id: tl, text }) => ({ id: tl, text })),
      flights,
    };
  });
}

/** The flight as planned, or with onAircraft the same flight on another tail (a swap). */
function flightView(conn: Connection, flightId: string, onAircraft?: string) {
  const r = evaluateFlight(conn, flightId, { asOf: TODAY, ...(onAircraft ? { onAircraft } : {}) });
  const evidence = getEvidence(conn, flightId);
  const headline = flightHeadline(r.flight, TODAY);
  const broken = brokenList(conn, r, r.asOf);
  const neighbours = assetNeighbours(conn, evidence.map((e) => e.assetId));
  const report = shapeReport(conn, r, `${r.flight.number} ${verdictLabel(r.verdict)}`);
  return {
    story: {
      flight: headline,
      verdict: r.verdict,
      broken,
      ...buildReasons(conn, r, headline.needsWord),
      switches: switchesFor(broken),
      proof: featuredProof(evidence, focusIds(r), neighbours),
      graph: buildStoryGraph({
        cascade: report.cascade,
        broken,
        brokenSystem: new Map(broken.map((b) => [b.id, b.system])),
        evidence,
        neighbours,
        verdict: r.verdict,
        flightNumber: r.flight.number,
        needs: r.flight.plannedCapabilities,
      }),
    },
    flight: { ...r.flight, needs: r.flight.plannedCapabilities.map(capabilityLabel) },
    report,
    openWriteUps: openWriteUps(conn, r.flight.aircraftId, r.asOf),
    evidence,
    decisions: decisionsFor(conn, flightId),
  };
}

interface RehearseBody {
  flightId: string;
  repair?: string[];
  rectify?: string[];
  defer?: { melItem: string; unit?: string; techLogId?: string }[];
}

function rehearse(conn: Connection, body: RehearseBody) {
  const flight = getFlight(conn, body.flightId);
  const asOf = flightCheckDate(flight, TODAY);
  const defer: ProposedDeferral[] = (body.defer ?? []).map((d) => ({
    melAta: d.melItem,
    ...(d.unit ? { unit: d.unit } : {}),
    ...(d.techLogId ? { techLogId: d.techLogId } : {}),
    discoveredOn: asOf,
  }));
  const res = rehearseChanges(
    conn,
    flight.aircraftId,
    { defer, close: body.repair ?? [], rectify: body.rectify ?? [] },
    { asOf, plannedCapabilities: flight.plannedCapabilities },
  );
  const after = shapeReport(conn, res.after, `${flight.number} ${verdictLabel(res.after.verdict)} (what-if)`);
  const fixedIds = new Set([...(body.repair ?? []), ...(body.rectify ?? [])]);
  const brokenBefore = brokenList(conn, res.before, asOf);
  const evidence = getEvidence(conn, body.flightId);
  const graph = buildStoryGraph({
    cascade: after.cascade,
    broken: brokenBefore.filter((b) => !fixedIds.has(b.id)),
    brokenSystem: new Map(brokenBefore.map((b) => [b.id, b.system])),
    evidence,
    neighbours: assetNeighbours(conn, evidence.map((e) => e.assetId)),
    verdict: res.after.verdict,
    flightNumber: flight.number,
    needs: flight.plannedCapabilities,
    repaired: brokenBefore.filter((b) => fixedIds.has(b.id)),
  });
  return {
    verdictBefore: res.before.verdict,
    verdictAfter: res.after.verdict,
    restored: [...describeIds(conn, res.restored).values()].map((d) => d.label),
    newlyInoperative: [...describeIds(conn, res.newlyInoperative).values()].map((d) => d.label),
    newlyLostCapabilities: res.newlyLostCapabilities.map(capabilityLabel),
    rolledBack: res.deferralsAfterRollback === res.before.openDeferrals.length,
    story: {
      verdict: res.after.verdict,
      ...buildReasons(conn, res.after, flightHeadline(flight, TODAY).needsWord),
      restoredPlain: res.restored.filter((id) => !id.includes("#")).map((id) => plainSystem(id, id)),
      graph,
    },
    after,
  };
}

// ---------- HTTP plumbing ----------

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function serveFile(req: IncomingMessage, res: ServerResponse, abs: string, mime: string) {
  const size = statSync(abs).size;
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  // Audio and video seek with Range requests.
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, { "Content-Type": mime, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1 });
    createReadStream(abs, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "Content-Type": mime, "Content-Length": size, "Accept-Ranges": "bytes" });
  createReadStream(abs).pipe(res);
}

function serveAsset(conn: Connection, req: IncomingMessage, res: ServerResponse, assetId: string) {
  const row = conn.query("MATCH (a:Asset {id: $id}) RETURN a.path AS path, a.mime AS mime", { id: assetId }).rows[0];
  if (!row) return send(res, 404, { error: `No asset ${assetId}` });
  const abs = resolve(ROOT, str(row.path));
  // Paths come from the graph, but never serve anything outside the project.
  if (!abs.startsWith(resolve(ROOT) + sep) || !existsSync(abs)) return send(res, 404, { error: "file not found" });
  serveFile(req, res, abs, str(row.mime) || "application/octet-stream");
}

// ---------- live feed through the relate follower ----------

interface LiveState {
  source: "relate-follower" | "writer";
  decisions: Record<string, unknown>[];
  openDeferrals: number;
  openWriteUps: number;
}

const LIVE_QUERY_DECISIONS = `MATCH (d:Decision)-[:DECIDES]->(s)
  RETURN d.id AS id, d.verdict AS verdict, d.summary AS summary, d.decidedAt AS at, d.decidedBy AS by, s.id AS subject
  ORDER BY id DESC LIMIT 20`;
const LIVE_QUERY_COUNTS = `MATCH (d:Deferral {status: 'OPEN'}) WITH count(d) AS deferrals
  MATCH (t:TechLogEntry {status: 'OPEN'}) RETURN deferrals, count(t) AS writeUps`;

async function liveSnapshot(conn: Connection, followerUp: boolean, followerPort: number): Promise<LiveState> {
  if (followerUp) {
    try {
      const [decisions, counts] = await Promise.all([
        followerQuery(followerPort, LIVE_QUERY_DECISIONS),
        followerQuery(followerPort, LIVE_QUERY_COUNTS),
      ]);
      return { source: "relate-follower", decisions, openDeferrals: Number(counts[0]?.deferrals ?? 0), openWriteUps: Number(counts[0]?.writeUps ?? 0) };
    } catch {
      // fall through to the writer
    }
  }
  const counts = conn.query(LIVE_QUERY_COUNTS).rows[0];
  return {
    source: "writer",
    decisions: conn.query(LIVE_QUERY_DECISIONS).rows,
    openDeferrals: Number(counts?.deferrals ?? 0),
    openWriteUps: Number(counts?.writeUps ?? 0),
  };
}

// ---------- main ----------

/** Routes that commit a change. A public (read-only) server refuses them; rehearse and ways roll back, so they stay. */
const WRITE_ROUTES = new Set(["/api/decide", "/api/writeup", "/api/close", "/api/rectify"]);

export async function startApp(
  options: { port?: number; follow?: boolean; store?: string; followerPort?: number; public?: boolean } = {},
) {
  const store = options.store ?? STORE;
  const followerPort = options.followerPort ?? FOLLOWER_PORT;
  const isPublic = options.public ?? process.env.DEFERGRAPH_PUBLIC === "1";
  let conn: Connection;
  try {
    ({ conn } = openStore(store));
  } catch (err) {
    throw new Error(
      `Could not open the graph store at ${store} (${(err as Error).message}).\n` +
        "Relate allows one writer per store, so another process probably has it open: an older copy of this app, " +
        "or a DeferGraph MCP server that opened it before the app was running. Close it and start the app again. " +
        "(Once the app is running, the MCP server forwards its tool calls to the app instead.)",
    );
  }
  const ctx: ToolContext = {
    ...defaultContext(ROOT),
    today: () => TODAY,
    ...(modelAvailable() ? { embed: (t: string) => embedQuery(t) } : {}),
    ...(isPublic ? { readOnly: true } : {}),
  };

  let follower: ChildProcess | null = null;
  let followerUp = false;
  if (options.follow !== false) {
    try {
      follower = spawn(relateBin(), ["serve", "-d", store, "--read-only=live", "--http", String(followerPort), "--auth", "none"], {
        stdio: "ignore",
        env: relateEnv(),
      });
      follower.on("error", () => (followerUp = false));
      await waitForFollower(followerPort, 20000);
      followerUp = true;
    } catch {
      followerUp = false;
    }
  }

  const server = createHttpServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    try {
      if (isPublic && req.method === "POST" && WRITE_ROUTES.has(path)) return send(res, 403, { error: READ_ONLY_MESSAGE });
      if (path === "/api/health") {
        return send(res, 200, { ok: true, mode: isPublic ? "public" : "local", today: TODAY, live: followerUp ? "follower" : "writer" });
      }
      if (path === "/mcp") {
        if (req.method !== "POST") return send(res, 405, { error: "POST only (stateless MCP over HTTP)" });
        const body = await readJson(req);
        const mcp = createMcpServer(conn, ctx);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        res.on("close", () => {
          void transport.close();
          void mcp.close();
        });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }
      if (path === "/api/fleet") return send(res, 200, { today: TODAY, fleet: fleet(conn) });
      if (path.startsWith("/api/flight/")) {
        const on = url.searchParams.get("on");
        return send(res, 200, flightView(conn, decodeURIComponent(path.slice("/api/flight/".length)), on || undefined));
      }
      if (path === "/api/forecast") {
        const from = url.searchParams.get("from") ?? TODAY;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return send(res, 400, { error: "from must be YYYY-MM-DD" });
        const days = Math.min(14, Math.max(1, Number(url.searchParams.get("days") ?? 7) || 7));
        return send(res, 200, { from, days, rows: forecast(conn, from, days) });
      }
      if (path.startsWith("/api/ways/")) {
        const flightId = decodeURIComponent(path.slice("/api/ways/".length));
        if (!conn.query("MATCH (f:Flight {id: $id}) RETURN f.id AS id", { id: flightId }).rows.length) {
          return send(res, 404, { error: `Unknown flight ${flightId}` });
        }
        return send(res, 200, waysToGo(conn, flightId, { asOf: TODAY }));
      }
      if (path === "/api/rehearse" && req.method === "POST") return send(res, 200, rehearse(conn, (await readJson(req)) as RehearseBody));
      if (path === "/api/decide" && req.method === "POST") {
        const out = await callTool(conn, "record_decision", await readJson(req), ctx);
        return send(res, 200, out.json);
      }
      if (path === "/api/search") {
        const out = await callTool(conn, "search", { query: url.searchParams.get("q") ?? "", ...(url.searchParams.get("type") ? { aircraftType: url.searchParams.get("type") } : {}) }, ctx);
        return send(res, 200, out.json);
      }
      if (path.startsWith("/api/asset/")) return serveAsset(conn, req, res, decodeURIComponent(path.slice("/api/asset/".length)));
      if (path === "/api/live") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        let last = "";
        const tick = async () => {
          const snap = await liveSnapshot(conn, followerUp, followerPort);
          const json = JSON.stringify(snap);
          if (json !== last) {
            last = json;
            res.write(`data: ${json}\n\n`);
          }
        };
        await tick();
        const timer = setInterval(() => void tick().catch(() => undefined), 700);
        req.on("close", () => clearInterval(timer));
        return;
      }
      // static
      const file = path === "/" ? "index.html" : path.slice(1);
      const abs = resolve(PUBLIC_DIR, file);
      if (abs.startsWith(resolve(PUBLIC_DIR) + sep) && existsSync(abs) && statSync(abs).isFile()) {
        // Photos never change, so let the browser keep them; code and pages stay fresh.
        const cache = extname(abs) === ".webp" ? "public, max-age=86400" : "no-store";
        res.writeHead(200, { "Content-Type": MIME[extname(abs)] ?? "application/octet-stream", "Cache-Control": cache });
        res.end(readFileSync(abs));
        return;
      }
      send(res, 404, { error: "not found" });
    } catch (err) {
      if (!res.headersSent) send(res, err instanceof ReadOnlyError ? 403 : 400, { error: (err as Error).message });
      else res.end();
    }
  });

  await new Promise<void>((ok) => server.listen(options.port ?? PORT, "127.0.0.1", ok));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : (options.port ?? PORT);
  const close = () => {
    follower?.kill();
    server.close();
  };
  return { port, followerUp, close, conn };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const app = await startApp().catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
  console.log(`DeferGraph dispatch board: http://localhost:${app.port}`);
  console.log(`MCP endpoint for agents:   http://localhost:${app.port}/mcp`);
  if (process.env.DEFERGRAPH_PUBLIC === "1") console.log("Public mode: read-only, changes are refused");
  console.log(`Live feed: ${app.followerUp ? `relate serve --read-only=live on port ${FOLLOWER_PORT}` : "writer (relate CLI not found)"}`);
  process.on("SIGINT", () => {
    app.close();
    process.exit(0);
  });
}
