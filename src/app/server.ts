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
import { callTool, defaultContext, READ_ONLY_MESSAGE, ReadOnlyError, type ToolContext } from "../agent/tools.js";
import { AskScope, askDispatch } from "../agent/dispatch.js";
import { describeLlm, llmConfigured } from "../llm/index.js";
import { findAsset, resolveAssetFile } from "../asset-file.js";
import { z } from "zod";
import { rowText as str, openStore, type Connection } from "../db.js";
import { embedQuery, modelAvailable } from "../embeddings.js";
import {
  evaluateDispatch,
  evaluateFlight,
  evaluateFlightInfo,
  findMelItems,
  flightCheckDate,
  getEvidence,
  getRouteView,
  getFlight,
  listAircraft,
  listOpenWriteUps,
  listPlannedFlights,
  rehearseChanges,
  rehearsalChanges,
  type DispatchReport,
  type RehearsalRequest,
} from "../engine.js";
import { followerQuery, relateBin, relateEnv, waitForFollower } from "../live.js";
import { DEFAULT_STORE, ROOT } from "../paths.js";
import { verdictLabel } from "../report.js";
import { aircraftDefects, filterSchedule, fleetSchedule, swapOptions } from "../schedule.js";
import { waysToGo } from "../ways.js";
import { compareRecovery, inspectRecovery, previewRecovery, recoveryPlanSnapshot } from "../recovery.js";
import { forecast } from "../forecast.js";
import { buildCascade, capabilityLabel, describeIds } from "./cascade.js";
import { createMcpHttp } from "./mcp-http.js";
import { AIRPORTS, plainSystem } from "./plain.js";
import { recoveryHandoff } from "./recovery-handoff.js";
import { buildStoryGraph } from "./storygraph.js";
import { assetNeighbours, brokenList, buildReasons, featuredProof, flightHeadline, focusIds, switchesFor } from "./story.js";

const PUBLIC_DIR = fileURLToPath(new URL("./public", import.meta.url));
const PORT = Number(process.env.PORT ?? 4173);
const FOLLOWER_PORT = Number(process.env.FOLLOWER_PORT ?? 7490);
const STORE = process.env.DEFERGRAPH_STORE ?? DEFAULT_STORE;
const TODAY = process.env.DEFERGRAPH_TODAY ?? "2026-11-29";
/** 127.0.0.1 by default; the Docker image sets HOST=0.0.0.0 so the port can be published. */
const HOST = process.env.HOST ?? "127.0.0.1";
const VERSION = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;

/** A city name for an airport code: the short list in plain.ts, then the Airport node from OurAirports. */
function cityOf(conn: Connection, icao: string): string {
  if (AIRPORTS[icao]) return AIRPORTS[icao];
  const row = conn.query("MATCH (a:Airport {id: $id}) RETURN a.city AS city", { id: icao }).rows[0];
  return row?.city ? String(row.city) : icao;
}

/** The schedule takes a couple of seconds to check; keep it until a decision or deferral changes. */
const scheduleCache = new Map<string, { version: string; rows: ReturnType<typeof fleetSchedule> }>();
function cachedSchedule(conn: Connection, from: string, days: number) {
  const version = JSON.stringify(
    conn.query(
      `MATCH (d:Deferral) WITH count(d) AS defs, sum(CASE WHEN d.status = 'OPEN' THEN 1 ELSE 0 END) AS open
       OPTIONAL MATCH (x:Decision) WITH defs, open, count(x) AS decisions
       OPTIONAL MATCH (t:TechLogEntry {status: 'OPEN'}) RETURN defs, open, decisions, count(t) AS writeUps`,
    ).rows[0] ?? {},
  );
  const key = `${from}|${days}`;
  const hit = scheduleCache.get(key);
  if (hit && hit.version === version) return hit.rows;
  const rows = fleetSchedule(conn, from, days, TODAY);
  scheduleCache.set(key, { version, rows });
  return rows;
}

/** What a judge or a load balancer needs to know: is it up, what data is loaded, what is optional. */
function health(conn: Connection, store: string, followerUp: boolean, followerPort: number) {
  const counts = Object.fromEntries(
    conn
      .query("MATCH (n) RETURN labels(n)[0] AS label, count(*) AS n ORDER BY label")
      .rows.map((r) => [String(r.label), Number(r.n)]),
  );
  const sources = conn
    .query("MATCH (s:Source) RETURN s.id AS id, s.title AS title, s.revision AS revision ORDER BY id")
    .rows.map((r) => ({ id: str(r.id), title: str(r.title), revision: str(r.revision) }));
  return {
    ok: true,
    version: VERSION,
    today: TODAY,
    store,
    liveFollower: followerUp ? { up: true, port: followerPort } : { up: false, note: "relate CLI not found or not started; the board reads the writer directly" },
    meaningSearch: modelAvailable() ? "on (local embedding model)" : "off (keyword search only; run npm run build:graph once online to fetch the model)",
    assistant: llmConfigured() ? `model key set: ${describeLlm()}` : "no model key (optional; everything else works without it)",
    counts,
    sources,
  };
}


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

function decisionsFor(conn: Connection, subjectId: string) {
  return conn
    .query(
      `MATCH (d:Decision)-[:DECIDES]->({id: $id})
       RETURN d.id AS id, d.verdict AS verdict, d.summary AS summary, d.decidedAt AS at, d.decidedBy AS by,
              COLLECT {
                MATCH (d)-[:CITES]->(n)
                RETURN { id: n.id, label: labels(n)[0], title: coalesce(n.title, n.name, n.number),
                         item: n.ata, aircraftType: n.typeId, kind: n.kind }
                ORDER BY n.id
              } AS citations
       ORDER BY id DESC`,
      { id: subjectId },
    )
    .rows;
}

// ---------- API ----------

function fleet(conn: Connection) {
  return listAircraft(conn).map(({ id, model, typeId }) => {
    const standard = evaluateDispatch(conn, id, { asOf: TODAY });
    const flights = listPlannedFlights(conn, id).map((flight) => {
      const { verdict } = evaluateFlightInfo(conn, flight, { asOf: TODAY });
      const { id, number, from, to, date, plannedCapabilities } = flight;
      return {
        id, number, from, to, date, verdict,
        fromCity: cityOf(conn, from),
        toCity: cityOf(conn, to),
        needs: plannedCapabilities.map(capabilityLabel),
      };
    });
    return {
      id,
      model,
      type: typeId,
      verdictToday: standard.verdict,
      openDeferrals: standard.openDeferrals.map((d) => ({ id: d.id, title: d.title, ata: d.ata, dueOn: d.dueOn, category: d.category })),
      openWriteUps: listOpenWriteUps(conn, id, TODAY).map(({ id, text }) => ({ id, text })),
      flights,
    };
  });
}

/** The flight as planned, or with onAircraft the same flight on another tail (a swap). */
function flightView(conn: Connection, flightId: string, onAircraft?: string) {
  const r = evaluateFlight(conn, flightId, { asOf: TODAY, ...(onAircraft ? { onAircraft } : {}) });
  const evidence = getEvidence(conn, flightId);
  const headline = flightHeadline(r.flight, TODAY);
  const writeUps = listOpenWriteUps(conn, r.flight.aircraftId, r.asOf);
  const broken = brokenList(r, r.aircraftId === r.flight.aircraftId ? writeUps : listOpenWriteUps(conn, r.aircraftId, r.asOf));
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
    route: getRouteView(conn, flightId),
    report,
    openWriteUps: writeUps.map(({ id, text, by, at }) => ({
      id, text, by, at,
      candidates: findMelItems(conn, { aircraftId: r.flight.aircraftId, techLogId: id }, 3),
    })),
    evidence,
    decisions: decisionsFor(conn, flightId),
  };
}

interface RehearseBody extends RehearsalRequest {
  flightId: string;
}

const AssistantQuestion = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("verdict") }).strict(),
  z.object({ kind: z.literal("recovery") }).strict(),
  z.object({ kind: z.literal("blocked_flights") }).strict(),
  z.object({ kind: z.literal("fleet_impact") }).strict(),
  z.strictObject({
    kind: z.literal("question"), question: z.string().trim().min(1).max(1000),
    history: z.array(z.strictObject({ question: z.string().max(1000), answer: z.string().max(3000) })).max(4).default([]),
  }),
]);
const AssistantRequest = z.strictObject({ scope: AskScope, request: AssistantQuestion });

function assistantReferences(view: ReturnType<typeof flightView>, answer: string, guided: boolean) {
  const involved = new Set(view.report.findings.filter((finding) => finding.level === "NO_GO" || finding.level === "HOLD")
    .flatMap((finding) => finding.paths.flat()));
  const nodes = view.story.graph.nodes.filter((node) => [node.id, ...node.members].some((id) =>
    guided ? involved.has(id) : answer.includes(id)
  )).slice(0, 8);
  const fileIds = new Set(nodes.flatMap((node) => node.evidence.map((file) => file.assetId)));
  return {
    nodes: nodes.map(({ id, title }) => ({ id, title })),
    files: view.evidence.filter((file) => fileIds.has(file.assetId) || (!guided && answer.includes(file.assetId)))
      .slice(0, 8).map(({ assetId, title }) => ({ assetId, title })),
  };
}

function recoveryAnswer(conn: Connection, flightId: string): string {
  const comparison = compareRecovery(conn, flightId, TODAY);
  const recommended = comparison.recommendations.schedule;
  const ranked = [...comparison.plans].sort((a, b) =>
    Number(b.id === recommended) - Number(a.id === recommended) || b.counts.GO - a.counts.GO
  );
  const lines = ranked.map((plan) => {
    const affected = plan.flights.filter((leg) => plan.newlyBlocked.includes(leg.id)).map((leg) => leg.number);
    return `${plan.plain} ${plan.counts.GO} of ${comparison.baseline.length} flights can go. ${affected.length} newly blocked${affected.length ? ` (${affected.join(", ")})` : ""}.`;
  });
  if (recommended === "repair:") lines.unshift("The scheduled plan best meets the recovery objective.");
  return lines.length ? lines.join("\n\n") : "No recovery plans are available for this flight.";
}

type AssistantFlight = { id: string; number: string; aircraftId: string };
function assistantLink(flight: AssistantFlight, tab: "why" | "recovery", title: string) {
  return { flightId: flight.id, aircraftId: flight.aircraftId, tab, title };
}

function scheduleAnswer(conn: Connection, scope: Exclude<z.infer<typeof AskScope>, { kind: "flight" }>) {
  const rows = filterSchedule(cachedSchedule(conn, scope.from, scope.days), scope);
  const blockedByTail = rows.map((row) => ({ aircraftId: row.aircraftId, blocked: row.legs.filter((leg) => leg.verdict === "NO_GO") }));
  const blocked = blockedByTail.flatMap((row) => row.blocked).sort((a, b) => a.departs.localeCompare(b.departs));
  const holds = rows.flatMap((row) => row.legs).filter((leg) => leg.verdict === "HOLD");
  const end = new Date(Date.parse(`${scope.from}T00:00:00Z`) + (scope.days - 1) * 86_400_000).toISOString().slice(0, 10);
  const window = scope.from === end ? scope.from : `${scope.from} to ${end}`;
  const description = scope.kind === "fleet" && scope.aircraftId ? ` on ${scope.aircraftId}` : "";
  const summary = `${blocked.length} ${blocked.length === 1 ? "flight" : "flights"}${description} can't go, and ${holds.length} ${holds.length === 1 ? "is" : "are"} on hold (${window}, UTC).`;
  const lines = scope.kind === "flights"
    ? blocked.map((leg) => `${leg.number} (${leg.date}) · ${leg.from} → ${leg.to} · ${leg.aircraftId}`)
    : blockedByTail.filter((row) => row.blocked.length).sort((a, b) => b.blocked.length - a.blocked.length || a.aircraftId.localeCompare(b.aircraftId))
      .map((row) => `${row.aircraftId} · ${row.blocked.length} blocked (${row.blocked.map((leg) => leg.number).join(", ")})`);
  return {
    answer: [summary, lines.join("\n")].filter(Boolean).join("\n\n"),
    links: [...blocked, ...holds].slice(0, 8).map((leg) => assistantLink(leg, "why", `${leg.number} · ${leg.date} · Why`)),
  };
}

function assistantFlightLinks(conn: Connection, answer: string, recoveryFlightIds: string[]) {
  const ids = [...new Set([...recoveryFlightIds, ...(answer.match(/\bDG\d+-\d{8}\b/g) ?? [])])].slice(0, 8);
  if (!ids.length) return [];
  const flights = conn.query(
    "MATCH (f:Flight)-[:FLOWN_BY]->(a:Aircraft) WHERE f.id IN $ids RETURN f.id AS id, f.number AS number, a.id AS aircraftId ORDER BY f.departs",
    { ids },
  ).rows;
  return flights.map((row) => {
    const flight = { id: str(row.id), number: str(row.number), aircraftId: str(row.aircraftId) };
    const recover = recoveryFlightIds.includes(flight.id);
    return assistantLink(flight, recover ? "recovery" : "why", `${flight.number} · ${recover ? "Recovery" : "Why"}`);
  });
}

function rehearse(conn: Connection, body: RehearseBody) {
  const flight = getFlight(conn, body.flightId);
  const asOf = flightCheckDate(flight, TODAY);
  const res = rehearseChanges(
    conn,
    flight.aircraftId,
    rehearsalChanges(body, asOf),
    { asOf, plannedCapabilities: flight.plannedCapabilities },
  );
  const after = shapeReport(conn, res.after, `${flight.number} ${verdictLabel(res.after.verdict)} (what-if)`);
  const fixedIds = new Set([...(body.repair ?? []), ...(body.rectify ?? [])]);
  const brokenBefore = brokenList(res.before, listOpenWriteUps(conn, flight.aircraftId, asOf));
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
  const asset = findAsset(conn, assetId);
  if (!asset) return send(res, 404, { error: `No asset ${assetId}` });
  const entry = resolveAssetFile(ROOT, asset.path);
  if (entry.status !== "found") return send(res, 404, { error: "file not found" });
  serveFile(req, res, entry.file, asset.mime || "application/octet-stream");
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
  const assistantEnabled = !isPublic && llmConfigured();
  let assistantBusy = false;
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
  const mcp = createMcpHttp(conn, ctx);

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
        return send(res, 200, { ...health(conn, store, followerUp, followerPort), mode: isPublic ? "public" : "local", live: followerUp ? "follower" : "writer" });
      }
      if (path === "/mcp") {
        return await mcp.handle(req, res, req.method === "POST" ? await readJson(req) : undefined);
      }
      if (path === "/api/fleet") return send(res, 200, { today: TODAY, fleet: fleet(conn), assistantEnabled });
      if (path.startsWith("/api/flight/")) {
        const on = url.searchParams.get("on");
        return send(res, 200, {
          ...flightView(conn, decodeURIComponent(path.slice("/api/flight/".length)), on || undefined),
          assistantEnabled, canRecordDecision: !isPublic,
        });
      }
      if ((path === "/api/assistant" || path.startsWith("/api/assistant/")) && req.method === "POST") {
        const body = await readJson(req);
        const { scope, request: input } = AssistantRequest.parse(path === "/api/assistant" ? body : {
          scope: { kind: "flight", flightId: decodeURIComponent(path.slice("/api/assistant/".length)) }, request: body,
        });
        if (input.kind === "question" && !assistantEnabled) {
          return send(res, 403, { error: "Free-form questions require a local app with a model key configured (ANTHROPIC_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY or LLM_API_KEY)." });
        }
        if (input.kind === "blocked_flights" || input.kind === "fleet_impact") {
          if (!((input.kind === "blocked_flights" && scope.kind === "flights") || (input.kind === "fleet_impact" && scope.kind === "fleet"))) {
            return send(res, 400, { error: "Choose the Flights or Fleet scope for that question." });
          }
          return send(res, 200, scheduleAnswer(conn, scope));
        }
        const view = scope.kind === "flight" ? flightView(conn, scope.flightId) : null;
        if (input.kind === "question") {
          if (assistantBusy) return send(res, 429, { error: "A question is already running. Try again in a moment." });
          assistantBusy = true;
          const request = new AbortController();
          const cancel = () => request.abort();
          res.once("close", cancel);
          try {
            const { answer, recoveryFlightIds } = await askDispatch(conn, ctx, {
              scope, question: input.question, history: input.history,
              signal: AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]),
            });
            if (view) {
              return send(res, 200, { answer, recovery: recoveryFlightIds.includes(view.flight.id),
                ...assistantReferences(view, answer, false) });
            }
            return send(res, 200, { answer, links: assistantFlightLinks(conn, answer, recoveryFlightIds) });
          } finally {
            res.off("close", cancel);
            assistantBusy = false;
          }
        }
        if (!view) return send(res, 400, { error: "Choose a flight for that question." });
        const { story } = view;
        const recovery = input.kind === "recovery";
        const reasons = story.reasons.map((reason) => `${reason.headline}. ${reason.steps.map((step) => step.text).join(" ")}`);
        const answer = recovery ? recoveryAnswer(conn, view.flight.id)
          : [`${story.flight.number} · ${story.verdict.replaceAll("_", "-")}`, ...reasons].join("\n\n");
        return send(res, 200, { answer, recovery, ...assistantReferences(view, answer, true) });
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
      if (path.startsWith("/api/recovery/") && req.method === "GET") {
        const flightId = decodeURIComponent(path.slice("/api/recovery/".length));
        const plan = url.searchParams.get("plan");
        const leg = url.searchParams.get("leg");
        if (url.searchParams.get("format") === "trace") {
          if (!plan || leg !== null) return send(res, 400, { error: "Choose a tail swap to trace the rotation." });
          const result = await callTool(conn, "compare_recovery", { flightId, traceSwap: plan, query: url.searchParams.get("q") ?? "" }, ctx);
          return send(res, 200, result.json);
        }
        if (url.searchParams.get("format") === "handoff") {
          if (!plan || leg !== null) return send(res, 400, { error: "A recovery handoff requires a plan for the full comparison." });
          const body = recoveryHandoff(flightId, TODAY, recoveryPlanSnapshot(conn, flightId, plan, TODAY));
          const filename = flightId.replace(/[^a-zA-Z0-9_-]/g, "-");
          res.writeHead(200, {
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Disposition": `attachment; filename="${filename}-recovery.md"`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          return res.end(body);
        }
        if (plan !== null && leg !== null) {
          return send(res, 200, inspectRecovery(conn, flightId, plan, leg, TODAY, (id) => flightView(conn, id)));
        }
        if (plan !== null) return send(res, 200, previewRecovery(conn, flightId, plan, TODAY));
        return send(res, 200, compareRecovery(conn, flightId, TODAY));
      }
      if (path === "/api/schedule") {
        const from = url.searchParams.get("from") ?? TODAY;
        const days = Math.min(Math.max(Number(url.searchParams.get("days") ?? 3) || 3, 1), 7);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return send(res, 400, { error: "from must be YYYY-MM-DD" });
        return send(res, 200, { today: TODAY, from, days, rows: cachedSchedule(conn, from, days) });
      }
      if (path.startsWith("/api/swaps/")) {
        const flightId = decodeURIComponent(path.slice("/api/swaps/".length));
        try {
          return send(res, 200, swapOptions(conn, flightId, { asOf: TODAY }));
        } catch (err) {
          return send(res, 404, { error: (err as Error).message });
        }
      }
      if (path.startsWith("/api/defects/")) {
        return send(res, 200, { aircraftId: decodeURIComponent(path.slice("/api/defects/".length)), defects: aircraftDefects(conn, decodeURIComponent(path.slice("/api/defects/".length)), TODAY) });
      }
      if (path.startsWith("/api/route/")) {
        const view = getRouteView(conn, decodeURIComponent(path.slice("/api/route/".length)));
        return view ? send(res, 200, view) : send(res, 404, { error: "no route check for that flight (unknown flight or airport not in data/airports.json)" });
      }
      if (path === "/api/rehearse" && req.method === "POST") return send(res, 200, rehearse(conn, (await readJson(req)) as RehearseBody));
      if (path === "/api/decide" && req.method === "POST") {
        const out = await callTool(conn, "record_decision", await readJson(req), { ...ctx, decisionAuthor: "dispatch board" });
        return send(res, 200, out.json);
      }
      if (path === "/api/mel" && req.method === "GET") {
        const out = await callTool(conn, "mel_item", {
          aircraftType: url.searchParams.get("type"), item: url.searchParams.get("item"),
        }, ctx);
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
          const json = JSON.stringify({ ...snap, mcpClients: mcp.clients() });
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
      const file = path === "/" ? "landing.html" : path === "/app" || path === "/app/" ? "index.html" : path.slice(1);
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

  await new Promise<void>((ok) => server.listen(options.port ?? PORT, HOST, ok));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : (options.port ?? PORT);
  const close = () => {
    mcp.close();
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
  console.log(`DeferGraph dispatch board: http://localhost:${app.port}${HOST === "127.0.0.1" ? "" : ` (listening on ${HOST})`}`);
  console.log(`MCP endpoint for agents:   http://localhost:${app.port}/mcp`);
  if (process.env.DEFERGRAPH_PUBLIC === "1") console.log("Public mode: read-only, changes are refused");
  console.log(`Live feed: ${app.followerUp ? `relate serve --read-only=live on port ${FOLLOWER_PORT}` : "writer (relate CLI not found)"}`);
  // SIGINT: Ctrl+C. SIGTERM: docker stop and most hosts.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      app.close();
      process.exit(0);
    });
  }
}
