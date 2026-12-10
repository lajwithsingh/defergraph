import { beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildInto } from "../src/build.js";
import { loadDataset, validateDataset } from "../src/dataset.js";
import { openStore, type Connection } from "../src/db.js";
import { DATA_DIR, MMEL_DIR } from "../src/paths.js";
import { aircraftDefects, fleetSchedule, swapCandidates, swapOptions } from "../src/schedule.js";
import { compareRecovery, inspectRecovery, previewRecovery } from "../src/recovery.js";
import { evaluateFlight } from "../src/engine.js";

const TODAY = "2026-11-29";
const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));
let conn: Connection;

beforeAll(() => {
  conn = openStore(":memory:").conn;
  buildInto(conn, DATA_DIR, HAS_MMEL ? MMEL_DIR : null);
}, 120_000);

describe("schedule data", () => {
  it("joins up: every aircraft departs from where it last landed, with at least 45 minutes on the ground", () => {
    const issues = validateDataset(loadDataset(DATA_DIR)).filter((i) => /departs|turnaround|arrives/.test(i.message));
    expect(issues).toEqual([]);
  });

  it("catches a flight that leaves from the wrong airport or before the aircraft lands", () => {
    const ds = structuredClone(loadDataset(DATA_DIR));
    const leg = ds.fleet.flights.find((f) => f.id === "DG105-20261130")!;
    leg.from = "KSEA";
    const prev = ds.fleet.flights.find((f) => f.id === "DG142-20261129")!;
    prev.arrives = "2026-11-30T19:00:00Z";
    const messages = validateDataset(ds).filter((i) => i.severity === "error").map((i) => `${i.where}: ${i.message}`);
    expect(messages.some((m) => m.startsWith("fleet/DG105-20261130: departs KSEA but DG-B738-01 is at KLAX"))).toBe(true);
    expect(messages.some((m) => m.startsWith("fleet/DG121-20261130: departs before DG142-20261129 arrives"))).toBe(true);
  });
});

describe("fleet schedule", () => {
  it("lists all 10 aircraft with their flights over 3 days, each checked", () => {
    const rows = fleetSchedule(conn, TODAY, 3, TODAY);
    expect(rows).toHaveLength(10);
    const b4 = rows.find((r) => r.aircraftId === "DG-B738-04")!;
    expect(b4.legs.map((l) => l.number)).toEqual(["DG141", "DG142", "DG121", "DG122", "DG143", "DG144"]);
    const dg121 = b4.legs.find((l) => l.number === "DG121")!;
    expect(dg121.verdict).toBe("NO_GO");
    expect(dg121.reasons).toContain("NO_GO:CAPABILITY_LOST");
    // Short flights on the same aircraft are fine: the APU only matters for ETOPS.
    expect(b4.legs.find((l) => l.number === "DG143")!.verdict).toBe("GO");
    for (const r of rows) for (let i = 1; i < r.legs.length; i++) expect(r.legs[i]!.departs > r.legs[i - 1]!.departs).toBe(true);
  });

  it("shows a completed flight as flown, not as a dispatch question", () => {
    const b1 = fleetSchedule(conn, TODAY, 3, TODAY).find((r) => r.aircraftId === "DG-B738-01")!;
    expect(b1.legs.find((l) => l.number === "DG104")!.verdict).toBe("FLOWN");
  });
});

describe("swaps", () => {
  it("finds only same-type aircraft on the ground at the airport in time", () => {
    const { candidates, notInPlace } = swapCandidates(conn, "DG121-20261130");
    expect(candidates.map((c) => c.aircraftId)).toEqual(["DG-B738-05"]);
    expect(candidates[0]!.at).toBe("KLAX");
    expect(candidates[0]!.groundMinutes).toBeGreaterThanOrEqual(45);
    expect(notInPlace).toContain("DG-B738-03"); // at KSFO
    expect(notInPlace).not.toContain("DG-A320-01"); // another type is never a candidate
  });

  it("swaps DG121 to DG-B738-05 at KLAX with every moved flight able to go, and changes nothing", () => {
    const r = swapOptions(conn, "DG121-20261130", { asOf: TODAY });
    expect(r.verdictNow).toBe("NO_GO");
    expect(r.storeUnchanged).toBe(true);
    expect(r.options).toHaveLength(1);
    const o = r.options[0]!;
    expect(o.outcome).toBe("full");
    expect(o.gives.map((g) => `${g.number}:${g.verdict}`)).toEqual(["DG121:GO", "DG122:GO", "DG143:GO", "DG144:GO"]);
    expect(o.takes.map((g) => `${g.number}:${g.verdict}`)).toEqual(["DG153:GO", "DG154:GO", "DG155:GO", "DG156:GO"]);
    expect(o.takes.every((t) => t.aircraftId === "DG-B738-04")).toBe(true);
  });

  it("reports a partial swap when the target can go and downstream flights are on hold", () => {
    const fixture = openStore(":memory:").conn;
    buildInto(fixture, DATA_DIR, null);
    fixture.query(
      `MATCH (:Deferral {id: 'DEF-0005'})-[:AGAINST]->(item:MelItem)
       CREATE (item)-[:SELECTED_RELIEF]->(relief:Relief {id: 'fixture-relief'})
       CREATE (relief)-[:CONSIDERS_INOP_ITEM {hard: false, confidence: 0.5, phrase: 'fixture condition'}]->(item)`,
    );

    const result = swapOptions(fixture, "DG121-20261130", { asOf: TODAY });
    const swap = result.options[0]!;
    expect(swap.gives.find((leg) => leg.number === "DG121")?.verdict).toBe("GO");
    expect(swap.takes.map((leg) => `${leg.number}:${leg.verdict}`)).toEqual([
      "DG153:HOLD", "DG154:HOLD", "DG155:HOLD", "DG156:HOLD",
    ]);
    expect(swap.outcome).toBe("partial");
    expect(swap.summary).toContain("DG153, DG154, DG155, DG156 on hold");
    expect(swap.plain).toContain(swap.summary);
    expect(result.storeUnchanged).toBe(true);
  }, 30_000);

  it("calls a swap partial when it only moves the problem to the other aircraft's flights", () => {
    const r = swapOptions(conn, "DG402-20261129", { asOf: TODAY });
    expect(r.options.map((o) => `${o.aircraftId}:${o.outcome}`)).toEqual(["DG-A320-03:partial"]);
    // DG-A320-02's expired deferral grounds it for anything it takes over.
    expect(r.options[0]!.takes.every((t) => t.verdict === "NO_GO")).toBe(true);
    expect(r.storeUnchanged).toBe(true);
  });

  it("DG101 can only be saved by DG-B738-03, which is ETOPS-certified and at KSFO", () => {
    const r = swapOptions(conn, "DG101-20261130", { asOf: TODAY });
    expect(r.options.map((o) => o.aircraftId)).toEqual(["DG-B738-03"]);
    expect(r.options[0]!.gives.find((g) => g.number === "DG101")!.verdict).toBe("GO");
  });
});

describe("recovery comparison", () => {
  it("compares repairs and swaps over the same flights and rolls back inspection too", () => {
    const flightId = "DG101-20261130";
    const downstream = "DG133-20261130";
    const result = compareRecovery(conn, flightId, TODAY);
    const swap = result.plans.find((plan) => plan.kind === "tail_swap")!;
    const repair = result.plans.find((plan) => plan.id === "repair:DEF-0001,TL-0003")!;
    const fullRepair = result.plans.find((plan) => plan.id === result.recommendations.schedule)!;
    expect(swap.verdictAfter).toBe("GO");
    expect(repair.verdictAfter).toBe("GO");
    for (const plan of [swap, repair]) {
      expect(plan.flights.map((flight) => flight.id)).toEqual(result.baseline.map((flight) => flight.id));
    }
    expect(swap.newlyBlocked).toEqual(["DG133-20261130", "DG134-20261130", "DG135-20261201", "DG136-20261201"]);
    expect(repair.newlyBlocked).toEqual([]);
    expect(result.recommendations.flight).toBe(swap.id);
    expect(result.planOrder.flight[0]).toBe(swap.id);
    expect(result.planOrder.schedule[0]).toBe(fullRepair.id);
    expect([...result.planOrder.flight].sort()).toEqual(result.plans.map(({ id }) => id).sort());
    expect([...result.planOrder.schedule].sort()).toEqual(result.plans.map(({ id }) => id).sort());
    expect(fullRepair.id).toBe("repair:DEF-0001,DEF-0002,TL-0003");
    expect([swap.counts.GO, repair.counts.GO, fullRepair.counts.GO]).toEqual([3, 5, 7]);
    const withoutPump = previewRecovery(conn, flightId, repair.id, TODAY);
    expect(withoutPump.flights.filter((leg) => leg.verdict === "NO_GO").map((leg) => leg.number)).toEqual(["DG103", "DG106"]);
    expect(withoutPump.flights.find((leg) => leg.number === "DG103")?.blockers[0]?.evidence).toContain("DEF-0002");
    expect(() => previewRecovery(conn, flightId, "repair:DEF-0005", TODAY)).toThrow(/no longer available/);
    const affected = inspectRecovery(conn, flightId, swap.id, downstream, TODAY, (id) => evaluateFlight(conn, id, { asOf: TODAY }));
    expect(affected.aircraftId).toBe("DG-B738-01");
    expect(affected.findings.find((finding) => finding.code === "OPEN_WRITE_UP")?.evidence).toContain("TL-0003");
    expect(evaluateFlight(conn, downstream, { asOf: TODAY }).aircraftId).toBe("DG-B738-03");
    expect(evaluateFlight(conn, flightId, { asOf: TODAY }).verdict).toBe("NO_GO");
  }, 15_000);
});

describe("defects for the aircraft picture", () => {
  it("ties every open deferral and write-up to a system and its ATA chapter", () => {
    const d = aircraftDefects(conn, "DG-B738-01", TODAY).map((x) => `${x.kind}:${x.id}:${x.system}:${x.ata}`);
    expect(d).toEqual(["deferral:DEF-0001:APU:49", "deferral:DEF-0002:FUEL-CTR-R:28", "write-up:TL-0003:IDG-1:24"]);
    expect(aircraftDefects(conn, "DG-B738-05", TODAY)).toEqual([]);
  });
});
