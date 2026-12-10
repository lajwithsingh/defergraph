/**
 * The fleet's schedule: who flies what, when, and which swaps would fix a flight
 * that cannot go.
 *
 * A swap is only real if both aircraft are on the ground at the same airport in
 * time, are the same type, and each can fly the flights it takes over. DeferGraph
 * finds the aircraft that meet the first two conditions from the schedule, then
 * proves the third in a Relate transaction: it moves the remaining flights of
 * both aircraft to the other one (re-pointing FLOWN_BY), checks every moved
 * flight with the normal dispatch engine, and rolls everything back.
 */
import { MIN_TURN_MINUTES } from "./dataset.js";
import { rowText as str, rehearse, type Connection } from "./db.js";
import { evaluateFlight, findingCodes, flightCheckDate, listAircraft, listOpenDeferrals, listOpenWriteUps, type Verdict } from "./engine.js";

export interface Leg {
  id: string;
  number: string;
  aircraftId: string;
  from: string;
  to: string;
  date: string;
  departs: string;
  arrives: string;
  status: string;
  /** Planned capabilities, sorted and joined (used to reuse a check). */
  caps: string;
}

export interface ScheduledLeg extends Leg {
  /** FLOWN for a completed flight: it is history, not a dispatch question. */
  verdict: Verdict | "FLOWN";
  /** "LEVEL:CODE" of every finding except INFO, sorted. */
  reasons: string[];
}

export interface ScheduleRow {
  aircraftId: string;
  typeId: string;
  model: string;
  openDeferrals: number;
  legs: ScheduledLeg[];
}

export function filterSchedule(rows: ScheduleRow[], filters: { flightIds?: string[] | undefined; aircraftId?: string | undefined }): ScheduleRow[] {
  const selected = filters.aircraftId ? rows.filter((row) => row.aircraftId === filters.aircraftId) : rows;
  if (!filters.flightIds) return selected;
  const ids = new Set(filters.flightIds);
  return selected.map((row) => ({ ...row, legs: row.legs.filter((leg) => ids.has(leg.id)) })).filter((row) => row.legs.length);
}

export interface SwapLegResult {
  flightId: string;
  number: string;
  from: string;
  to: string;
  departs: string;
  aircraftId: string;
  verdict: Verdict;
  reasons: string[];
}

export interface SwapOption {
  /** The aircraft that would take the flight. */
  aircraftId: string;
  /** Where and when the two aircraft meet. */
  at: string;
  /** Minutes the other aircraft is on the ground before the flight leaves. */
  groundMinutes: number;
  /** Flights that move to the other aircraft (this flight and the rest of its day's line). */
  gives: SwapLegResult[];
  /** Flights the troubled aircraft takes over in return. */
  takes: SwapLegResult[];
  /** "full": every moved flight is GO. "partial": the target is GO or HOLD, and some moved flights still need attention. "none": the target is NO_GO. */
  outcome: "full" | "partial" | "none";
  summary: string;
  plain: string;
}

export interface SwapResult {
  flightId: string;
  aircraftId: string;
  verdictNow: Verdict;
  options: SwapOption[];
  /** Aircraft of the same type that were ruled out by place or time. */
  notInPlace: string[];
  storeUnchanged: boolean;
}

const minutes = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60_000;

/** Every flight with times, per aircraft, in departure order. */
export function legsByAircraft(conn: Connection): Map<string, Leg[]> {
  const rows = conn.query(
    `MATCH (f:Flight)-[:FLOWN_BY]->(a:Aircraft)
     WHERE f.departs IS NOT NULL
     RETURN f.id AS id, f.number AS number, a.id AS aircraftId, f.from AS from, f.to AS to, f.date AS date,
            f.departs AS departs, f.arrives AS arrives, f.status AS status, f.plannedCapabilities AS caps
     ORDER BY aircraftId, departs`,
  ).rows;
  const out = new Map<string, Leg[]>();
  for (const r of rows) {
    const leg: Leg = {
      id: str(r.id),
      number: str(r.number),
      aircraftId: str(r.aircraftId),
      from: str(r.from),
      to: str(r.to),
      date: str(r.date),
      departs: str(r.departs),
      arrives: str(r.arrives),
      status: str(r.status),
      caps: (Array.isArray(r.caps) ? r.caps.map(String) : []).sort().join(","),
    };
    const list = out.get(leg.aircraftId) ?? [];
    list.push(leg);
    out.set(leg.aircraftId, list);
  }
  return out;
}

/**
 * The fleet's flights from `from` (YYYY-MM-DD, UTC) for `days` days, each checked
 * with the dispatch engine. Aircraft with no flights in the window are listed too.
 */
export function fleetSchedule(conn: Connection, from: string, days = 3, asOf = from): ScheduleRow[] {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = start + days * 86_400_000;
  const byAircraft = legsByAircraft(conn);
  const memo = new Map<string, { verdict: Verdict; reasons: string[] }>();
  return listAircraft(conn).map((a) => ({
    aircraftId: a.id,
    typeId: a.typeId,
    model: a.model,
    openDeferrals: listOpenDeferrals(conn, a.id).length,
    legs: (byAircraft.get(a.id) ?? [])
      .filter((l) => Date.parse(l.arrives) > start && Date.parse(l.departs) < end)
      .map((l) => {
        if (l.status === "COMPLETED") return { ...l, verdict: "FLOWN" as const, reasons: [] };
        // Same aircraft, same check date and same needs give the same answer: check each combination once.
        const key = `${l.aircraftId}|${flightCheckDate(l, asOf)}|${l.caps}`;
        let r = memo.get(key);
        if (!r) {
          const e = evaluateFlight(conn, l.id, { asOf });
          r = { verdict: e.verdict, reasons: findingCodes(e.findings) };
          memo.set(key, r);
        }
        return { ...l, ...r };
      }),
  }));
}

interface Candidate {
  aircraftId: string;
  at: string;
  groundMinutes: number;
  gives: Leg[];
  takes: Leg[];
}

/**
 * Aircraft that could take `flightId` by place and time alone: same type, on the
 * ground at the departure airport at least MIN_TURN_MINUTES before it leaves, and
 * with the troubled aircraft able to take over the rest of their line from there.
 */
export function swapCandidates(conn: Connection, flightId: string): { leg: Leg; gives: Leg[]; candidates: Candidate[]; notInPlace: string[] } {
  const byAircraft = legsByAircraft(conn);
  const leg = [...byAircraft.values()].flat().find((l) => l.id === flightId);
  if (!leg) throw new Error(`${flightId} has no scheduled times, so swaps cannot be worked out`);
  const typeOf = new Map(listAircraft(conn).map((aircraft) => [aircraft.id, aircraft.typeId]));
  const mine = byAircraft.get(leg.aircraftId)!;
  const gives = mine.filter((l) => l.departs >= leg.departs);
  const myLastArrival = [...mine].reverse().find((l) => l.arrives <= leg.departs);
  const candidates: Candidate[] = [];
  const notInPlace: string[] = [];
  for (const [other, legs] of byAircraft) {
    if (other === leg.aircraftId || typeOf.get(other) !== typeOf.get(leg.aircraftId)) continue;
    // Where is the other aircraft just before this flight leaves?
    const before = [...legs].reverse().find((l) => l.arrives <= leg.departs);
    const at = before ? before.to : legs[0]?.from;
    const since = before ? before.arrives : null;
    const busyThrough = legs.find((l) => l.departs < leg.departs && l.arrives > leg.departs);
    const ground = since ? minutes(since, leg.departs) : Infinity;
    if (at !== leg.from || busyThrough || ground < MIN_TURN_MINUTES) {
      notInPlace.push(other);
      continue;
    }
    // The other aircraft's line from here on goes to the troubled aircraft, which must be on the ground in time.
    const takes = before ? legs.slice(legs.indexOf(before) + 1) : legs;
    const next = takes[0];
    if (next && myLastArrival && minutes(myLastArrival.arrives, next.departs) < MIN_TURN_MINUTES) {
      notInPlace.push(other);
      continue;
    }
    if (next && next.from !== leg.from) {
      notInPlace.push(other);
      continue;
    }
    candidates.push({ aircraftId: other, at: leg.from, groundMinutes: Number.isFinite(ground) ? Math.round(ground) : -1, gives, takes });
  }
  return { leg, gives, candidates, notInPlace: notInPlace.sort() };
}

function moveFlights(conn: Connection, ids: string[], to: string): void {
  if (!ids.length) return;
  conn.query(
    `MATCH (f:Flight)-[r:FLOWN_BY]->(:Aircraft) WHERE f.id IN $ids DELETE r`,
    { ids },
  );
  conn.query(
    `MATCH (f:Flight) WHERE f.id IN $ids MATCH (a:Aircraft {id: $to}) CREATE (f)-[:FLOWN_BY]->(a) SET f.aircraftId = $to`,
    { ids, to },
  );
}

/** Exchange the two lines inside the caller's open transaction. */
export function stageSwap(conn: Connection, originalAircraft: string, candidate: Candidate): void {
  moveFlights(conn, candidate.gives.map((leg) => leg.id), candidate.aircraftId);
  moveFlights(conn, candidate.takes.map((leg) => leg.id), originalAircraft);
}

const openCount = (conn: Connection) =>
  Number(conn.query("MATCH (f:Flight)-[:FLOWN_BY]->(a:Aircraft) RETURN count(*) AS n").rows[0]?.n ?? 0);

function summarizeSwap(target: SwapLegResult, moved: SwapLegResult[]): Pick<SwapOption, "outcome" | "summary"> {
  if (target.verdict === "NO_GO") {
    return { outcome: "none", summary: `${target.number} still cannot go.` };
  }
  const blocked = moved.filter((flight) => flight.verdict === "NO_GO");
  const held = moved.filter((flight) => flight.verdict === "HOLD");
  if (!blocked.length && !held.length) {
    return { outcome: "full", summary: `All ${moved.length} moved flights can go.` };
  }
  const notes = [
    blocked.length ? `${blocked.map((flight) => flight.number).join(", ")} cannot go` : "",
    held.length ? `${held.map((flight) => flight.number).join(", ")} on hold` : "",
  ].filter(Boolean);
  const targetSummary = target.verdict === "GO" ? `${target.number} can go. ` : "";
  return { outcome: "partial", summary: `${targetSummary}${notes.join(" · ")}.` };
}

/**
 * Swaps that would let `flightId` go, each proved in a rolled-back transaction:
 * the two aircraft exchange the rest of their lines from the meeting airport and
 * every moved flight is checked again.
 */
export function swapOptions(conn: Connection, flightId: string, opts: { asOf?: string } = {}): SwapResult {
  const now = evaluateFlight(conn, flightId, opts.asOf ? { asOf: opts.asOf } : {});
  const asOf = now.asOf;
  const { leg, candidates, notInPlace } = swapCandidates(conn, flightId);
  const before = openCount(conn);
  const assignment = () =>
    conn.query("MATCH (f:Flight)-[:FLOWN_BY]->(a:Aircraft) RETURN f.id AS f, a.id AS a ORDER BY f").rows.map((r) => `${r.f}>${r.a}`).join(",");
  const snapshot = assignment();
  const options: SwapOption[] = [];
  for (const c of candidates) {
    const result = rehearse(conn, () => {
      stageSwap(conn, leg.aircraftId, c);
      const check = (l: Leg, aircraftId: string): SwapLegResult => {
        const r = evaluateFlight(conn, l.id, { asOf });
        return { flightId: l.id, number: l.number, from: l.from, to: l.to, departs: l.departs, aircraftId, verdict: r.verdict, reasons: findingCodes(r.findings) };
      };
      return {
        gives: c.gives.map((l) => check(l, c.aircraftId)),
        takes: c.takes.map((l) => check(l, leg.aircraftId)),
      };
    });
    const self = result.gives.find((g) => g.flightId === flightId)!;
    const moved = [...result.gives, ...result.takes];
    const status = summarizeSwap(self, moved);
    const plain = `Swap with ${c.aircraftId} at ${c.at}. ${status.summary}`;
    options.push({ aircraftId: c.aircraftId, at: c.at, groundMinutes: c.groundMinutes, ...result, ...status, plain });
  }
  const order = { full: 0, partial: 1, none: 2 };
  options.sort(
    (a, b) =>
      order[a.outcome] - order[b.outcome] ||
      a.gives.concat(a.takes).filter((m) => m.verdict === "NO_GO").length - b.gives.concat(b.takes).filter((m) => m.verdict === "NO_GO").length ||
      a.aircraftId.localeCompare(b.aircraftId),
  );
  return {
    flightId,
    aircraftId: leg.aircraftId,
    verdictNow: now.verdict,
    options,
    notInPlace,
    storeUnchanged: openCount(conn) === before && assignment() === snapshot,
  };
}

// ---------- what is broken, for the aircraft picture ----------

export interface Defect {
  kind: "deferral" | "write-up";
  id: string;
  /** Local system code, for example "APU", "IDG-1", "FUEL-CTR-R" (or "28-21-01#2" for MMEL-only items). */
  system: string;
  systemName: string;
  /** ATA chapter of the system ("49", "24", ...): decides where it sits on the aircraft. */
  ata: string;
  /** The MEL item title for a deferral, or the write-up text. */
  title: string;
  dueOn: string | null;
  plain: string;
}

/** Open deferrals and open write-ups on an aircraft, each tied to the system it is about. */
export function aircraftDefects(conn: Connection, aircraftId: string, asOf: string): Defect[] {
  const local = (id: string) => id.replace(/^[^/]+\//, "");
  const deferrals = listOpenDeferrals(conn, aircraftId, { systemDetails: true })
    .map(({ id, unit, systemName, systemAta, title, dueOn }): Defect => ({
      kind: "deferral",
      id,
      system: local(unit),
      systemName: systemName || local(unit),
      ata: systemAta,
      title,
      dueOn: dueOn || null,
      plain: `${systemName || title} is deferred${dueOn ? ` until ${dueOn}` : ""}.`,
    }));
  const writeUps = listOpenWriteUps(conn, aircraftId, asOf).flatMap(({ id, text, systems }) => {
    const parts = systems.length ? systems : [null];
    return parts.map((part): Defect => ({
      kind: "write-up",
      id,
      system: part ? local(part.id) : "",
      systemName: part?.name ?? "",
      ata: part?.ata ?? "",
      title: text,
      dueOn: null,
      plain: `${part?.name || "A system"}: reported fault, not yet fixed or deferred.`,
    }));
  });
  return [...deferrals, ...writeUps];
}
