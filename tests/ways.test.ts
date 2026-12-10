import { beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildInto } from "../src/build.js";
import { openStore, type Connection } from "../src/db.js";
import { evaluateFlight, rehearseChanges } from "../src/engine.js";
import { DATA_DIR, MMEL_DIR } from "../src/paths.js";
import { waysToGo } from "../src/ways.js";

const AS_OF = "2026-11-29";
const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));
let conn: Connection;

beforeAll(() => {
  conn = openStore(":memory:").conn;
  buildInto(conn, DATA_DIR, HAS_MMEL ? MMEL_DIR : null);
}, 120_000);

/** Every way must be reproducible on its own: a fresh rehearsal or a tail-swap check gives the same verdict. */
function expectProved(flightId: string) {
  const res = waysToGo(conn, flightId, { asOf: AS_OF });
  const now = evaluateFlight(conn, flightId, { asOf: AS_OF });
  for (const w of res.ways) {
    if (w.kind === "repair") {
      const again = rehearseChanges(conn, now.aircraftId, { close: w.close, rectify: w.rectify }, {
        asOf: now.asOf,
        plannedCapabilities: now.flight.plannedCapabilities,
      });
      expect(again.after.verdict).toBe(w.verdictAfter);
      expect(w.steps).toBe(w.close.length + w.rectify.length);
    } else {
      expect(evaluateFlight(conn, flightId, { asOf: AS_OF, onAircraft: w.aircraftId! }).verdict).toBe(w.verdictAfter);
      expect(w.steps).toBe(1);
    }
    expect(["GO", "HOLD"]).toContain(w.verdictAfter);
  }
  return res;
}

describe("ways to GO", () => {
  it("finds the repairs DG101 needs, proves them, and leaves the store unchanged", () => {
    const res = expectProved("DG101-20261130");
    expect(res.verdictNow).toBe("NO_GO");
    expect(res.ways.length).toBeGreaterThanOrEqual(1);
    expect(res.storeUnchanged).toBe(true);
    // The APU is needed for ETOPS and the IDG 1 write-up grounds the aircraft. Of the other 737s only
    // DG-B738-03 is ETOPS-certified, clean and on the ground at KSFO in time (the schedule rules out the rest).
    expect(res.ways.map((w) => ({ kind: w.kind, close: w.close, rectify: w.rectify, aircraftId: w.aircraftId, verdictAfter: w.verdictAfter }))).toEqual([
      { kind: "tail_swap", close: [], rectify: [], aircraftId: "DG-B738-03", verdictAfter: "GO" },
      { kind: "repair", close: ["DEF-0001"], rectify: ["TL-0003"], aircraftId: undefined, verdictAfter: "GO" },
    ]);
    expect(res.ways[0]!.plain).toMatch(/DG-B738-03.*on the ground at KSFO/);
    expect(res.ways[1]!.plain).toMatch(/DEF-0001.*TL-0003.*DG101 can go/);
  });

  it("returns no ways for a flight that can already go", () => {
    const res = waysToGo(conn, "DG201-20261129", { asOf: AS_OF });
    expect(res.verdictNow).toBe("GO");
    expect(res.ways).toEqual([]);
    expect(res.tried).toBe(0);
  });

  it("repairs the expired deferral on DG402, or swaps to the A320 on the ground at EDDF", () => {
    const res = expectProved("DG402-20261129");
    expect(res.ways.some((w) => w.kind === "repair" && w.close.includes("DEF-0004"))).toBe(true);
    expect(res.ways.filter((w) => w.kind === "tail_swap").map((w) => w.aircraftId)).toEqual(["DG-A320-03"]);
    expect(res.storeUnchanged).toBe(true);
  });

  it("orders GO before HOLD, fewer steps first, repairs before swaps", () => {
    const res = expectProved("DG102-20261130");
    expect(res.ways.map((w) => `${w.kind}:${w.steps}`)).toEqual(["repair:1", "tail_swap:1"]);
  });

  it("never offers a superset of a way it already found", () => {
    for (const f of ["DG100-20261126", "DG101-20261130", "DG102-20261130", "DG402-20261129"]) {
      const repairs = waysToGo(conn, f, { asOf: AS_OF }).ways.filter((w) => w.kind === "repair").map((w) => new Set([...w.close, ...w.rectify]));
      for (const a of repairs) for (const b of repairs) if (a !== b) expect([...a].every((id) => b.has(id)) && a.size < b.size).toBe(false);
    }
    // Four full searches in a row: about 3.5 s alone, past the 5 s default when the whole suite runs in parallel.
  }, 30_000);

  it("stops at maxTries", () => {
    const res = waysToGo(conn, "DG101-20261130", { asOf: AS_OF, maxTries: 1 });
    // One repair rehearsal plus one tail-swap check.
    expect(res.tried).toBe(2);
  });
});
