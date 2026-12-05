/**
 * Every MEL item in both MMELs, deferred alone on a clean aircraft of its type,
 * must give a verdict without crashing the engine and without changing the store.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildInto } from "../src/build.js";
import { openStore, rehearse } from "../src/db.js";
import { DispatchError, evaluateDispatch, listOpenDeferrals, stageDeferral, type Verdict } from "../src/engine.js";
import { DATA_DIR, MMEL_DIR } from "../src/paths.js";

const AS_OF = "2026-11-28";
const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));
const CLEAN: Record<string, string> = { B737NG: "DG-B738-02", A320CEO: "DG-A320-01" };

describe.skipIf(!HAS_MMEL)("every MEL item, deferred alone", () => {
  it(
    "gives GO, HOLD or NO_GO and leaves the store unchanged",
    () => {
      const conn = openStore(":memory:").conn;
      buildInto(conn, DATA_DIR, MMEL_DIR);
      const items = conn
        .query(
          `MATCH (m:MelItem) WHERE m.typeId IN $types
           RETURN m.typeId AS type, m.ata AS ata, COLLECT { MATCH (m)-[:GOVERNS]->(s:System) RETURN s.code ORDER BY s.code }[0] AS unit
           ORDER BY type, ata`,
          { types: Object.keys(CLEAN) },
        )
        .rows.map((r) => ({ type: String(r.type), ata: String(r.ata), unit: r.unit === null ? undefined : String(r.unit) }));
      expect(items.length).toBe(1437);

      const before = Object.fromEntries(Object.values(CLEAN).map((a) => [a, listOpenDeferrals(conn, a).length]));
      const verdicts: Record<Verdict, number> = { GO: 0, HOLD: 0, NO_GO: 0 };
      const refused: string[] = [];
      for (const item of items) {
        const aircraft = CLEAN[item.type]!;
        try {
          // The "after" half of rehearseDeferral: stage unit 1, check, roll back.
          const r = rehearse(conn, () => {
            stageDeferral(conn, aircraft, item.type, "DEF-ALLITEMS", { melAta: item.ata, unit: item.unit, discoveredOn: AS_OF });
            return evaluateDispatch(conn, aircraft, { asOf: AS_OF });
          });
          expect(["GO", "HOLD", "NO_GO"]).toContain(r.verdict);
          verdicts[r.verdict]++;
        } catch (err) {
          if (!(err instanceof DispatchError)) throw new Error(`${item.type} ${item.ata}: ${(err as Error).message}`);
          refused.push(`${item.type} ${item.ata}: ${err.message}`);
        }
      }
      for (const [a, n] of Object.entries(before)) expect(listOpenDeferrals(conn, a).length).toBe(n);
      // Listed so a reviewer can see which items the engine refuses and why.
      if (refused.length) console.log(`DispatchError on ${refused.length} item(s):\n  ${refused.join("\n  ")}`);
      console.log(`Verdicts over ${items.length} items: ${JSON.stringify(verdicts)}`);
      expect(verdicts.GO + verdicts.HOLD + verdicts.NO_GO + refused.length).toBe(items.length);
    },
    240_000,
  );
});
