import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApp } from "../src/app/server.js";
import { ROOT } from "../src/paths.js";

import { hasRelate as checkRelate } from "./fixtures/relate.js";

const hasRelate = checkRelate();

let dir: string;
let base: string;
let app: Awaited<ReturnType<typeof startApp>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "defergraph-app-"));
  const store = join(dir, "store");
  // Build in a child process: Relate allows one writer per store, and the app is that writer.
  execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "src", "cli", "build-graph.ts"), "--out", store, "--no-mmel", "--no-embeddings"], {
    cwd: ROOT,
    stdio: "ignore",
  });
  app = await startApp({ port: 0, store, followerPort: 7493, follow: hasRelate });
  base = `http://127.0.0.1:${app.port}`;
}, 60_000);

afterAll(() => {
  app?.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows may hold the store a moment after the follower exits.
  }
});

const get = async (path: string) => (await fetch(base + path)).json() as Promise<Record<string, unknown>>;
const post = async (path: string, body: unknown) =>
  (await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<
    Record<string, unknown>
  >;

type Cascade = { nodes: { id: string; kind: string }[]; edges: { from: string; to: string }[] };

function isAcyclic(c: Cascade): boolean {
  const out = new Map<string, string[]>();
  for (const e of c.edges) out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
  const state = new Map<string, number>();
  const visit = (n: string): boolean => {
    if (state.get(n) === 1) return false;
    if (state.get(n) === 2) return true;
    state.set(n, 1);
    for (const m of out.get(n) ?? []) if (!visit(m)) return false;
    state.set(n, 2);
    return true;
  };
  return c.nodes.every((n) => visit(n.id));
}

describe("dispatch app", () => {
  it("answers suggested questions from Relate and returns graph and evidence references", async () => {
    const path = "/api/assistant/DG101-20261130";
    const verdict = await post(path, { kind: "verdict" });
    expect(verdict.answer).toMatch(/NO-GO/);
    expect(verdict.nodes).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Engine 1 generator" })]));
    expect(verdict.files).toEqual(expect.arrayContaining([expect.objectContaining({ assetId: "AST-0008" })]));
    const plans = await post(path, { kind: "recovery" });
    expect(plans.recovery).toBe(true);
    expect(plans.answer).toMatch(/^.*DEF-0002.*7 of 7/);
    expect(plans.answer).toMatch(/4 newly blocked \(DG133, DG134, DG135, DG136\)/);
  });

  it("uses the selected Ask scope and keeps flight citations tied to their aircraft", async () => {
    const path = "/api/assistant";
    const window = { from: "2026-11-29", days: 3 };
    const flights = await post(path, {
      scope: { kind: "flights", ...window, flightIds: ["DG101-20261130"] }, request: { kind: "blocked_flights" },
    });
    expect(flights.answer).toMatch(/1 flight can't go/);
    expect(flights.links).toEqual([expect.objectContaining({ flightId: "DG101-20261130", aircraftId: "DG-B738-01", tab: "why" })]);
    const fleet = await post(path, { scope: { kind: "fleet", ...window, aircraftId: "DG-B738-01" }, request: { kind: "fleet_impact" } });
    expect(fleet.answer).toMatch(/DG-B738-01 · \d+ blocked/);
    expect(fleet.links).toEqual(expect.arrayContaining([expect.objectContaining({ aircraftId: "DG-B738-01" })]));
    const wrongScope = await post(path, { scope: { kind: "fleet", ...window }, request: { kind: "recovery" } });
    expect(wrongScope.error).toBe("Choose a flight for that question.");
  });

  it("shows the swapped flight's simulated graph and linked evidence", async () => {
    const path = "/api/recovery/DG101-20261130";
    const comparison = await get(path) as { plans: { id: string; newlyBlocked: string[] }[] };
    const swap = comparison.plans.find((plan) => plan.id === "swap:DG-B738-03")!;
    expect(swap.newlyBlocked).toContain("DG133-20261130");
    const query = new URLSearchParams({ plan: swap.id, leg: "DG133-20261130" });
    const view = await get(`${path}?${query}`) as {
      report: { aircraftId: string };
      story: { verdict: string; graph: { nodes: { members: string[]; evidence: { assetId: string }[] }[] } };
    };
    expect(view.report.aircraftId).toBe("DG-B738-01");
    expect(view.story.verdict).toBe("NO_GO");
    const writeUp = view.story.graph.nodes.find((node) => node.members.includes("TL-0003"));
    expect(writeUp?.evidence.map((file) => file.assetId)).toEqual(expect.arrayContaining(["AST-0007", "AST-0008"]));
    const preview = await get(`${path}?${new URLSearchParams({ plan: "repair:DEF-0001,TL-0003" })}`);
    expect(preview.counts).toMatchObject({ GO: 5, NO_GO: 2 });
    const edited = await get(`${path}?${new URLSearchParams({ plan: "repair:TL-0003", leg: "DG101-20261130" })}`);
    expect(edited.story).toMatchObject({ verdict: "NO_GO" });
  });

  it("serves the landing page and links it to the board", async () => {
    const html = await (await fetch(base + "/")).text();
    expect(html).toContain('href="/app#/flights"');
    const board = await fetch(base + "/app");
    expect(board.status).toBe(200);
    const shell = await board.text();
    expect(shell).toContain('id="page-dispatch"');
    expect(shell).toContain('href="#/decisions"');
    expect(shell).toContain('id="fleet-decisions-list"');
  });

  it("serves offline photos and both graph renderers", async () => {
    for (const file of ["ksfo-lg.webp", "phnl-lg.webp", "b737ng-sm.webp", "a320ceo-sm.webp"]) {
      const res = await fetch(`${base}/photos/${file}`);
      expect(res.status, file).toBe(200);
      expect(res.headers.get("content-type"), file).toBe("image/webp");
      expect(Buffer.from(await res.arrayBuffer()).subarray(8, 12).toString()).toBe("WEBP");
    }
    const modules = ["/app.js", "/common.js", "/flights.js", "/fleet.js", "/story.js", "/stage.js", "/hologram.js", "/aircraft-mesh.js", "/wires.js", "/cascade-view.js", "/photos.js"];
    const scripts = (
      await Promise.all(
        modules.map(async (f) => {
          const res = await fetch(base + f);
          expect(res.status, f).toBe(200);
          return res.text();
        }),
      )
    ).join("\n");
    expect(scripts).toMatch(/2D dispatch cascade/);
    expect(scripts).toMatch(/Airport and aircraft photos/);
    expect(scripts).toMatch(/mountHologram/);
  });

  it("serves the fleet schedule, swaps and each aircraft's defects", async () => {
    const sched = (await get("/api/schedule?from=2026-11-29&days=3")) as { rows: { aircraftId: string; legs: { number: string; verdict: string }[] }[] };
    expect(sched.rows).toHaveLength(10);
    expect(sched.rows.find((r) => r.aircraftId === "DG-B738-04")!.legs.find((l) => l.number === "DG121")!.verdict).toBe("NO_GO");
    const swaps = (await get("/api/swaps/DG121-20261130")) as { options: { aircraftId: string; outcome: string }[]; storeUnchanged: boolean };
    expect(swaps.options.map((o) => `${o.aircraftId}:${o.outcome}`)).toEqual(["DG-B738-05:full"]);
    expect(swaps.storeUnchanged).toBe(true);
    const d = (await get("/api/defects/DG-B738-01")) as { defects: { system: string }[] };
    expect(d.defects.map((x) => x.system)).toEqual(["APU", "FUEL-CTR-R", "IDG-1"]);
    expect((await fetch(base + "/api/schedule?from=29-11-2026")).status).toBe(400);
  });

  it("lists the fleet with per-flight verdicts", async () => {
    const { fleet } = (await get("/api/fleet")) as { fleet: { id: string; flights: { id: string; verdict: string }[] }[] };
    expect(fleet.map((a) => a.id)).toHaveLength(10);
    const dg101 = fleet.flatMap((a) => a.flights).find((f) => f.id === "DG101-20261130");
    expect(dg101?.verdict).toBe("NO_GO");
  });

  it("explains a flight with a cascade that flows one way, into the verdict", async () => {
    const view = (await get("/api/flight/DG101-20261130")) as { report: { verdict: string; cascade: Cascade }; evidence: unknown[] };
    expect(view.report.verdict).toBe("NO_GO");
    const c = view.report.cascade;
    expect(c.nodes.find((n) => n.id === "VERDICT")?.kind).toBe("verdict");
    expect(c.edges.some((e) => e.to === "VERDICT")).toBe(true);
    expect(isAcyclic(c)).toBe(true);
    expect(view.evidence.length).toBeGreaterThan(3);
  });

  it("reports health: data loaded, what is optional, nothing secret", async () => {
    const h = (await get("/api/health")) as { ok: boolean; counts: Record<string, number>; sources: { id: string }[]; claudeAgent: string };
    expect(h.ok).toBe(true);
    expect(h.counts.Flight).toBeGreaterThan(0);
    expect(h.counts.Airport).toBeGreaterThan(0);
    expect(h.sources.map((s) => s.id)).toContain("OURAIRPORTS");
    expect(JSON.stringify(h)).not.toMatch(/sk-ant-/);
  });

  it("explains why DG101 needs ETOPS from real airport data", async () => {
    const view = (await get("/api/flight/DG101-20261130")) as { route: { routeCapabilities: string[]; farthest: { minutes: number }; plain: string } };
    expect(view.route.routeCapabilities).toEqual(["ETOPS", "ETOPS_BEYOND_120"]);
    expect(view.route.farthest.minutes).toBeGreaterThan(120);
    expect(view.route.plain).toMatch(/nm from the nearest adequate airport/);
    const direct = await get("/api/route/DG102-20261130");
    expect(direct.routeCapabilities).toEqual([]);
    expect((await fetch(base + "/api/route/NOPE-20261130")).status).toBe(404);
  });

  it("rehearses what it takes to go, and rolls it back", async () => {
    const res = (await post("/api/rehearse", { flightId: "DG101-20261130", repair: ["DEF-0001"], rectify: ["TL-0003"] })) as {
      verdictBefore: string;
      verdictAfter: string;
      rolledBack: boolean;
      restored: string[];
    };
    expect(res).toMatchObject({ verdictBefore: "NO_GO", verdictAfter: "GO", rolledBack: true });
    expect(res.restored).toContain("Auxiliary power unit");
    const again = (await get("/api/flight/DG101-20261130")) as { report: { verdict: string } };
    expect(again.report.verdict).toBe("NO_GO");
  });

  it("finds the ways DG101 could go, without changing anything", async () => {
    const res = (await get("/api/ways/DG101-20261130")) as { verdictNow: string; ways: { kind: string; close: string[]; rectify: string[] }[]; storeUnchanged: boolean };
    expect(res.verdictNow).toBe("NO_GO");
    expect(res.ways.length).toBeGreaterThanOrEqual(1);
    expect(res.storeUnchanged).toBe(true);
    const missing = await fetch(base + "/api/ways/NOT-A-FLIGHT");
    expect(missing.status).toBe(404);
  });

  it("forecasts the fleet for the next days", async () => {
    const res = (await get("/api/forecast?from=2026-11-29&days=3")) as { days: number; rows: { aircraftId: string; cells: { verdict: string; dueToday: string[] }[] }[] };
    expect(res.days).toBe(3);
    expect(res.rows).toHaveLength(10);
    expect(res.rows.every((r) => r.cells.length === 3)).toBe(true);
    expect(res.rows.find((r) => r.aircraftId === "DG-B738-01")!.cells[1]!.dueToday).toEqual(["DEF-0002"]);
    const capped = (await get("/api/forecast?from=2026-11-29&days=99")) as { days: number };
    expect(capped.days).toBe(14);
  });

  it("serves a graph-backed MMEL item and source in the curated build", async () => {
    const flight = await get("/api/flight/DG101-20261130");
    expect(flight.report).toMatchObject({ procedures: expect.any(Array) });
    const item = await get("/api/mel?type=B737NG&item=28-02");
    expect(item).toMatchObject({
      aircraftType: "B737NG", ata: "28-02",
      procedures: expect.any(Array),
      sources: expect.arrayContaining([expect.objectContaining({ url: expect.stringMatching(/^https:/) })]),
    });
    expect((await fetch(base + "/api/mel?type=invalid&item=28-02")).status).toBe(400);
  });

  it("attributes browser decisions to the dispatch board and reads back their graph citations", async () => {
    const flightId = "DG101-20261130";
    const saved = await post("/api/decide", {
      subjectId: flightId, verdict: "HOLD_FOR_ENGINEERING",
      summary: "Dispatch board citation test.", citedIds: ["TL-0003", "B737NG/28-02", "AST-0008"],
    });
    expect(saved.cited).toEqual(expect.arrayContaining(["TL-0003", "B737NG/28-02", "AST-0008"]));
    const flight = await get(`/api/flight/${flightId}`);
    expect(flight.canRecordDecision).toBe(true);
    expect(flight.decisions).toEqual(expect.arrayContaining([expect.objectContaining({
      id: saved.decisionId, by: "dispatch board",
      citations: expect.arrayContaining([
        expect.objectContaining({ id: "TL-0003", label: "TechLogEntry" }),
        expect.objectContaining({ id: "B737NG/28-02", label: "MelItem", aircraftType: "B737NG", item: "28-02" }),
        expect.objectContaining({ id: "AST-0008", label: "Asset" }),
      ]),
    })]));
  });

  it("checks a flight on another tail for a swap", async () => {
    const view = (await get("/api/flight/DG102-20261130?on=DG-B738-02")) as { report: { aircraftId: string; verdict: string } };
    expect(view.report.aircraftId).toBe("DG-B738-02");
    expect(view.report.verdict).toBe("GO");
  });

  type Story = {
    flight: { from: string; to: string; when: string };
    verdict: string;
    broken: { id: string; part: string; status: string }[];
    reasons: { headline: string; steps: { text: string; tone: string }[] }[];
    watch: string[];
    switches: { key: string; label: string }[];
    proof: { assetId: string; kind: string }[];
  };

  it("tells DG101 as a plain-English story", async () => {
    const { story } = (await get("/api/flight/DG101-20261130")) as { story: Story };
    expect(story.flight).toMatchObject({ from: "San Francisco", to: "Honolulu", when: "tomorrow" });
    expect(story.verdict).toBe("NO_GO");
    expect(Object.fromEntries(story.broken.map((b) => [b.part, b.status]))).toEqual({
      "backup power unit": "allowed",
      "right center-tank fuel pump": "expiring",
      "engine 1 generator": "open",
    });
    // Two reasons: the lost long-range capability, told through the APU chain, and the open fault.
    expect(story.reasons).toHaveLength(2);
    const etops = story.reasons[0]!;
    expect(etops.headline).toMatch(/long flights far from any airport/);
    expect(etops.steps.map((s) => s.tone)).toEqual(["broken", "broken", "rule", "result"]);
    expect(story.reasons[1]!.headline).toMatch(/new fault/);
    expect(story.watch.join(" ")).toMatch(/center-tank fuel pump runs out/);
    // No codes or graph ids leak into what a judge reads.
    const text = JSON.stringify([story.reasons, story.watch, story.broken.map((b) => b.part)]);
    expect(text).not.toMatch(/DEF-\d|TL-\d|B737NG\/|IDG|ETOPS_BEYOND/);
    expect(story.switches.map((s) => s.key).sort()).toEqual(["rectify:TL-0003", "repair:DEF-0001", "repair:DEF-0002"]);
    // The proof follows the new fault: its photo and the captain's voice note.
    expect(story.proof.find((p) => p.kind === "image")?.assetId).toBe("AST-0008");
    expect(story.proof.find((p) => p.kind === "audio")?.assetId).toBe("AST-0007");
  });

  it("re-tells the story for a what-if", async () => {
    const half = (await post("/api/rehearse", { flightId: "DG101-20261130", rectify: ["TL-0003"] })) as { story: Story & { restoredPlain: string[] } };
    expect(half.story.verdict).toBe("NO_GO");
    expect(half.story.reasons.map((r) => r.headline)).toEqual([expect.stringMatching(/long flights far from any airport/)]);
    const both = (await post("/api/rehearse", { flightId: "DG101-20261130", repair: ["DEF-0001"], rectify: ["TL-0003"] })) as {
      story: Story & { restoredPlain: string[] };
    };
    expect(both.story.verdict).toBe("GO");
    expect(both.story.reasons).toEqual([]);
    expect(both.story.restoredPlain).toContain("backup power unit");
  });

  type SGraph = {
    nodes: { id: string; lane: string; title: string; sub: string; tone: string; repair?: string; evidence: { assetId: string }[] }[];
    edges: { from: string; to: string; label: string; tone: string }[];
  };

  it("draws DG101 as a plain graph that reads left to right", async () => {
    const { story } = (await get("/api/flight/DG101-20261130")) as { story: { graph: SGraph } };
    const g = story.graph;
    const byTitle = new Map(g.nodes.map((n) => [n.title, n]));
    // Each broken part is one box with a repair key and its own evidence.
    const gen = byTitle.get("Engine 1 generator")!;
    expect(gen).toMatchObject({ lane: "broken", tone: "bad", repair: "rectify:TL-0003" });
    expect(gen.evidence.map((e) => e.assetId)).toEqual(expect.arrayContaining(["AST-0008", "AST-0007"]));
    expect(byTitle.get("Backup power unit")).toMatchObject({ lane: "broken", tone: "ok", repair: "repair:DEF-0001" });
    expect(byTitle.get("Right center-tank fuel pump")).toMatchObject({ lane: "broken", tone: "warn" });
    // The open fault blocks the answer directly; the APU chain runs through the rulebook to a lost need.
    expect(g.edges).toContainEqual(expect.objectContaining({ from: "B737NG/IDG-1", to: "VERDICT", label: "not dealt with", tone: "bad" }));
    expect(byTitle.get("Long flights far from any airport")).toMatchObject({ lane: "need", tone: "bad" });
    expect(g.edges.some((e) => e.label === "forbids" && e.to === "ETOPS")).toBe(true);
    // Needs that are fine still show, and no box title leaks a graph id.
    expect(byTitle.get("Cruising in busy high-altitude airspace")).toMatchObject({ lane: "need", tone: "ok" });
    expect(g.nodes.map((n) => n.title).join(" ")).not.toMatch(/DEF-\d|TL-\d|B737NG\/|IDG|ETOPS_BEYOND/);
    expect(g.nodes.find((n) => n.lane === "answer")).toMatchObject({ title: "DG101 can't go", tone: "bad" });
  });

  it("redraws the graph for a what-if, keeping repaired parts as green boxes", async () => {
    const res = (await post("/api/rehearse", { flightId: "DG101-20261130", repair: ["DEF-0001"], rectify: ["TL-0003"] })) as {
      story: { graph: SGraph };
    };
    const g = res.story.graph;
    expect(g.nodes.filter((n) => n.tone === "fixed").map((n) => n.title).sort()).toEqual(["Backup power unit", "Engine 1 generator"]);
    expect(g.nodes.find((n) => n.lane === "answer")).toMatchObject({ title: "DG101 can go", tone: "ok" });
    expect(g.edges.filter((e) => e.tone === "bad")).toEqual([]);
  });

  it("explains an expired permission without codes", async () => {
    const { fleet } = (await get("/api/fleet")) as { fleet: { flights: { id: string; number: string }[] }[] };
    const dg402 = fleet.flatMap((a) => a.flights).find((f) => f.number === "DG402")!;
    const { story } = (await get(`/api/flight/${dg402.id}`)) as { story: Story };
    expect(story.verdict).toBe("NO_GO");
    expect(story.broken[0]).toMatchObject({ part: "autopilot 2", status: "expired" });
    expect(story.reasons[0]!.steps[0]!.text).toBe("The autopilot 2 is broken. The rules allowed that until 2026-11-25.");
    const g = (story as unknown as { graph: SGraph }).graph;
    expect(g.nodes.find((n) => n.lane === "rule")).toMatchObject({ tone: "bad", sub: expect.stringMatching(/until 2026-11-25\. That date has passed/) });
    expect(g.edges).toContainEqual(expect.objectContaining({ to: "VERDICT", label: "time ran out", tone: "bad" }));
  });

  it("serves evidence files and refuses unknown ones", async () => {
    const img = await fetch(base + "/api/asset/AST-0003");
    expect(img.headers.get("content-type")).toBe("image/png");
    expect((await fetch(base + "/api/asset/NOPE")).status).toBe(404);
  });

  it("shows local MCP client activity and recorded decisions in the live feed", async () => {
    const client = new Client({ name: "test-agent", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"));
    await client.connect(transport);
    try {
      const sessionId = transport.sessionId!;
      expect(sessionId).toBeTruthy();
      const record = await client.callTool({
        name: "record_decision",
        arguments: { subjectId: "DG101-20261130", verdict: "NO_GO", summary: "Test decision over MCP/HTTP.", citedIds: ["TL-0003"] },
      });
      expect(record.isError).toBeFalsy();

      const res = await fetch(base + "/api/live", { signal: AbortSignal.timeout(10_000) });
      const reader = res.body!.getReader();
      try {
        const decoder = new TextDecoder();
        let text = "";
        while (!text.includes("Test decision over MCP/HTTP") || !text.includes('"lastTool":"record_decision"')) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value);
        }
        expect(text).toContain("Test decision over MCP/HTTP");
        expect(text).toContain(hasRelate ? '"source":"relate-follower"' : '"source":"writer"');
        expect(text).toContain('"mcpClients":[{"name":"test-agent"');
        expect(text).toContain('"lastTool":"record_decision"');
        expect(text).not.toContain(sessionId);
      } finally {
        await reader.cancel();
      }
      await transport.terminateSession();
      const expired = await fetch(base + "/mcp", { headers: { "Mcp-Session-Id": sessionId } });
      expect(expired.status).toBe(404);
    } finally {
      await client.close();
    }
  }, 20_000);
});

describe("public (read-only) mode", () => {
  let pubDir: string;
  let pub: Awaited<ReturnType<typeof startApp>>;
  let pubBase: string;

  beforeAll(async () => {
    pubDir = mkdtempSync(join(tmpdir(), "defergraph-public-"));
    const store = join(pubDir, "store");
    execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "src", "cli", "build-graph.ts"), "--out", store, "--no-mmel", "--no-embeddings"], {
      cwd: ROOT,
      stdio: "ignore",
    });
    process.env.DEFERGRAPH_PUBLIC = "1";
    try {
      pub = await startApp({ port: 0, store, follow: false });
    } finally {
      delete process.env.DEFERGRAPH_PUBLIC;
    }
    pubBase = `http://127.0.0.1:${pub.port}`;
  }, 60_000);

  afterAll(() => {
    pub?.close();
    try {
      rmSync(pubDir, { recursive: true, force: true });
    } catch {
      // Windows may hold the store a moment after the server closes.
    }
  });

  const pubPost = (path: string, body: unknown) =>
    fetch(pubBase + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  it("says which mode it is in", async () => {
    expect(await (await fetch(pubBase + "/api/health")).json()).toMatchObject({ ok: true, mode: "public" });
    expect(await get("/api/health")).toMatchObject({ ok: true, mode: "local" });
    expect(await (await fetch(pubBase + "/api/flight/DG101-20261130")).json()).toMatchObject({ canRecordDecision: false });
  });

  it("refuses to record a decision", async () => {
    const res = await pubPost("/api/decide", { subjectId: "DG101-20261130", verdict: "NO_GO", summary: "Should be refused.", citedIds: [] });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Read-only demo. Run it locally to record changes." });
    for (const path of ["/api/writeup", "/api/close", "/api/rectify"]) expect((await pubPost(path, {})).status).toBe(403);
  });

  it("still rehearses and finds ways to GO, because they roll back", async () => {
    const res = await pubPost("/api/rehearse", { flightId: "DG101-20261130", repair: ["DEF-0001"], rectify: ["TL-0003"] });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { verdictAfter: string }).verdictAfter).toBe("GO");
    const ways = await fetch(pubBase + "/api/ways/DG101-20261130");
    expect(ways.status).toBe(200);
  });

  it("downloads the selected recovery handoff without writing a decision", async () => {
    const flight = "DG101-20261130";
    const getHandoff = (plan: string) => fetch(`${pubBase}/api/recovery/${flight}?${new URLSearchParams({ plan, format: "handoff" })}`);
    const snapshot = () => pub.conn.query("MATCH (d:Decision) RETURN count(d) AS n").rows;
    const before = snapshot();

    const swap = await getHandoff("swap:DG-B738-03");
    expect(swap.status).toBe(200);
    expect(swap.headers.get("content-disposition")).toBe(`attachment; filename="${flight}-recovery.md"`);
    const swapText = await swap.text();
    expect(swapText).toContain("3 of 7 flights can go");
    expect(swapText).toContain("DG133, DG134, DG135, DG136");
    expect(swapText).toMatch(/DG133.*GO → NO-GO/);
    expect(swapText).toContain("TL-0003");

    const repairText = await (await getHandoff("repair:DEF-0001,DEF-0002,TL-0003")).text();
    expect(repairText).toContain("7 of 7 flights can go");
    expect(repairText).toContain("Simulation only");
    expect(repairText).toMatch(/DG101.*NO-GO → GO/);

    const partial = await (await getHandoff("repair:DEF-0001,TL-0003")).text();
    expect(partial).toContain("5 of 7 flights can go");
    expect(partial).toMatch(/DG103.*NO-GO/);
    expect(partial).toMatch(/DG106.*NO-GO/);

    expect((await getHandoff("swap:unavailable")).status).toBe(400);
    expect((await fetch(`${pubBase}/api/recovery/${flight}?format=handoff`)).status).toBe(400);
    expect(snapshot()).toEqual(before);
    const scheduled = await (await fetch(`${pubBase}/api/flight/${flight}`)).json();
    expect(scheduled).toMatchObject({ report: { verdict: "NO_GO" } });
  }, 20_000);

  it("traces search evidence through the swapped rotation and rolls back the assignments", async () => {
    const flightId = "DG101-20261130";
    const traceSwap = "swap:DG-B738-03";
    const query = "GEN 1 DRIVE";
    const request = new URLSearchParams({ plan: traceSwap, format: "trace", q: query });
    const assignments = () => pub.conn.query(
      "MATCH (f:Flight)-[:FLOWN_BY]->(a:Aircraft) RETURN f.id AS flight, a.id AS aircraft ORDER BY flight",
    ).rows;
    const before = assignments();
    const response = await fetch(`${pubBase}/api/recovery/${flightId}?${request}`);
    expect(response.status).toBe(200);
    const trace = await response.json();
    expect(trace).toMatchObject({
      flightId, rolledBack: true, search: { query, hasMatches: true },
      target: { before: "NO_GO", after: "GO" },
      baselineRules: expect.arrayContaining([expect.objectContaining({
        paths: expect.arrayContaining([["DEF-0001", "B737NG/APU", "B737NG/APU-GEN", "GOVERNED_BY", "B737NG/24-02", "PROHIBITS", "ETOPS"]]),
      })]),
      writeUps: [expect.objectContaining({
        id: "TL-0003",
        matched: ["words"],
        evidence: expect.arrayContaining([expect.objectContaining({ assetId: "AST-0008" })]),
        impacts: ["DG133-20261130", "DG134-20261130", "DG135-20261201", "DG136-20261201"].map((id) =>
          ({ flightId: id, path: ["TL-0003", "WRITTEN_UP_ON", "DG-B738-01", "FLOWN_BY", id] })),
      })],
      rotations: expect.arrayContaining([expect.objectContaining({
        aircraftId: "DG-B738-01",
        links: expect.arrayContaining([expect.objectContaining({ from: "DG133-20261130", to: "DG134-20261130" })]),
        flights: expect.arrayContaining([expect.objectContaining({ id: "DG133-20261130", before: "GO", after: "NO_GO" })]),
      })]),
    });
    expect((await fetch(`${pubBase}/api/recovery/${flightId}?format=trace&plan=repair:TL-0003`)).status).toBe(400);

    const client = new Client({ name: "trace-judge", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(pubBase + "/mcp")));
    try {
      const result = await client.callTool({
        name: "compare_recovery",
        arguments: { flightId, traceSwap, query },
      }) as { content: { text: string }[] };
      expect(JSON.parse(result.content[0]!.text)).toEqual(trace);
    } finally {
      await client.close();
    }
    expect(assignments()).toEqual(before);
  }, 30_000);

  it("refuses MCP write tools and answers read tools", async () => {
    const client = new Client({ name: "test-agent", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(pubBase + "/mcp"));
    await client.connect(transport);
    expect(transport.sessionId).toBeUndefined();
    const write = (await client.callTool({
      name: "record_decision",
      arguments: { subjectId: "DG101-20261130", verdict: "NO_GO", summary: "Should be refused.", citedIds: ["TL-0003"] },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(write.isError).toBe(true);
    expect(write.content[0]!.text).toBe("Read-only demo. Run it locally to record changes.");
    const read = (await client.callTool({ name: "check_flight", arguments: { flightId: "DG101-20261130" } })) as { isError?: boolean };
    expect(read.isError).toBeFalsy();
    await client.close();
    const decisions = pub.conn.query("MATCH (d:Decision) WHERE d.summary = 'Should be refused.' RETURN count(d) AS n").rows[0]!.n;
    expect(Number(decisions)).toBe(0);
  });
});
