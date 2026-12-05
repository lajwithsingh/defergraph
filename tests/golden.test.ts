/**
 * Golden verdicts for the eight curated flights (IMPLEMENTATION.md section 1.3).
 * Any engine change that moves one of these shows up here at once.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildInto } from "../src/build.js";
import { openStore, type Connection } from "../src/db.js";
import { evaluateFlight } from "../src/engine.js";
import { DATA_DIR, MMEL_DIR } from "../src/paths.js";

const AS_OF = "2026-11-29";
const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));

const GOLDEN: Record<string, { aircraft: string; verdict: string; findings: string[] }> = {
  "DG100-20261126": { aircraft: "DG-B738-01", verdict: "NO_GO", findings: ["ACTION:CONSIDERED_INOPERATIVE", "NO_GO:OPEN_WRITE_UP"] },
  "DG101-20261130": {
    aircraft: "DG-B738-01",
    verdict: "NO_GO",
    findings: ["ACTION:CONSIDERED_INOPERATIVE", "ACTION:DEFERRAL_DUE_TODAY", "NO_GO:CAPABILITY_LOST", "NO_GO:OPEN_WRITE_UP"],
  },
  "DG102-20261130": {
    aircraft: "DG-B738-01",
    verdict: "NO_GO",
    findings: ["ACTION:CONSIDERED_INOPERATIVE", "ACTION:DEFERRAL_DUE_TODAY", "NO_GO:OPEN_WRITE_UP"],
  },
  "DG104-20261129": { aircraft: "DG-B738-01", verdict: "NO_GO", findings: ["ACTION:CONSIDERED_INOPERATIVE", "NO_GO:OPEN_WRITE_UP"] },
  "DG201-20261129": { aircraft: "DG-B738-02", verdict: "GO", findings: [] },
  "DG310-20261127": { aircraft: "DG-A320-01", verdict: "GO", findings: [] },
  "DG311-20261129": { aircraft: "DG-A320-01", verdict: "GO", findings: [] },
  "DG402-20261129": { aircraft: "DG-A320-02", verdict: "NO_GO", findings: ["NO_GO:DEFERRAL_EXPIRED"] },
};

let conn: Connection;

beforeAll(() => {
  conn = openStore(":memory:").conn;
  buildInto(conn, DATA_DIR, HAS_MMEL ? MMEL_DIR : null);
}, 120_000);

describe("golden verdicts", () => {
  for (const [flightId, want] of Object.entries(GOLDEN)) {
    it(`${flightId} stays ${want.verdict}`, () => {
      const r = evaluateFlight(conn, flightId, { asOf: AS_OF });
      const findings = [...new Set(r.findings.filter((f) => f.level !== "INFO").map((f) => `${f.level}:${f.code}`))].sort();
      expect({ aircraft: r.aircraftId, verdict: r.verdict, findings }).toEqual(want);
    });
  }
});
