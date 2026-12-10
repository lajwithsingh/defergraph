/**
 * Ways to GO: for a flight that cannot go (NO_GO or HOLD), the smallest sets of
 * repairs, or a tail swap, that would let it go. Every way is proved by a
 * rehearsal inside a Relate transaction that is rolled back, so searching never
 * changes the store.
 */
import { swapCandidates } from "./schedule.js";
import { rowText as str, type Connection } from "./db.js";
import {
  DispatchError,
  evaluateFlight,
  evaluateFlightInfo,
  listAircraft,
  listOpenDeferrals,
  listOpenWriteUps,
  rehearseChanges,
  VERDICT_SEVERITY,
  type Verdict,
} from "./engine.js";

export interface Way {
  kind: "repair" | "tail_swap";
  /** Deferral ids treated as repaired. */
  close: string[];
  /** Write-up ids treated as fixed. */
  rectify: string[];
  /** tail_swap: the aircraft that would fly it. */
  aircraftId?: string;
  /** "GO" or "HOLD". */
  verdictAfter: Verdict;
  /** close.length + rectify.length, or 1 for a swap. */
  steps: number;
  /** "Fix the APU (DEF-0001) and DG101 can go." */
  plain: string;
}

export interface WaysResult {
  flightId: string;
  verdictNow: Verdict;
  ways: Way[];
  /** Rehearsals run. */
  tried: number;
  storeUnchanged: boolean;
}

interface Candidate {
  id: string;
  kind: "deferral" | "writeup";
  /** What a person would call it: "APU", "the IDG 1 write-up". */
  name: string;
}

export function repairIds(candidates: readonly Candidate[]) {
  return {
    close: candidates.filter((c) => c.kind === "deferral").map((c) => c.id),
    rectify: candidates.filter((c) => c.kind === "writeup").map((c) => c.id),
  };
}


function openCounts(conn: Connection) {
  const row = conn.query(
    `RETURN COUNT { (d:Deferral {status: 'OPEN'}) } AS deferrals, COUNT { (t:TechLogEntry {status: 'OPEN'}) } AS writeUps`,
  ).rows[0];
  return `${str(row?.deferrals)}|${str(row?.writeUps)}`;
}

/** Every k-element combination of `items`, in a fixed order. */
export function* combinations<T>(items: T[], k: number, start = 0, prefix: T[] = []): Generator<T[]> {
  if (prefix.length === k) {
    yield prefix;
    return;
  }
  for (let i = start; i < items.length; i++) yield* combinations(items, k, i + 1, [...prefix, items[i]!]);
}

const listWords = (parts: string[]) =>
  parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

function goWords(flightNumber: string, verdict: Verdict) {
  return verdict === "GO" ? `${flightNumber} can go` : `${flightNumber} can go after a person confirms a condition (HOLD)`;
}

export function repairCandidates(conn: Connection, aircraftId: string, asOf: string): Candidate[] {
  return [
    ...listOpenDeferrals(conn, aircraftId).map((d): Candidate => ({ id: d.id, kind: "deferral", name: d.title })),
    ...listOpenWriteUps(conn, aircraftId, asOf).map(({ id, systems }): Candidate => {
      const names = systems.map((system) => system.name).filter(Boolean);
      return { id, kind: "writeup", name: names.length ? `the ${names.join(" / ")} write-up` : "the write-up" };
    }),
  ].sort((a, b) => a.id.localeCompare(b.id));
}

export function waysToGo(
  conn: Connection,
  flightId: string,
  opts: { asOf?: string; maxSet?: number; maxTries?: number } = {},
): WaysResult {
  const maxSet = opts.maxSet ?? 2;
  const maxTries = opts.maxTries ?? 60;
  const countsBefore = openCounts(conn);
  const now = evaluateFlight(conn, flightId, opts.asOf ? { asOf: opts.asOf } : {});
  const result: WaysResult = { flightId, verdictNow: now.verdict, ways: [], tried: 0, storeUnchanged: true };
  if (now.verdict === "GO") return result;

  const { aircraftId } = now;
  const options = { asOf: now.asOf, plannedCapabilities: now.flight.plannedCapabilities };

  const candidates = repairCandidates(conn, aircraftId, now.asOf);

  // 2. Repairs: smallest sets first, never a superset of a set that already works.
  const found: Set<string>[] = [];
  outer: for (let k = 1; k <= Math.min(maxSet, candidates.length); k++) {
    for (const set of combinations(candidates, k)) {
      if (found.some((f) => [...f].every((id) => set.some((c) => c.id === id)))) continue;
      if (result.tried >= maxTries) break outer;
      result.tried++;
      const { close, rectify } = repairIds(set);
      let verdict: Verdict;
      try {
        verdict = rehearseChanges(conn, aircraftId, { close, rectify }, options).after.verdict;
      } catch (err) {
        if (err instanceof DispatchError) continue;
        throw err;
      }
      if (verdict === "NO_GO") continue;
      found.push(new Set(set.map((c) => c.id)));
      const fixes = set.map((c) => (c.kind === "deferral" ? `the ${c.name} (${c.id})` : `${c.name} (${c.id})`));
      const sentence = `fix ${listWords(fixes)}${fixes.length > 1 ? "," : ""} and ${goWords(now.flight.number, verdict)}.`;
      result.ways.push({
        kind: "repair",
        close,
        rectify,
        verdictAfter: verdict,
        steps: close.length + rectify.length,
        plain: sentence.charAt(0).toUpperCase() + sentence.slice(1),
      });
    }
  }

  // 3. Tail swaps: the same flight on another aircraft of the same type. When the flight has
  //    scheduled times, only aircraft on the ground at its airport in time count (src/schedule.ts).
  const inPlace = now.flight.departs ? new Map(swapCandidates(conn, flightId).candidates.map((c) => [c.aircraftId, c.at])) : null;
  const others = inPlace ? [...inPlace.keys()] : listAircraft(conn)
    .filter((aircraft) => aircraft.typeId === now.typeId && aircraft.id !== aircraftId)
    .map((aircraft) => aircraft.id);
  for (const other of others) {
    result.tried++;
    const r = evaluateFlightInfo(conn, now.flight, { asOf: now.asOf, onAircraft: other });
    if (r.verdict === "NO_GO") continue;
    result.ways.push({
      kind: "tail_swap",
      close: [],
      rectify: [],
      aircraftId: other,
      verdictAfter: r.verdict,
      steps: 1,
      plain: `Fly it on ${other} instead${inPlace ? ` (on the ground at ${inPlace.get(other)} in time)` : ""} and ${goWords(now.flight.number, r.verdict)}.`,
    });
  }

  // 4. GO before HOLD, then fewer steps, then repairs before swaps, then id.
  const key = (w: Way) => (w.kind === "tail_swap" ? (w.aircraftId ?? "") : [...w.close, ...w.rectify].join(","));
  result.ways.sort(
    (a, b) =>
      VERDICT_SEVERITY[a.verdictAfter] - VERDICT_SEVERITY[b.verdictAfter] ||
      a.steps - b.steps ||
      (a.kind === "repair" ? 0 : 1) - (b.kind === "repair" ? 0 : 1) ||
      key(a).localeCompare(key(b)),
  );
  result.storeUnchanged = openCounts(conn) === countsBefore;
  return result;
}
