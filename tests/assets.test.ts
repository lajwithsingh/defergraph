import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { validateAssets } from "../src/assets.js";
import { buildInto } from "../src/build.js";
import { loadDataset, type Dataset } from "../src/dataset.js";
import { openStore, type Connection } from "../src/db.js";
import { evaluateFlight, getEvidence, rehearseDeferral, searchEvidence } from "../src/engine.js";
import { DATA_DIR, MMEL_DIR, ROOT } from "../src/paths.js";

const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));
const HAS_PAGES = HAS_MMEL && existsSync(join(ROOT, "sources", "pages", "b737ng", "p300.webp"));
let conn: Connection;

beforeAll(() => {
  conn = openStore(":memory:").conn;
  buildInto(conn, DATA_DIR, HAS_MMEL ? MMEL_DIR : null);
});

const fresh = (): Dataset => loadDataset(DATA_DIR);

describe("evidence files", () => {
  it("every manifest entry has a file on disk, a hash and links that resolve", () => {
    const ds = fresh();
    expect(ds.assets.length).toBeGreaterThanOrEqual(14);
    expect(ds.assets.every((a) => a.exists && a.sha256?.length === 64 && (a.sizeBytes ?? 0) > 0)).toBe(true);
    expect(validateAssets(ds, ds.assets)).toEqual([]);
    expect(new Set(ds.assets.map((a) => a.kind))).toEqual(new Set(["audio", "image", "video", "document"]));
  });

  it("catches a missing file and a link to nothing", () => {
    const ds = fresh();
    ds.assets[0]!.exists = false;
    ds.assets[1]!.links.push({ rel: "SHOWS", label: "System", id: "NOT-A-SYSTEM" });
    const messages = validateAssets(ds, ds.assets).map((i) => i.message);
    expect(messages.some((m) => m.startsWith("file not found"))).toBe(true);
    expect(messages.some((m) => m.includes("NOT-A-SYSTEM"))).toBe(true);
  });

  it("stores paths and hashes, never file bytes", () => {
    const row = conn.query("MATCH (a:Asset {id: 'AST-0001'}) RETURN a.path AS path, a.mime AS mime, a.sha256 AS sha").rows[0];
    expect(row).toMatchObject({ path: "assets/audio/TL-0001-captain-apu.wav", mime: "audio/wav" });
    expect(String(row?.sha)).toHaveLength(64);
  });
});

describe("connected evidence", () => {
  it("collects every file behind a deferral, including files on the write-up that led to it", () => {
    const ev = getEvidence(conn, "DEF-0001");
    const ids = ev.map((e) => e.assetId);
    expect(ids).toEqual(expect.arrayContaining(["AST-0001", "AST-0002", "AST-0003", "AST-0004"]));
    const voice = ev.find((e) => e.assetId === "AST-0001");
    expect(voice?.via).toEqual(["AST-0001", "ATTACHED_TO", "TL-0001", "RESULTED_IN", "DEF-0001"]);
  });

  it.skipIf(!HAS_PAGES)("includes the MMEL page snapshot behind the relief being applied", () => {
    const page = getEvidence(conn, "DEF-0001").find((e) => e.kind === "page");
    expect(page?.path).toBe("sources/pages/b737ng/p300.webp");
    expect(page?.via).toContain("B737NG/49-01/R1");
  });

  it("finds the voice note for a spoken description of the fault", () => {
    const hits = searchEvidence(conn, "generator drive light high temperature");
    expect(hits.files.map((h) => h.id)).toContain("AST-0007");
    expect(hits.writeUps.map((h) => h.id)).toContain("TL-0003");
  });

  it("connects a flight to its recordings and its write-ups' files", () => {
    const ids = getEvidence(conn, "DG104-20261129").map((e) => e.assetId);
    expect(ids).toEqual(expect.arrayContaining(["AST-0007", "AST-0008"]));
  });
});

describe("flight dispatch with the tech log", () => {
  it("holds DG101 to Honolulu: an open write-up and no ETOPS", () => {
    const r = evaluateFlight(conn, "DG101-20261130");
    expect(r.flight.plannedCapabilities).toContain("ETOPS");
    expect(r.verdict).toBe("NO_GO");
    const codes = r.findings.filter((f) => f.level === "NO_GO").map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(["OPEN_WRITE_UP", "CAPABILITY_LOST"]));
  });

  it("deferring the write-up clears it, but the generator relief still fails because the APU is deferred", () => {
    const res = rehearseDeferral(
      conn,
      "DG-B738-01",
      { melAta: "24-01-02", unit: "IDG-1", techLogId: "TL-0003", discoveredOn: "2026-11-29" },
      { asOf: "2026-11-29", plannedCapabilities: ["RVSM"] },
    );
    const codes = res.after.findings.filter((f) => f.level === "NO_GO").map((f) => f.code);
    expect(codes).not.toContain("OPEN_WRITE_UP");
    expect(codes).toContain("PREREQUISITE_INOPERATIVE");
    // Rolled back: the write-up is open again in the store.
    const status = conn.query("MATCH (t:TechLogEntry {id: 'TL-0003'}) RETURN t.status AS s").rows[0]?.s;
    expect(status).toBe("OPEN");
  });

  it("clears DG201 on the aircraft with nothing open", () => {
    expect(evaluateFlight(conn, "DG201-20261129").verdict).toBe("GO");
  });
});
