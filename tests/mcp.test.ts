import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildInto } from "../src/build.js";
import { openStore, type Connection } from "../src/db.js";
import { createServer } from "../src/mcp/server.js";
import { DATA_DIR, MMEL_DIR, ROOT } from "../src/paths.js";

const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));
let conn: Connection;
let client: Client;

beforeAll(async () => {
  conn = openStore(":memory:").conn;
  buildInto(conn, DATA_DIR, HAS_MMEL ? MMEL_DIR : null);
  const server = createServer(conn, { root: ROOT, today: () => "2026-11-29" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
});

afterAll(async () => {
  await client.close();
});

type Content = { type: string; text?: string; data?: string; mimeType?: string };
async function call(name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as { content: Content[]; isError?: boolean };
  const text = res.content.find((c) => c.type === "text")?.text ?? "";
  let json: unknown = text;
  try {
    json = JSON.parse(text);
  } catch {
    // error messages are plain text
  }
  return { res, json: json as Record<string, unknown> & unknown[] };
}

describe("MCP server", () => {
  it("lists every tool with a schema and marks only record_decision as writing", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      ["check_aircraft", "check_flight", "compare_recovery", "fleet_forecast", "fleet_overview", "fleet_schedule", "find_mel_items", "get_evidence", "mel_item", "open_asset", "record_decision", "rehearse_changes", "route_check", "run_cypher", "search", "swap_options", "ways_to_go"].sort(),
    );
    const writing = tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name);
    expect(writing).toEqual(["record_decision"]);
    expect(tools.every((t) => t.inputSchema.type === "object")).toBe(true);
  });

  it("ways_to_go proves a way back to GO for DG101 and changes nothing", async () => {
    const { json } = await call("ways_to_go", { flightId: "DG101-20261130", asOf: "2026-11-29" });
    const res = json as unknown as { verdictNow: string; ways: { kind: string; verdictAfter: string }[]; storeUnchanged: boolean };
    expect(res.verdictNow).toBe("NO_GO");
    expect(res.ways.length).toBeGreaterThanOrEqual(1);
    expect(res.ways.every((w) => w.verdictAfter === "GO" || w.verdictAfter === "HOLD")).toBe(true);
    expect(res.storeUnchanged).toBe(true);
  });

  it("fleet_forecast shows DG-A320-02 grounded by its expired deferral", async () => {
    const { json } = await call("fleet_forecast", { from: "2026-11-29", days: 2 });
    const rows = json as unknown as { aircraftId: string; cells: { date: string; verdict: string; reasons: string[] }[] }[];
    expect(rows).toHaveLength(10);
    const a320 = rows.find((r) => r.aircraftId === "DG-A320-02")!;
    expect(a320.cells.map((c) => c.date)).toEqual(["2026-11-29", "2026-11-30"]);
    expect(a320.cells[0]).toMatchObject({ verdict: "NO_GO" });
    expect(a320.cells[0]!.reasons).toContain("NO_GO:DEFERRAL_EXPIRED");
  });

  it("fleet_overview shows the open write-up and the planned Honolulu flight", async () => {
    async function overview(asOf: string) {
      const { json } = await call("fleet_overview", { asOf });
      return (json as unknown as { aircraftId: string; openWriteUps: string[]; plannedFlights: string[] }[])
        .find((a) => a.aircraftId === "DG-B738-01");
    }
    const b738 = await overview("2026-11-29");
    expect(b738?.openWriteUps.join(" ")).toContain("TL-0003");
    expect(b738?.plannedFlights.join(" ")).toContain("DG101-20261130");
    const beforeReport = await overview("2026-11-28");
    expect(beforeReport?.openWriteUps.join(" ")).not.toContain("TL-0003");
  });

  it("check_flight returns NO_GO with graph paths", async () => {
    const { json } = await call("check_flight", { flightId: "DG101-20261130" });
    expect(json.verdict).toBe("NO_GO");
    const findings = json.findings as { code: string; paths: string[][] }[];
    expect(findings.map((f) => f.code)).toContain("OPEN_WRITE_UP");
    expect(findings.flatMap((f) => f.paths.flat())).toContain("B737NG/APU-GEN");
  });

  it("rehearse_changes is rolled back and reports the broken relief condition", async () => {
    const { json } = await call("rehearse_changes", {
      aircraftId: "DG-B738-01",
      defer: [{ melItem: "24-01-02", unit: "IDG-1", techLogId: "TL-0003" }],
      capabilities: ["RVSM"],
    });
    expect(json.rolledBack).toBe(true);
    const codes = ((json.after as { findings: { code: string }[] }).findings ?? []).map((f) => f.code);
    expect(codes).toContain("PREREQUISITE_INOPERATIVE");
    expect(codes).not.toContain("OPEN_WRITE_UP");
  });

  it("rehearse_changes counts a deferral's repair interval from discoveredOn", async () => {
    const run = async (extra: Record<string, unknown>) => {
      const { json } = await call("rehearse_changes", {
        aircraftId: "DG-B738-01",
        repair: ["DEF-0001"],
        defer: [{ melItem: "24-01-02", unit: "IDG-1", techLogId: "TL-0003", ...extra }],
        capabilities: ["RVSM"],
        asOf: "2026-11-29",
      });
      return ((json.after as { findings: { code: string }[] }).findings ?? []).map((f) => f.code);
    };
    expect(await run({ discoveredOn: "2026-11-01" })).toContain("DEFERRAL_EXPIRED");
    expect(await run({})).not.toContain("DEFERRAL_EXPIRED");
  });

  it("rehearse_changes combines a repair with a deferral: APU back, IDG-1 deferred, GO for a non-ETOPS flight", async () => {
    const { json } = await call("rehearse_changes", {
      aircraftId: "DG-B738-01",
      repair: ["DEF-0001"],
      defer: [{ melItem: "24-01-02", unit: "B737NG/IDG-1", techLogId: "TL-0003" }],
      capabilities: ["RVSM"],
      asOf: "2026-11-30",
    });
    expect(json.verdictBefore).toBe("NO_GO");
    expect(json.verdictAfter).toBe("GO");
    expect(json.restored).toEqual(expect.arrayContaining(["B737NG/APU", "B737NG/APU-GEN"]));
    expect(json.rolledBack).toBe(true);
  });

  it("what it takes to go: repair the APU and fix the IDG makes DG101 GO, with a due-today warning", async () => {
    const { json } = await call("rehearse_changes", {
      aircraftId: "DG-B738-01",
      repair: ["DEF-0001"],
      rectify: ["TL-0003"],
      capabilities: ["ETOPS", "ETOPS_BEYOND_120", "RVSM"],
      asOf: "2026-11-30",
    });
    expect(json.verdictAfter).toBe("GO");
    const findings = (json.after as { findings: { level: string; code: string }[] }).findings;
    expect(findings).toEqual(expect.arrayContaining([expect.objectContaining({ level: "ACTION", code: "DEFERRAL_DUE_TODAY" })]));
    // Rolled back: the write-up is still open.
    expect(conn.query("MATCH (t:TechLogEntry {id: 'TL-0003'}) RETURN t.status AS s").rows[0]?.s).toBe("OPEN");
  });

  it("judges tomorrow's flight on its departure day, even when asked today", async () => {
    const { json } = await call("check_flight", { flightId: "DG101-20261130", asOf: "2026-11-29" });
    expect(json.asOf).toBe("2026-11-30");
    expect((json.findings as { code: string }[]).map((f) => f.code)).toContain("DEFERRAL_DUE_TODAY");
  });

  it("rehearse_changes takes a flight id and uses its aircraft, capabilities and date", async () => {
    const { json } = await call("rehearse_changes", { flightId: "DG101-20261130", repair: ["DEF-0001"], rectify: ["TL-0003"] });
    expect(json).toMatchObject({ flight: "DG101-20261130", judgedOn: "2026-11-30", verdictBefore: "NO_GO", verdictAfter: "GO" });
    expect((json.after as { plannedCapabilities: string[] }).plannedCapabilities).toContain("ETOPS_BEYOND_120");
  });

  it("lost-capability paths read as one chain ending in the capability", async () => {
    const { json } = await call("check_flight", { flightId: "DG101-20261130" });
    const etops = (json.findings as { code: string; message: string; paths: string[][] }[]).find(
      (f) => f.code === "CAPABILITY_LOST" && f.message.startsWith("ETOPS is"),
    );
    expect(etops?.paths).toEqual(
      expect.arrayContaining([
        ["DEF-0001", "B737NG/APU", "B737NG/APU-GEN", "REQUIRED_FOR", "ETOPS"],
        ["DEF-0001", "B737NG/APU", "GOVERNED_BY", "B737NG/49-01", "PROHIBITS", "ETOPS"],
      ]),
    );
  });

  it("check_flight checks a tail swap", async () => {
    const { json } = await call("check_flight", { flightId: "DG101-20261130", onAircraft: "DG-B738-02" });
    expect(json.tailSwap).toBe(true);
    expect(json.aircraftId).toBe("DG-B738-02");
    expect((json.findings as { code: string }[]).map((f) => f.code)).toContain("CAPABILITY_NOT_CERTIFIED");
  });

  it("find_mel_items maps the write-up to the generator item first", async () => {
    const { json } = await call("find_mel_items", { aircraftId: "DG-B738-01", techLogId: "TL-0003" });
    const candidates = json as unknown as { ata: string; units: string[]; via: string; match: string; score: number }[];
    expect(candidates[0]).toMatchObject({ ata: "24-01-02", units: ["IDG-1", "IDG-2"], match: "exact", score: 1 });
    expect(candidates[0]?.via).toContain("IDG-1");
    const text = candidates.filter((c) => c.match === "text");
    expect(text.every((c) => c.score <= 0.9)).toBe(true);
  });

  it.skipIf(!HAS_MMEL)("find_mel_items skips rows for older 737 models", async () => {
    const { json } = await call("find_mel_items", { aircraftId: "DG-B738-01", techLogId: "TL-0003" });
    const atas = (json as unknown as { ata: string }[]).map((c) => c.ata);
    expect(atas).not.toContain("24-03-01");
  });

  // The caption comes from the extracted MMEL in the graph, so both manuals must be loaded, not just the page image.
  it.skipIf(!HAS_MMEL || !existsSync(join(ROOT, "sources", "pages", "b737ng", "p300.webp")))("MMEL page snapshots carry a caption", async () => {
    const { json } = await call("open_asset", { assetId: "PAGE/B737NG/300" });
    expect(String(json.caption)).toContain("49-01");
  });

  it("mel_item suggests near matches for a parent number", async () => {
    const { res, json } = await call("mel_item", { aircraftType: "B737NG", item: "24-01" });
    expect(res.isError).toBe(true);
    expect(String(json)).toContain("24-01-02");
  });

  it.skipIf(!HAS_MMEL)("flags a write-up deferred under an item that does not cover it", async () => {
    // TL-0003 reports IDG-1 (high oil temperature); 24-03-02 only covers the DRIVE lights.
    const { json } = await call("rehearse_changes", {
      aircraftId: "DG-B738-01",
      defer: [{ melItem: "24-03-02", unit: "1", techLogId: "TL-0003" }],
      capabilities: ["RVSM"],
    });
    const after = json.after as { findings: { code: string }[] };
    const codes = after.findings.map((f) => f.code);
    expect(codes).toContain("WRITE_UP_NOT_ADDRESSED");
    expect(codes).not.toContain("OPEN_WRITE_UP");
  });

  it("get_evidence for a planned flight gathers its aircraft's open items", async () => {
    const ev = (await call("get_evidence", { subjectId: "DG101-20261130" })).json as unknown as { assetId: string; via: string[] }[];
    const ids = ev.map((e) => e.assetId);
    expect(ids).toEqual(expect.arrayContaining(["AST-0003", "AST-0007"]));
    expect(ev.find((e) => e.assetId === "AST-0007")?.via.slice(0, 3)).toEqual(["DG101-20261130", "FLOWN_BY", "DG-B738-01"]);
  });

  it.skipIf(!HAS_MMEL)("search can keep only one aircraft type's MMEL rows", async () => {
    const { json } = await call("search", { query: "generator drive", aircraftType: "B737NG" });
    const reliefs = (json as unknown as { mmelReliefs: { id: string; item: string; aircraftType: string }[] }).mmelReliefs;
    expect(reliefs.length).toBeGreaterThan(0);
    expect(reliefs.every((r) => r.aircraftType === "B737NG" && r.id.startsWith(`B737NG/${r.item}/`))).toBe(true);
    const first = reliefs[0]!;
    const detail = (await call("mel_item", { aircraftType: first.aircraftType, item: first.item })).json;
    expect(detail.reliefs).toEqual(expect.arrayContaining([expect.objectContaining({
      id: first.id, pageAsset: expect.stringMatching(/^PAGE\/B737NG\//),
    })]));
    const pump = (await call("mel_item", { aircraftType: "B737NG", item: "28-02" })).json;
    expect(pump.procedures).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "M", text: expect.any(String) })]));
  });

  it("open_asset returns a real image the model can look at", async () => {
    const { res } = await call("open_asset", { assetId: "AST-0003" });
    const image = res.content.find((c) => c.type === "image");
    expect(image?.mimeType).toBe("image/png");
    expect(Buffer.from(image?.data ?? "", "base64").subarray(1, 4).toString()).toBe("PNG");
  });

  it("open_asset returns a voice note as its transcript", async () => {
    const { json } = await call("open_asset", { assetId: "AST-0007" });
    expect(String(json.content)).toContain("GEN one drive light");
  });

  it("get_evidence and search connect a write-up to its files", async () => {
    const ev = (await call("get_evidence", { subjectId: "TL-0003" })).json as unknown as { assetId: string }[];
    expect(ev.map((e) => e.assetId)).toEqual(expect.arrayContaining(["AST-0007", "AST-0008"]));
    const hits = (await call("search", { query: "drive light oil temperature" })).json as unknown as { writeUps: { id: string }[] };
    expect(hits.writeUps.map((h) => h.id)).toContain("TL-0003");
  });

  it("run_cypher refuses writes and leaves the store unchanged", async () => {
    const { res } = await call("run_cypher", { query: "CREATE (:Aircraft {id: 'HACK'})" });
    expect(res.isError).toBe(true);
    const n = conn.query("MATCH (a:Aircraft {id: 'HACK'}) RETURN count(a) AS n").rows[0]?.n;
    expect(Number(n)).toBe(0);
  });

  it("run_cypher answers read-only questions", async () => {
    const { json } = await call("run_cypher", {
      query: "MATCH (a:Asset) WHERE a.kind <> 'page' RETURN a.kind AS kind, count(*) AS n ORDER BY kind",
    });
    expect((json.rows as { kind: string }[]).map((r) => r.kind)).toEqual(["audio", "document", "image", "video"]);
  });

  it("rejects input that does not match the schema", async () => {
    const { res } = await call("check_flight", { flight: "DG101" });
    expect(res.isError).toBe(true);
  });

  it("record_decision writes a Decision linked to its subject and citations", async () => {
    const { json } = await call("record_decision", {
      subjectId: "DG101-20261130",
      verdict: "HOLD_FOR_ENGINEERING",
      summary: "Hold DG101: TL-0003 open and ETOPS lost with the APU deferred.",
      citedIds: ["TL-0003", "DEF-0001", "B737NG/24-01-02", "NOT-A-NODE"],
    });
    expect(json.notFound).toEqual(["NOT-A-NODE"]);
    const row = conn.query(
      `MATCH (d:Decision {id: $id})-[:DECIDES]->(f:Flight)
       RETURN f.id AS flight, COUNT { (d)-[:CITES]->() } AS cites`,
      { id: json.decisionId as string },
    ).rows[0];
    expect(row).toEqual({ flight: "DG101-20261130", cites: 3 });
  });
});
