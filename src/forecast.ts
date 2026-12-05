/**
 * Fleet forecast: the dispatch verdict for every aircraft on each of the next
 * days, so a deferral running out or a flight that needs ETOPS shows up before
 * the morning it matters.
 */
import { addDays } from "./dataset.js";
import type { Connection } from "./db.js";
import { evaluateDispatch, evaluateFlight, listOpenDeferrals, type DispatchReport, type Verdict } from "./engine.js";

export interface ForecastCell {
  /** YYYY-MM-DD */
  date: string;
  /** Worst verdict of the day. */
  verdict: Verdict;
  /** Flights that day (may be empty). */
  flightIds: string[];
  /** "LEVEL:CODE", unique, sorted, no INFO. */
  reasons: string[];
  /** Deferral ids whose dueOn is this date. */
  dueToday: string[];
}

export interface ForecastRow {
  aircraftId: string;
  typeId: string;
  cells: ForecastCell[];
}

const BADNESS: Record<Verdict, number> = { GO: 0, HOLD: 1, NO_GO: 2 };

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export function forecast(conn: Connection, from: string, days = 7): ForecastRow[] {
  const aircraft = conn
    .query("MATCH (a:Aircraft)-[:OF_TYPE]->(t:AircraftType) RETURN a.id AS id, t.id AS typeId ORDER BY id")
    .rows.map((r) => ({ id: str(r.id), typeId: str(r.typeId) }));
  return aircraft.map(({ id, typeId }) => {
    const deferrals = listOpenDeferrals(conn, id);
    const cells: ForecastCell[] = [];
    for (let i = 0; i < days; i++) {
      const date = addDays(from, i);
      const flightIds = conn
        .query(`MATCH (f:Flight)-[:FLOWN_BY]->(:Aircraft {id: $id}) WHERE f.date = $date RETURN f.id AS id ORDER BY id`, { id, date })
        .rows.map((r) => str(r.id));
      // With flights, judge each one on its own needs; without, a standard flight that day.
      const reports: DispatchReport[] = flightIds.length
        ? flightIds.map((f) => evaluateFlight(conn, f, { asOf: date }))
        : [evaluateDispatch(conn, id, { asOf: date, plannedCapabilities: [] })];
      const verdict = reports.map((r) => r.verdict).reduce((a, b) => (BADNESS[b] > BADNESS[a] ? b : a), "GO" as Verdict);
      const reasons = [
        ...new Set(reports.flatMap((r) => r.findings.filter((f) => f.level !== "INFO").map((f) => `${f.level}:${f.code}`))),
      ].sort();
      cells.push({ date, verdict, flightIds, reasons, dueToday: deferrals.filter((d) => d.dueOn === date).map((d) => d.id) });
    }
    return { aircraftId: id, typeId, cells };
  });
}
