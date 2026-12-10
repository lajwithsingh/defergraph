import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildInto } from "../src/build.js";
import { openStore, type Connection } from "../src/db.js";
import { addDays } from "../src/dataset.js";
import { listOpenDeferrals } from "../src/engine.js";
import { forecast, type ForecastRow } from "../src/forecast.js";
import { DATA_DIR, MMEL_DIR } from "../src/paths.js";

const FROM = "2026-11-26";
const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));
let conn: Connection;
let rows: ForecastRow[];

beforeAll(() => {
  conn = openStore(":memory:").conn;
  buildInto(conn, DATA_DIR, HAS_MMEL ? MMEL_DIR : null);
  rows = forecast(conn, FROM);
}, 120_000);

const cell = (aircraft: string, date: string) => rows.find((r) => r.aircraftId === aircraft)!.cells.find((c) => c.date === date)!;

describe("7-day fleet forecast", () => {
  it("has one row per aircraft and one cell per day", () => {
    expect(rows.map((r) => r.aircraftId)).toEqual(["DG-A320-01", "DG-A320-02", "DG-A320-03", "DG-A320-04", "DG-B738-01", "DG-B738-02", "DG-B738-03", "DG-B738-04", "DG-B738-05", "DG-B738-06"]);
    for (const r of rows) {
      expect(r.cells.map((c) => c.date)).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => addDays(FROM, i)));
    }
  });

  it("shows DG-A320-02 grounded by its expired deferral on 29 November", () => {
    const c = cell("DG-A320-02", "2026-11-29");
    expect(c.verdict).toBe("NO_GO");
    expect(c.reasons).toContain("NO_GO:DEFERRAL_EXPIRED");
    expect(c.flightIds).toEqual(["DG402-20261129", "DG403-20261129"]);
  });

  it("marks each open deferral on the day it falls due", () => {
    for (const r of rows) {
      for (const d of listOpenDeferrals(conn, r.aircraftId)) {
        const c = r.cells.find((x) => x.date === d.dueOn);
        if (c) expect(c.dueToday).toContain(d.id);
        for (const other of r.cells.filter((x) => x.date !== d.dueOn)) expect(other.dueToday).not.toContain(d.id);
      }
    }
    expect(cell("DG-B738-01", "2026-11-30").dueToday).toEqual(["DEF-0002"]);
  });

  it("takes the worst verdict of the day's flights, and keeps reasons sorted without INFO", () => {
    const c = cell("DG-B738-01", "2026-11-30");
    expect(c.flightIds).toEqual(["DG101-20261130", "DG102-20261130", "DG105-20261130"]);
    expect(c.verdict).toBe("NO_GO");
    expect(c.reasons).toContain("NO_GO:CAPABILITY_LOST");
    for (const r of rows) {
      for (const x of r.cells) {
        expect([...x.reasons].sort()).toEqual(x.reasons);
        expect(x.reasons.some((s) => s.startsWith("INFO:"))).toBe(false);
      }
    }
    expect(cell("DG-B738-02", "2026-11-29").verdict).toBe("GO");
  });

  it("honours the number of days", () => {
    expect(forecast(conn, FROM, 3)[0]!.cells).toHaveLength(3);
  });
});
