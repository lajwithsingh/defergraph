import { rehearse, type Connection } from "./db.js";
import { DispatchError, evaluateFlight, flightCheckDate, getEvidence, searchEvidence, stageRepairs, VERDICT_SEVERITY, type Verdict } from "./engine.js";
import { stageSwap, swapCandidates } from "./schedule.js";
import { combinations, repairCandidates, repairIds } from "./ways.js";

const MAX_REPAIRS = 3;
const MAX_REPAIR_TRIALS = 60;
type Repair = ReturnType<typeof repairCandidates>[number];

function repairPlan(items: Repair[]) {
  const ordered = [...items].sort((a, b) => a.id.localeCompare(b.id));
  return {
    id: `repair:${ordered.map((item) => item.id).join(",")}`,
    kind: "repair" as const,
    ...repairIds(ordered),
    steps: items.length,
    plain: items.length ? `Fix ${ordered.map((item) => `${item.name} (${item.id})`).join(" + ")}.` : "Keep the scheduled repairs as they are.",
  };
}

function recoveryScope(conn: Connection, flightId: string, asOf: string) {
  const { leg, gives, candidates } = swapCandidates(conn, flightId);
  if (leg.status === "COMPLETED") throw new DispatchError("Recovery is available for planned flights.");
  const available = candidates.filter((swap) => [...swap.gives, ...swap.takes].every((leg) => leg.status !== "COMPLETED"));
  const originalLegs = gives.filter((leg) => leg.status && leg.status !== "COMPLETED").map((leg) => leg.id);
  const ids = [...new Set([...originalLegs, ...available.flatMap((swap) => swap.takes.map((leg) => leg.id))])];
  const repairDate = flightCheckDate(leg, asOf);
  const repairs = repairCandidates(conn, leg.aircraftId, repairDate);
  const swaps = available.map((swap) => ({
    id: `swap:${swap.aircraftId}`, kind: "tail_swap" as const, aircraftId: swap.aircraftId,
    close: [], rectify: [], steps: 1, plain: `Swap to ${swap.aircraftId} at ${swap.at}.`,
  }));
  return { leg, available, ids, repairs, swaps, repairDate };
}

type Scope = ReturnType<typeof recoveryScope>;
type Plan = ReturnType<typeof repairPlan> | Scope["swaps"][number];

function withPlan<T>(conn: Connection, scope: Scope, plan: Plan, read: () => T): T {
  return rehearse(conn, () => {
    if (plan.kind === "tail_swap") {
      stageSwap(conn, scope.leg.aircraftId, scope.available.find((c) => c.aircraftId === plan.aircraftId)!);
    } else {
      stageRepairs(conn, scope.leg.aircraftId, plan, scope.repairDate);
    }
    return read();
  });
}

function readLeg(conn: Connection, id: string, asOf: string) {
  const { flight, aircraftId, verdict, findings } = evaluateFlight(conn, id, { asOf });
  return {
    id, number: flight.number, from: flight.from, to: flight.to, departs: flight.departs,
    aircraftId, verdict, blockers: findings.filter((f) => f.level === "NO_GO" || f.level === "HOLD"),
  };
}

function scheduledLegs(conn: Connection, scope: Scope, asOf: string) {
  return scope.ids.map((id) => readLeg(conn, id, asOf))
    .sort((a, b) => (a.departs ?? "").localeCompare(b.departs ?? "") || a.id.localeCompare(b.id));
}

function scorePlan(plan: Plan, target: string, baseline: ReturnType<typeof scheduledLegs>, flights: typeof baseline) {
  const counts: Record<Verdict, number> = { GO: 0, HOLD: 0, NO_GO: 0 };
  const newlyBlocked: string[] = [];
  for (const [index, leg] of flights.entries()) {
    counts[leg.verdict]++;
    if (leg.verdict === "NO_GO" && baseline[index]!.verdict !== "NO_GO") newlyBlocked.push(leg.id);
  }
  return { ...plan, verdictAfter: flights.find((leg) => leg.id === target)!.verdict, counts, newlyBlocked, flights };
}

function evaluatePlan(conn: Connection, scope: Scope, plan: Plan, baseline: ReturnType<typeof scheduledLegs>, asOf: string) {
  const flights = withPlan(conn, scope, plan, () => baseline.map((leg) =>
    plan.kind === "repair" && leg.aircraftId !== scope.leg.aircraftId ? leg : readLeg(conn, leg.id, asOf)
  ));
  return scorePlan(plan, scope.leg.id, baseline, flights);
}

function resolvePlan(scope: Scope, id: string): Plan {
  if (id.startsWith("repair:")) {
    const value = id.slice("repair:".length);
    const ids = value ? value.split(",") : [];
    const items = scope.repairs.filter((item) => ids.includes(item.id));
    if (ids.length <= MAX_REPAIRS && items.length === ids.length) return repairPlan(items);
  }
  const swap = scope.swaps.find((plan) => plan.id === id);
  if (swap) return swap;
  throw new DispatchError("This recovery plan is no longer available. Refresh the comparison.");
}

type ScoredPlan = ReturnType<typeof evaluatePlan>;

function comparePlans(a: ScoredPlan, b: ScoredPlan, objective: "flight" | "schedule") {
  const verdict = VERDICT_SEVERITY[a.verdictAfter] - VERDICT_SEVERITY[b.verdictAfter];
  const steps = a.steps - b.steps;
  const schedule = b.counts.GO - a.counts.GO || a.counts.NO_GO - b.counts.NO_GO ||
    a.newlyBlocked.length - b.newlyBlocked.length;
  return verdict || (objective === "flight" ? steps || schedule : schedule || steps);
}

export function compareRecovery(conn: Connection, flightId: string, asOf: string) {
  const scope = recoveryScope(conn, flightId, asOf);
  const baseline = scheduledLegs(conn, scope, asOf);
  const scheduled = scorePlan(repairPlan([]), flightId, baseline, baseline);
  const plans = scope.swaps.map((plan) => evaluatePlan(conn, scope, plan, baseline, asOf))
    .filter((plan) => plan.verdictAfter !== "NO_GO");
  let tried = 0;
  let limited = false;
  search: for (let count = 1; count <= Math.min(MAX_REPAIRS, scope.repairs.length); count++) {
    for (const items of combinations(scope.repairs, count)) {
      if (tried === MAX_REPAIR_TRIALS) {
        limited = true;
        break search;
      }
      tried++;
      const plan = evaluatePlan(conn, scope, repairPlan(items), baseline, asOf);
      if (plan.verdictAfter !== "NO_GO") plans.push(plan);
    }
  }

  const candidates = [scheduled, ...plans].filter((plan) => plan.verdictAfter !== "NO_GO");
  const flightOrder = [...candidates].sort((a, b) => comparePlans(a, b, "flight"));
  const scheduleOrder = [...candidates].sort((a, b) => comparePlans(a, b, "schedule"));
  const selectableIds = (ordered: ScoredPlan[]) => ordered.filter((plan) => plan !== scheduled).map((plan) => plan.id);
  return {
    flightId, baseline, plans, repairs: scope.repairs, rolledBack: true,
    recommendations: {
      flight: flightOrder[0]?.id ?? null,
      schedule: scheduleOrder[0]?.id ?? null,
    },
    planOrder: { flight: selectableIds(flightOrder), schedule: selectableIds(scheduleOrder) },
    search: { tried, limited: limited || scope.repairs.length > MAX_REPAIRS, maxRepairs: MAX_REPAIRS },
  };
}

export function previewRecovery(conn: Connection, flightId: string, planId: string, asOf: string) {
  return recoveryPlanSnapshot(conn, flightId, planId, asOf).plan;
}

export function recoveryPlanSnapshot(conn: Connection, flightId: string, planId: string, asOf: string) {
  const scope = recoveryScope(conn, flightId, asOf);
  const plan = resolvePlan(scope, planId);
  const baseline = scheduledLegs(conn, scope, asOf);
  return { baseline, plan: evaluatePlan(conn, scope, plan, baseline, asOf) };
}

/** Project successive legs from the staged assignments and their shared airports. */
function rotationLinks(conn: Connection, ids: string[]) {
  return conn.query(
    `MATCH (f:Flight)-[:FLOWN_BY]->(a:Aircraft) WHERE f.id IN $ids
     WITH a, f ORDER BY f.departs, f.id
     WITH a, collect(f) AS legs WHERE size(legs) > 1
     UNWIND range(0, size(legs) - 2) AS i
     WITH a, legs[i] AS previous, legs[i + 1] AS next
     MATCH (previous)-[:ARRIVES]->(airport:Airport)<-[:DEPARTS]-(next)
     WHERE previous.arrives <= next.departs
     RETURN a.id AS aircraft, previous.id AS from, next.id AS to, airport.id AS airport
     ORDER BY aircraft, previous.departs, from`,
    { ids },
  ).rows.map((row) => ({ aircraft: String(row.aircraft), from: String(row.from), to: String(row.to), airport: String(row.airport) }));
}

/** Return only write-ups that are graph-linked to the staged aircraft and actually block the leg. */
function inheritedWriteUps(conn: Connection, legs: ReturnType<typeof scheduledLegs>) {
  const byId = new Map(legs.map((leg) => [leg.id, leg]));
  const rows = conn.query(
    `MATCH (t:TechLogEntry {status: 'OPEN'})-[:WRITTEN_UP_ON]->(a:Aircraft)<-[:FLOWN_BY]-(f:Flight)
     WHERE f.id IN $ids
     RETURN DISTINCT t.id AS id, t.text AS text, a.id AS aircraft, f.id AS flight, f.departs AS departs
     ORDER BY id, departs, flight`,
    { ids: [...byId.keys()] },
  ).rows;
  const found = new Map<string, { id: string; text: string; evidence: ReturnType<typeof getEvidence>; impacts: { flightId: string; path: string[] }[] }>();
  for (const row of rows) {
    const id = String(row.id);
    const flightId = String(row.flight);
    if (!byId.get(flightId)?.blockers.some((item) => item.code === "OPEN_WRITE_UP" && item.evidence[0] === id)) continue;
    const writeUp = found.get(id) ?? { id, text: String(row.text), evidence: getEvidence(conn, id), impacts: [] };
    writeUp.impacts.push({ flightId, path: [id, "WRITTEN_UP_ON", String(row.aircraft), "FLOWN_BY", flightId] });
    found.set(id, writeUp);
  }
  return [...found.values()];
}

/** Explain the real paths behind a swap preview, without leaving assignments or links behind. */
export function traceRecoverySwap(
  conn: Connection, flightId: string, planId: string, asOf: string, query = "", queryVector?: number[],
) {
  const scope = recoveryScope(conn, flightId, asOf);
  const plan = resolvePlan(scope, planId);
  if (plan.kind !== "tail_swap") throw new DispatchError("A rotation trace requires a tail swap.");
  const scheduled = scheduledLegs(conn, scope, asOf);
  const baseline = new Map(scheduled.map((leg) => [leg.id, leg]));
  const original = baseline.get(flightId)!;
  const hits = query ? searchEvidence(conn, query, 8, undefined, queryVector) : null;
  const searchHits = new Map([...(hits?.writeUps ?? []), ...(hits?.files ?? [])].map((hit) => [hit.id, hit.matched]));

  return withPlan(conn, scope, plan, () => {
    const flights = scheduledLegs(conn, scope, asOf);
    const moved = flights.filter((leg) => baseline.get(leg.id)?.aircraftId !== leg.aircraftId);
    const target = flights.find((leg) => leg.id === flightId)!;
    const links = rotationLinks(conn, moved.map((leg) => leg.id));
    const rotations = [...new Set(moved.map((leg) => leg.aircraftId))].map((aircraftId) => ({
      aircraftId,
      links: links.filter((link) => link.aircraft === aircraftId).map(({ from, to, airport }) => ({ from, to, airport })),
      flights: moved.filter((leg) => leg.aircraftId === aircraftId).map(({ id, number, from, to, verdict }) => ({
        id, number, from, to, before: baseline.get(id)!.verdict, after: verdict,
      })),
    }));
    const writeUps = inheritedWriteUps(conn, moved.filter((leg) => leg.verdict === "NO_GO" && baseline.get(leg.id)?.verdict !== "NO_GO"))
      .map((writeUp) => ({
        ...writeUp,
        matched: searchHits.get(writeUp.id) ?? [],
        evidence: writeUp.evidence.map(({ assetId, title, kind, via }) => ({
          assetId, title, kind, via, matched: searchHits.get(assetId) ?? [],
        })),
      }));
    return {
      flightId, planId, rolledBack: true,
      target: { number: target.number, before: original.verdict, after: target.verdict },
      search: { query, hasMatches: writeUps.some((w) => w.matched.length || w.evidence.some((file) => file.matched.length)) },
      baselineRules: original.blockers.filter((item) => item.code === "CAPABILITY_LOST")
        .map((item) => ({ message: item.message, paths: item.paths ?? [item.evidence] })),
      rotations, writeUps,
    };
  });
}

/** Recreate the selected plan and read the explanation before its rollback. */
export function inspectRecovery<T>(
  conn: Connection, flightId: string, planId: string, affectedId: string, asOf: string, read: (id: string) => T,
): T {
  const scope = recoveryScope(conn, flightId, asOf);
  if (!scope.ids.includes(affectedId)) throw new DispatchError("This flight is outside the recovery comparison.");
  if (planId === "baseline") return read(affectedId);
  return withPlan(conn, scope, resolvePlan(scope, planId), () => read(affectedId));
}
