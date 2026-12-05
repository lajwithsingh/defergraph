import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildInto } from "../src/build.js";
import { openStore, rehearse, type Connection } from "../src/db.js";
import {
  computeInoperative,
  DispatchError,
  evaluateDispatch,
  rehearseDeferral,
  stageDeferral,
  type DispatchReport,
} from "../src/engine.js";
import { DATA_DIR, MMEL_DIR } from "../src/paths.js";

const AS_OF = "2026-11-28";
/** DG-B738-01 has an open write-up (TL-0003) from 29 November; tests that expect GO use a day before it. */
const BEFORE_TL3 = "2026-11-27";
/** The full-MMEL tests need `npm run mmel`; without it they are skipped. */
const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));
let conn: Connection;

beforeAll(() => {
  conn = openStore(":memory:").conn;
  buildInto(conn, DATA_DIR, HAS_MMEL ? MMEL_DIR : null);
});

const codes = (r: DispatchReport, level?: string) =>
  r.findings.filter((f) => !level || f.level === level).map((f) => f.code);

/** Evaluate with extra deferrals staged inside a transaction that is rolled back. */
function withDeferrals(aircraftId: string, typeId: string, items: [string, string][], caps: string[] = []) {
  return rehearse(conn, () => {
    items.forEach(([melAta, unit], i) =>
      stageDeferral(conn, aircraftId, typeId, `DEF-T${i}`, { melAta, unit, discoveredOn: AS_OF }),
    );
    return evaluateDispatch(conn, aircraftId, { asOf: AS_OF, plannedCapabilities: caps });
  });
}

describe("schema", () => {
  it("rejects a duplicate system id", () => {
    expect(() => conn.query("CREATE (:System {id: 'B737NG/APU', typeId: 'B737NG', name: 'dup'})")).toThrow(/uniqueness/i);
  });

  it("rejects a MEL item without required properties", () => {
    expect(() => conn.query("CREATE (:MelItem {id: 'X/00-00', typeId: 'X'})")).toThrow();
  });
});

describe("737NG", () => {
  it("is GO for a standard flight with the APU deferred", () => {
    const r = evaluateDispatch(conn, "DG-B738-01", { asOf: BEFORE_TL3 });
    expect(r.verdict).toBe("GO");
    const byId = new Map(r.inoperative.map((s) => [s.id, s]));
    expect(byId.get("B737NG/APU-GEN")?.cause.kind).toBe("DEPENDENCY");
    expect(codes(r, "ACTION")).toContain("CONSIDERED_INOPERATIVE");
  });

  it("is NO-GO for ETOPS, with the chain from the APU deferral to the APU generator", () => {
    const r = evaluateDispatch(conn, "DG-B738-01", { asOf: AS_OF, plannedCapabilities: ["ETOPS"] });
    expect(r.verdict).toBe("NO_GO");
    const etops = r.findings.find((f) => f.code === "CAPABILITY_LOST" && f.message.startsWith("ETOPS is"));
    expect(etops?.level).toBe("NO_GO");
    expect(etops?.evidence).toEqual(expect.arrayContaining(["DEF-0001", "B737NG/APU", "B737NG/APU-GEN"]));
  });

  it("treats ETOPS beyond 120 minutes as ETOPS", () => {
    const r = evaluateDispatch(conn, "DG-B738-01", { asOf: AS_OF, plannedCapabilities: ["ETOPS_BEYOND_120"] });
    expect(r.plannedCapabilities).toEqual(["ETOPS", "ETOPS_BEYOND_120"]);
    expect(r.verdict).toBe("NO_GO");
  });

  it("what-if: deferring IDG-1 breaks the generator relief condition, and the store is unchanged", () => {
    const res = rehearseDeferral(
      conn,
      "DG-B738-01",
      { melAta: "24-01-02", unit: "IDG-1", discoveredOn: BEFORE_TL3 },
      { asOf: BEFORE_TL3 },
    );
    expect(res.before.verdict).toBe("GO");
    expect(res.after.verdict).toBe("NO_GO");
    const broken = res.after.findings.find((f) => f.code === "PREREQUISITE_INOPERATIVE");
    expect(broken?.evidence).toEqual(["B737NG/24-01-02", "DEF-0001", "B737NG/APU", "B737NG/APU-GEN"]);
    expect(res.deferralsAfterRollback).toBe(res.before.openDeferrals.length);
    expect(computeInoperative(conn, "DG-B738-01").has("B737NG/IDG-1")).toBe(false);
  });

  it("cascades through the pneumatic ducts: bleed 1 + isolation valve + APU lose the left pack", () => {
    // DG-B738-02 has no open deferrals, so every inoperative system comes from the staged ones.
    const r = withDeferrals("DG-B738-02", "B737NG", [
      ["36-05-02", "ENG1-BLEED"],
      ["36-01-03", "ISOL-VALVE"],
      ["49-01", "APU"],
    ]);
    const byId = new Map(r.inoperative.map((s) => [s.id, s]));
    expect(byId.get("B737NG/XFEED-R-TO-L")?.cause.kind).toBe("DEPENDENCY");
    expect(byId.get("B737NG/DUCT-L")?.cause.lostGroup).toEqual(
      expect.arrayContaining(["B737NG/ENG1-BLEED", "B737NG/APU-BLEED", "B737NG/XFEED-R-TO-L"]),
    );
    expect(byId.get("B737NG/PACK-L")?.cause.round).toBeGreaterThan(byId.get("B737NG/DUCT-L")?.cause.round ?? 99);
    expect(byId.has("B737NG/PACK-R")).toBe(false);
    const pack = r.findings.find((f) => f.code === "CONSIDERED_INOPERATIVE" && f.evidence[0] === "B737NG/21-01-01-01");
    expect(pack?.evidence.at(-1)).toBe("B737NG/PACK-L");
    expect(r.lostCapabilities.map((c) => c.id)).toContain("KNOWN_ICING");
  });

  it("refuses a deferral for a unit the MEL item does not govern", () => {
    expect(() =>
      rehearseDeferral(conn, "DG-B738-01", { melAta: "24-01-02", unit: "PACK-L" }, { asOf: AS_OF }),
    ).toThrow(DispatchError);
  });

  it("refuses a second open deferral on the same unit", () => {
    expect(() => rehearseDeferral(conn, "DG-B738-01", { melAta: "49-01", unit: "APU" }, { asOf: AS_OF })).toThrow(
      /already has open deferral/,
    );
  });

  it("is NO-GO for a capability the tail is not certified for", () => {
    const r = evaluateDispatch(conn, "DG-B738-02", { asOf: AS_OF, plannedCapabilities: ["ETOPS"] });
    expect(codes(r, "NO_GO")).toEqual(["CAPABILITY_NOT_CERTIFIED"]);
  });
});

describe("A320ceo", () => {
  it("is NO-GO when a deferral has expired", () => {
    const r = evaluateDispatch(conn, "DG-A320-02", { asOf: AS_OF });
    expect(r.verdict).toBe("NO_GO");
    expect(codes(r, "NO_GO")).toEqual(["DEFERRAL_EXPIRED"]);
  });

  it("is GO on the last day of the autopilot deferral", () => {
    expect(evaluateDispatch(conn, "DG-A320-02", { asOf: "2026-11-25" }).verdict).toBe("GO");
  });

  it("what-if: a generator alone keeps the aircraft dispatchable but removes ETOPS", () => {
    const res = rehearseDeferral(conn, "DG-A320-01", { melAta: "24-20-01", unit: "GEN-1", discoveredOn: AS_OF }, { asOf: AS_OF });
    expect(res.after.verdict).toBe("GO");
    expect(res.newlyLostCapabilities).toEqual(expect.arrayContaining(["ETOPS", "ETOPS_BEYOND_120"]));
  });

  it("a generator plus the APU is NO-GO: the generator relief needs the APU generator", () => {
    const r = withDeferrals("DG-A320-01", "A320CEO", [
      ["49-10-01", "APU"],
      ["24-20-01", "GEN-1"],
    ]);
    expect(r.verdict).toBe("NO_GO");
    expect(codes(r, "NO_GO")).toContain("PREREQUISITE_INOPERATIVE");
  });

  it("losing both packs is below minimum and leaves pressurization with no relief", () => {
    const r = withDeferrals("DG-A320-01", "A320CEO", [
      ["21-52-01", "PACK-1"],
      ["21-52-01", "PACK-2"],
    ]);
    expect(r.verdict).toBe("NO_GO");
    expect(codes(r, "NO_GO")).toEqual(expect.arrayContaining(["BELOW_MINIMUM_EQUIPMENT", "NO_MEL_RELIEF"]));
    const noRelief = r.findings.find((f) => f.code === "NO_MEL_RELIEF");
    expect(noRelief?.evidence.at(-1)).toBe("A320CEO/PRESSURIZATION");
  });

  it("rejects an unknown aircraft", () => {
    expect(() => evaluateDispatch(conn, "NOPE", { asOf: AS_OF })).toThrow(DispatchError);
  });
});

describe.skipIf(!HAS_MMEL)("full MMEL", () => {
  const count = (cypher: string, params = {}) => Number(conn.query(cypher, params).rows[0]?.n ?? 0);

  it("loads hundreds of real items per type, every curated one verified", () => {
    expect(count("MATCH (m:MelItem {typeId: 'B737NG'}) RETURN count(m) AS n")).toBeGreaterThan(800);
    expect(count("MATCH (m:MelItem {typeId: 'A320CEO'}) RETURN count(m) AS n")).toBeGreaterThan(500);
    expect(count("MATCH (m:MelItem {origin: 'curated'}) WHERE m.verification <> 'verified' RETURN count(m) AS n")).toBe(0);
    expect(count("MATCH (m:MelItem {origin: 'curated'})-[:SELECTED_RELIEF]->(:Relief) RETURN count(m) AS n")).toBe(29);
  });

  it("reads real limits from the remarks", () => {
    const pack = conn.query(
      `MATCH (:MelItem {id: 'B737NG/21-01-01-01'})-[:SELECTED_RELIEF]->(r:Relief)
       RETURN r.maxFlightLevel AS fl, COLLECT { MATCH (r)-[:PROHIBITS]->(c) RETURN c.id } AS caps`,
    ).rows[0];
    expect(pack?.fl).toBe(250);
    expect(pack?.caps).toEqual(expect.arrayContaining(["ETOPS", "ETOPS_BEYOND_120"]));
  });

  it("puts every maintenance step before every operations step", () => {
    const r = evaluateDispatch(conn, "DG-B738-01", { asOf: AS_OF });
    expect(r.procedures.length).toBeGreaterThan(0);
    expect(r.procedures.map((p) => p.kind).join("")).toMatch(/^M*O*$/);
  });

  it("can rehearse any real MMEL item by unit number", () => {
    const item = conn.query(
      `MATCH (m:MelItem {typeId: 'B737NG', origin: 'mmel'}) WHERE m.installed >= 2
       RETURN m.ata AS ata ORDER BY ata LIMIT 1`,
    ).rows[0];
    const res = rehearseDeferral(conn, "DG-B738-02", { melAta: String(item?.ata), unit: "2", discoveredOn: AS_OF }, { asOf: AS_OF });
    expect(res.newlyInoperative).toEqual([`B737NG/${item?.ata}#2`]);
    expect(res.deferralsAfterRollback).toBe(0);
  });

  it("follows MMEL 'considered inoperative' links across two items", () => {
    // 36-11-08 -> "APU leak detection loop" (36-22-17) -> "APU air supply system" (36-12-01)
    const r = withDeferrals("DG-A320-02", "A320CEO", [["36-11-08", "1"]]);
    const byId = new Map(r.inoperative.map((s) => [s.id, s]));
    const hop1 = byId.get("A320CEO/36-22-17#1");
    const hop2 = byId.get("A320CEO/36-12-01#1");
    expect(hop1?.cause.kind).toBe("CONSIDERED_INOP");
    expect(hop2?.cause.melItemId).toBe("A320CEO/36-22-17");
    expect(hop2!.cause.round).toBeGreaterThan(hop1!.cause.round);
    const finding = r.findings.find((f) => f.evidence.at(-1) === "A320CEO/36-12-01#1");
    expect(finding?.evidence).toEqual(
      expect.arrayContaining(["DEF-T0", "A320CEO/36-11-08", "A320CEO/36-22-17", "A320CEO/36-12-01#1"]),
    );
  });

  it("feeds a generated item into the curated engineering model", () => {
    // 36-11-06 says the associated bleed air supply system is considered inoperative.
    const r = withDeferrals("DG-A320-02", "A320CEO", [["36-11-06", "1"]]);
    const bleed = r.inoperative.find((s) => s.id === "A320CEO/ENG1-BLEED");
    expect(bleed?.cause.melItemId).toBe("A320CEO/36-11-06");
    expect(r.lostCapabilities.map((c) => c.id)).toEqual(expect.arrayContaining(["KNOWN_ICING"]));
  });

  it("checks linked relief conditions: the A320 generator relief needs the APU generator item", () => {
    const link = conn.query(
      `MATCH (:MelItem {id: 'A320CEO/24-20-01'})-[:SELECTED_RELIEF]->(:Relief)-[q:REQUIRES_ITEM]->(t:MelItem)
       RETURN t.id AS t, q.hard AS hard`,
    ).rows;
    expect(link).toEqual(expect.arrayContaining([{ t: "A320CEO/24-20-02", hard: true }]));
  });

  it("finds relief rows by free text", () => {
    const rows = conn.query(
      `MATCH (r:Relief) SEARCH r IN (FULLTEXT INDEX relief_text FOR 'APU generator' LIMIT 5) SCORE AS score
       RETURN r.id AS id, score`,
    ).rows;
    expect(rows.length).toBeGreaterThan(0);
  });
});
