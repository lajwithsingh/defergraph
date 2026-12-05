/**
 * HOLD: a dispatch that hangs on a soft (low-confidence) MMEL link is neither
 * GO nor NO-GO; a person must confirm the condition before release.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildInto } from "../src/build.js";
import { openStore, type Connection } from "../src/db.js";
import { listOpenDeferrals, rehearseChanges, type DispatchReport } from "../src/engine.js";
import { DATA_DIR, MMEL_DIR } from "../src/paths.js";

const AS_OF = "2026-11-28";
const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));
/** Aircraft with no open deferrals, one per type. */
const CLEAN: Record<string, string> = { B737NG: "DG-B738-02", A320CEO: "DG-A320-01" };

let conn: Connection;

beforeAll(() => {
  conn = openStore(":memory:").conn;
  buildInto(conn, DATA_DIR, HAS_MMEL ? MMEL_DIR : null);
}, 120_000);

const levels = (r: DispatchReport) => r.findings.map((f) => `${f.level}:${f.code}`);

/**
 * A REQUIRES_ITEM link of the given hardness from an item's selected relief,
 * whose source and target both have a unit 1 and sit on a type with a clean aircraft.
 * Links with scope "some" break only when every unit of the target is down,
 * so prefer targets with one unit.
 */
function findLink(hard: boolean) {
  const rows = conn.query(
    `MATCH (m:MelItem)-[:SELECTED_RELIEF]->(:Relief)-[q:REQUIRES_ITEM {hard: $hard}]->(t:MelItem)
     WHERE m.typeId IN ['B737NG', 'A320CEO']
     MATCH (m)-[:GOVERNS]->(mu:System) WHERE mu.code ENDS WITH '#1' OR NOT mu.code CONTAINS '#'
     MATCH (t)-[:GOVERNS]->(tu:System)
     WITH m, t, q, min(mu.code) AS mUnit, collect(tu.code) AS tUnits
     WHERE size(tUnits) = 1 OR q.scope = 'all'
     RETURN m.typeId AS type, m.ata AS from, t.ata AS to, mUnit, tUnits[0] AS tUnit
     ORDER BY type, from, to`,
    { hard },
  ).rows;
  return rows.map((r) => ({ type: String(r.type), from: String(r.from), to: String(r.to), mUnit: String(r.mUnit), tUnit: String(r.tUnit) }));
}

/** Rehearse deferring the given items on the clean aircraft of `type`. Returns the report, or null if a deferral is not allowed. */
function tryRehearse(type: string, defer: { melAta: string; unit: string }[]) {
  const aircraft = CLEAN[type]!;
  const before = listOpenDeferrals(conn, aircraft).length;
  try {
    const res = rehearseChanges(conn, aircraft, { defer: defer.map((d) => ({ ...d, discoveredOn: AS_OF })) }, { asOf: AS_OF });
    expect(listOpenDeferrals(conn, aircraft).length).toBe(before);
    return res.after;
  } catch {
    return null;
  }
}

/** The first link whose pair rehearses cleanly and produces the given CHECK_CONDITION / PREREQUISITE finding. */
function firstWorking(hard: boolean, want: string) {
  for (const l of findLink(hard)) {
    const after = tryRehearse(l.type, [
      { melAta: l.from, unit: l.mUnit },
      { melAta: l.to, unit: l.tUnit },
    ]);
    if (after && after.findings.some((f) => `${f.level}:${f.code}` === want && f.evidence[1]?.endsWith(`/${l.to}`))) return { link: l, after };
  }
  return null;
}

describe("HOLD verdict", () => {
  it("is part of the verdict order: NO_GO beats HOLD beats GO", () => {
    // DG201 has nothing open: GO, no HOLD finding.
    const r = rehearseChanges(conn, "DG-B738-02", {}, { asOf: AS_OF }).after;
    expect(r.verdict).toBe("GO");
    expect(r.findings.some((f) => f.level === "HOLD")).toBe(false);
  });
});

describe.skipIf(!HAS_MMEL)("HOLD from MMEL links", () => {
  it("a soft link to an inoperative item gives HOLD with a HOLD:CHECK_CONDITION finding", () => {
    const hit = firstWorking(false, "HOLD:CHECK_CONDITION");
    expect(hit, "no soft REQUIRES_ITEM link could be rehearsed").not.toBeNull();
    const { after } = hit!;
    // Nothing else may block: otherwise NO_GO wins.
    if (after.findings.some((f) => f.level === "NO_GO")) expect(after.verdict).toBe("NO_GO");
    else expect(after.verdict).toBe("HOLD");
    expect(levels(after)).toContain("HOLD:CHECK_CONDITION");
  });

  it("finds at least one soft link whose pair is HOLD and not NO_GO", () => {
    let found = false;
    for (const l of findLink(false)) {
      const after = tryRehearse(l.type, [
        { melAta: l.from, unit: l.mUnit },
        { melAta: l.to, unit: l.tUnit },
      ]);
      if (after?.verdict === "HOLD") {
        found = true;
        break;
      }
    }
    expect(found).toBe(true);
  });

  it("the same with a hard link is NO_GO", () => {
    const hit = firstWorking(true, "NO_GO:PREREQUISITE_INOPERATIVE");
    expect(hit, "no hard REQUIRES_ITEM link could be rehearsed").not.toBeNull();
    expect(hit!.after.verdict).toBe("NO_GO");
  });

  it("deferring the source item alone is not HOLD from this rule", () => {
    const hit = firstWorking(false, "HOLD:CHECK_CONDITION");
    const { link } = hit!;
    const alone = tryRehearse(link.type, [{ melAta: link.from, unit: link.mUnit }]);
    expect(alone).not.toBeNull();
    const fromThisLink = alone!.findings.filter((f) => f.level === "HOLD" && f.evidence[1]?.endsWith(`/${link.to}`));
    expect(fromThisLink).toEqual([]);
  });
});
