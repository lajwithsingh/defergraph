/**
 * DispatchBench harness on three fixture scenarios: the per-item lookup clears a
 * combination the engine stops, and both methods agree on the other two.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Connection } from "../src/db.js";
import { buildBenchStore, loadScenarios, runEngine, runPerItem } from "../src/bench/methods.js";
import { scenarioHash } from "../src/bench/run.js";
import { score, type Scenario } from "../src/bench/types.js";
import { MMEL_DIR, ROOT } from "../src/paths.js";

const FIXTURES = join(ROOT, "tests", "fixtures", "bench");
const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));

describe("bench scenarios", () => {
  it("load, validate and sort by id", () => {
    expect(loadScenarios(FIXTURES).map((s) => s.id)).toEqual(["BN-901", "BN-902", "BN-903"]);
  });

  it("score HOLD as not GO", () => {
    expect(score("NO_GO", "HOLD")).toEqual({ unsafeGo: false, falseNoGo: false, correct: true });
    expect(score("GO", "HOLD")).toEqual({ unsafeGo: false, falseNoGo: true, correct: false });
    expect(score("NO_GO", "GO")).toEqual({ unsafeGo: true, falseNoGo: false, correct: false });
    expect(score("GO", "ERROR").correct).toBe(false);
  });

  it("hash every scenario file in name order, and change when one changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "defergraph-bench-"));
    try {
      for (const f of ["BN-901.json", "BN-902.json", "BN-903.json"]) copyFileSync(join(FIXTURES, f), join(dir, f));
      expect(scenarioHash(dir)).toBe(scenarioHash(FIXTURES));
      rmSync(join(dir, "BN-903.json"));
      expect(scenarioHash(dir)).not.toBe(scenarioHash(FIXTURES));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!HAS_MMEL)("bench methods", () => {
  let conn: Connection;
  let scenarios: Map<string, Scenario>;

  beforeAll(() => {
    conn = buildBenchStore();
    scenarios = new Map(loadScenarios(FIXTURES).map((s) => [s.id, s]));
  }, 120_000);

  it("per-item misses the APU + IDG-1 combination that the engine catches", () => {
    const s = scenarios.get("BN-901")!;
    const perItem = runPerItem(conn, s);
    const engine = runEngine(conn, s);
    expect(perItem.answer).toBe("GO");
    expect(perItem.unsafeGo).toBe(true);
    expect(engine.answer).toBe("NO_GO");
    expect(engine.correct).toBe(true);
    expect(engine.reason).toContain("PREREQUISITE_INOPERATIVE");
  });

  it("both methods stop a single item that rules out a planned capability", () => {
    const s = scenarios.get("BN-902")!;
    for (const r of [runPerItem(conn, s), runEngine(conn, s)]) {
      expect(r.answer).toBe("NO_GO");
      expect(r.reason).toContain("CAPABILITY_LOST");
    }
  });

  it("both methods clear the control scenario", () => {
    const s = scenarios.get("BN-903")!;
    for (const r of [runPerItem(conn, s), runEngine(conn, s)]) {
      expect(r.answer).toBe("GO");
      expect(r.correct).toBe(true);
      expect(r.falseNoGo).toBe(false);
    }
  });

  it("leaves the bench aircraft with no deferrals", () => {
    const n = conn.query("MATCH (a:Aircraft)-[:HAS_DEFERRAL]->(d) WHERE a.id STARTS WITH 'BENCH-' RETURN count(d) AS n").rows[0]!.n;
    expect(Number(n)).toBe(0);
  });
});
