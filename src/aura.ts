import { createHash } from "node:crypto";
import { buildGraph, loadDataset, type Graph, type Label } from "./dataset.js";
import { applySchema, loadGraph, type Connection } from "./db.js";
import { evaluateFlight } from "./engine.js";
import { DATA_DIR, MMEL_DIR } from "./paths.js";
import { swapOptions } from "./schedule.js";

export const flights = { B737NG: "DG101-20261130", A320CEO: "DG402-20261129" };
export type FleetType = keyof typeof flights;
const operations = new Set<Label>(["Deferral", "Flight", "TechLogEntry"]);
const key = (n: { label: Label; id: string }) => n.label + "/" + n.id;

/** Keep the two scopes explicit even for shared categories, airports and sources. */
export function auraGraphs(type: FleetType, full: boolean): { reference: Graph; local: Graph } {
  const ds = loadDataset(DATA_DIR, full ? MMEL_DIR : null);
  if (full && !ds.mmels.has(type)) throw new Error("Run npm run mmel before seeding the full reference.");
  ds.types = ds.types.filter(t => t.aircraftType.id === type);
  for (const id of ds.mmels.keys()) if (id !== type) ds.mmels.delete(id);
  ds.assets = [];
  ds.pagesDir = null;
  const fleet = ds.fleet;
  fleet.aircraft = fleet.aircraft.filter(a => a.typeId === type);
  const tails = new Set(fleet.aircraft.map(a => a.id));
  fleet.deferrals = fleet.deferrals.filter(d => tails.has(d.aircraftId));
  fleet.flights = fleet.flights.filter(f => tails.has(f.aircraftId));
  fleet.techLog = fleet.techLog.filter(t => tails.has(t.aircraftId));
  const graph = buildGraph(ds);
  const sources = new Set(graph.edges.filter(e => e.to.label === "Source").map(e => e.to.id));
  const refNodes = graph.nodes.filter(n => !operations.has(n.label) && (n.label !== "Source" || sources.has(n.id)));
  const refKeys = new Set(refNodes.map(key));
  const isReference = (e: Graph["edges"][number]) => refKeys.has(key(e.from)) && refKeys.has(key(e.to));
  return {
    reference: { nodes: refNodes, edges: graph.edges.filter(isReference) },
    local: { nodes: graph.nodes.filter(n => operations.has(n.label)), edges: graph.edges.filter(e => operations.has(e.from.label) || operations.has(e.to.label)) },
  };
}

export function seedReference(conn: Connection) {
  applySchema(conn);
  for (const type of Object.keys(flights) as FleetType[]) {
    const { reference } = auraGraphs(type, true);
    // Separate booleans preserve membership when an airport or capability belongs to both types.
    const member = type === "B737NG" ? "dgB737" : "dgA320";
    for (const n of reference.nodes) n.props[member] = true;
    for (const e of reference.edges) e.props[member] = true;
    loadGraph(conn, reference);
  }
}

export function sliceQuery(type: FleetType) {
  const member = type === "B737NG" ? "dgB737" : "dgA320";
  return `MATCH (n) WHERE n.${member} = true RETURN n; MATCH (a)-[r]->(b) WHERE r.${member} = true AND a.${member} = true AND b.${member} = true RETURN a, r, b`;
}

export function hydrateSlice(conn: Connection, type: FleetType) {
  const types = conn.query("MATCH (t:AircraftType) RETURN t.id AS id").rows;
  if (types.length !== 1 || types[0]?.id !== type) throw new Error("Pulled store did not contain exactly the requested aircraft type.");
  if (!conn.query("MATCH (:MelItem)-[:HAS_RELIEF]->(r:Relief) RETURN r.id LIMIT 1").rows.length) throw new Error("MMEL relief data is missing from the slice.");
  applySchema(conn);
  loadGraph(conn, auraGraphs(type, false).local);
  const flight = flights[type];
  const report = evaluateFlight(conn, flight, { asOf: "2026-11-29" });
  const swaps = swapOptions(conn, flight, { asOf: "2026-11-29" });
  if (!swaps.options.length || !swaps.storeUnchanged) throw new Error("Unable to verify a rolled-back swap on the pulled data.");
  return { type, flight, verdict: report.verdict, swaps: swaps.options.map(o => ({ tail: o.aircraftId, outcome: o.outcome })), rolledBack: true };
}

/** Carry only the approved saved decision, with the paths it actually cited. */
export function decisionPacket(conn: Connection, id: string) {
  const row = conn.query(`MATCH (d:Decision {id: $id})-[:DECIDES]->(s)
    MATCH (d)-[:CITES]->(c)
    RETURN d.summary AS summary, d.verdict AS verdict, d.decidedAt AS decidedAt, d.decidedBy AS decidedBy,
           s.id AS subjectId, collect(DISTINCT c.id) AS citations`, { id }).rows[0];
  if (!row || !row.subjectId || !Array.isArray(row.citations) || !row.citations.length) throw new Error("Saved decision or its citations could not be found.");
  const citedPaths = row.citations.map(String).sort().map(c => JSON.stringify([id, "CITES", c]));
  const packet = { localId: id, subjectId: String(row.subjectId), verdict: String(row.verdict), summary: String(row.summary),
    decidedAt: String(row.decidedAt), decidedBy: String(row.decidedBy), citedPaths };
  return { id: "DG-" + createHash("sha256").update(JSON.stringify(packet)).digest("hex"), ...packet };
}
