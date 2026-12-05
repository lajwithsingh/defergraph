import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApp } from "../src/app/server.js";
import { relateBin, relateEnv } from "../src/live.js";
import { ROOT } from "../src/paths.js";

const hasRelate = (() => {
  try {
    execFileSync(relateBin(), ["--version"], { stdio: "ignore", env: relateEnv() });
    return true;
  } catch {
    return false;
  }
})();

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
  it("serves the board", async () => {
    const html = await (await fetch(base + "/")).text();
    expect(html).toContain("DeferGraph");
  });

  it("bundles a photo for every airport and aircraft type in the fleet", async () => {
    const { fleet } = (await get("/api/fleet")) as { fleet: { type: string; flights: { from: string; to: string }[] }[] };
    const airports = new Set(fleet.flatMap((a) => a.flights.flatMap((f) => [f.from, f.to])));
    const files = [
      ...[...airports].flatMap((c) => [`${c.toLowerCase()}-lg.webp`, `${c.toLowerCase()}-sm.webp`]),
      ...new Set(fleet.map((a) => `${a.type.toLowerCase()}-sm.webp`)),
    ];
    for (const file of files) {
      const res = await fetch(`${base}/photos/${file}`);
      expect(res.status, file).toBe(200);
      expect(res.headers.get("content-type"), file).toBe("image/webp");
      await res.arrayBuffer();
    }
  });

  it("lists the fleet with per-flight verdicts", async () => {
    const { fleet } = (await get("/api/fleet")) as { fleet: { id: string; flights: { id: string; verdict: string }[] }[] };
    expect(fleet.map((a) => a.id)).toHaveLength(4);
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
    expect(res.rows).toHaveLength(4);
    expect(res.rows.every((r) => r.cells.length === 3)).toBe(true);
    expect(res.rows.find((r) => r.aircraftId === "DG-B738-01")!.cells[1]!.dueToday).toEqual(["DEF-0002"]);
    const capped = (await get("/api/forecast?from=2026-11-29&days=99")) as { days: number };
    expect(capped.days).toBe(14);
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

  it("an agent over MCP/HTTP records a decision that reaches the live feed", async () => {
    const client = new Client({ name: "test-agent", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp")));
    await client.callTool({
      name: "record_decision",
      arguments: { subjectId: "DG101-20261130", verdict: "NO_GO", summary: "Test decision over MCP/HTTP.", citedIds: ["TL-0003"] },
    });
    await client.close();

    const res = await fetch(base + "/api/live");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 10_000;
    while (!text.includes("Test decision over MCP/HTTP") && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    await reader.cancel();
    expect(text).toContain("Test decision over MCP/HTTP");
    expect(text).toContain(hasRelate ? '"source":"relate-follower"' : '"source":"writer"');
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

  it("refuses MCP write tools and answers read tools", async () => {
    const client = new Client({ name: "test-agent", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(pubBase + "/mcp")));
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
