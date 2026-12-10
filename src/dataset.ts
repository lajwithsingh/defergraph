/**
 * Reads the JSON data files, checks them, and turns them into a flat list of
 * graph nodes and relationships with globally unique ids.
 *
 * Nothing in here talks to the database, so the whole data set can be
 * validated (and unit-tested) without opening a store.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  AircraftTypeFile,
  AirportsFile,
  FleetFile,
  ReferenceData,
  type DeferralInput,
  type MelItemInput,
} from "./model.js";
import { buildAssetGraph, buildPageAssets, loadAssets, validateAssets, type LoadedAsset, type ReliefPage } from "./assets.js";
import { buildLinks } from "./links.js";
import { buildMmelGraph, deriveRelief, loadMmel, procedureEdges, verifyCurated, type Mmel } from "./mmel.js";
import { checkRoute, type Airport, type RouteCheck } from "./route.js";

import { graphBuilder, type Graph, type Props } from "./graph.js";
export type { Graph, GraphEdge, GraphNode, Label, Props } from "./graph.js";

export interface Dataset {
  reference: ReferenceData;
  types: AircraftTypeFile[];
  fleet: FleetFile;
  /** Full MMEL per aircraft type, when `npm run mmel` has been run. */
  mmels: Map<string, Mmel>;
  /** Evidence files from data/assets.json, with hashes computed from disk. */
  assets: LoadedAsset[];
  /** Project root, used to resolve asset and page-snapshot paths. */
  root: string;
  /** Where `npm run mmel` renders MMEL page snapshots, or null. */
  pagesDir: string | null;
  /** Adequate airports from OurAirports (data/airports.json), when present. */
  airports: AirportsFile | null;
}

export type Severity = "error" | "warning";
export interface Issue {
  severity: Severity;
  where: string;
  message: string;
}

// ---------- ids ----------

export const systemId = (typeId: string, local: string) => `${typeId}/${local}`;
export const melItemId = (typeId: string, ata: string) => `${typeId}/${ata}`;

// ---------- reading ----------

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`Cannot read ${path}: ${(err as Error).message}`);
  }
}

function parseOrThrow<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, value: unknown, file: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const lines = result.error.issues.map((i) => `  ${file}: ${i.path.map(String).join(".") || "(root)"}: ${i.message}`);
  throw new Error(`Invalid data file ${file}:\n${lines.join("\n")}`);
}

/** Load and schema-check every data file under `dataDir`. */
export function loadDataset(dataDir: string, mmelDir: string | null = null): Dataset {
  const reference = parseOrThrow(ReferenceData, readJson(join(dataDir, "reference.json")), "reference.json");
  const typeDir = join(dataDir, "types");
  const types = readdirSync(typeDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => parseOrThrow(AircraftTypeFile, readJson(join(typeDir, f)), `types/${f}`));
  const fleet = parseOrThrow(FleetFile, readJson(join(dataDir, "fleet.json")), "fleet.json");
  const mmels = new Map<string, Mmel>();
  if (mmelDir) {
    for (const t of types) {
      const mmel = loadMmel(mmelDir, t.aircraftType.id);
      if (mmel) mmels.set(t.aircraftType.id, mmel);
    }
  }
  const root = join(dataDir, "..");
  const assets = loadAssets(root, join(dataDir, "assets.json"));
  const pagesDir = mmelDir ? join(mmelDir, "..", "pages") : null;
  const airportsFile = join(dataDir, "airports.json");
  const airports = existsSync(airportsFile) ? parseOrThrow(AirportsFile, readJson(airportsFile), "airports.json") : null;
  return { reference, types, fleet, mmels, assets, root, pagesDir, airports };
}

/** Minimum time on the ground between two flights of the same aircraft, in minutes. */
export const MIN_TURN_MINUTES = 45;

// ---------- route geometry ----------

export type RouteResult = { ok: true; check: RouteCheck } | { ok: false; reason: string };

const routeCache = new WeakMap<Dataset, Map<string, RouteResult>>();

/**
 * Every flight's route checked against the adequate-airport list: how far it
 * gets from an adequate airport, and which ETOPS approval that requires.
 * Empty when data/airports.json or the etops rules are missing.
 */
export function routeChecks(ds: Dataset): Map<string, RouteResult> {
  const cached = routeCache.get(ds);
  if (cached) return cached;
  const out = new Map<string, RouteResult>();
  const rules = ds.reference.etops;
  if (ds.airports && rules) {
    const list: Airport[] = ds.airports.airports;
    const byIcao = new Map(list.map((a) => [a.icao, a]));
    const typeOf = new Map(ds.fleet.aircraft.map((a) => [a.id, a.typeId as string]));
    for (const f of ds.fleet.flights) {
      const from = byIcao.get(f.from);
      const to = byIcao.get(f.to);
      const typeId = typeOf.get(f.aircraftId) ?? "";
      if (!from || !to) {
        out.set(f.id, { ok: false, reason: `${!from ? f.from : f.to} is not in the adequate-airport list` });
        continue;
      }
      try {
        out.set(f.id, { ok: true, check: checkRoute(from, to, list, typeId, rules) });
      } catch (err) {
        out.set(f.id, { ok: false, reason: (err as Error).message });
      }
    }
  }
  routeCache.set(ds, out);
  return out;
}

/** The capabilities a flight is planned with: what was declared, plus what its route requires. */
export function effectiveCapabilities(declared: readonly string[], route: RouteResult | undefined): string[] {
  const all = new Set<string>(declared);
  if (route?.ok) for (const c of route.check.requires) all.add(c);
  return [...all];
}

// ---------- dates ----------

/** Add whole days to a YYYY-MM-DD date, in UTC. */
export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Last calendar day on which the item may still be deferred. The day of
 * discovery is excluded, so a category C item found on the 1st is due by the
 * end of the 11th.
 */
export function dueOn(discoveredOn: string, intervalDays: number): string {
  return addDays(discoveredOn, intervalDays);
}

// ---------- integrity checks ----------

function findCycle(adjacency: Map<string, string[]>): string[] | null {
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const visit = (n: string): string[] | null => {
    const s = state.get(n);
    if (s === "done") return null;
    if (s === "visiting") return [...stack.slice(stack.indexOf(n)), n];
    state.set(n, "visiting");
    stack.push(n);
    for (const m of adjacency.get(n) ?? []) {
      const cycle = visit(m);
      if (cycle) return cycle;
    }
    stack.pop();
    state.set(n, "done");
    return null;
  };
  for (const n of adjacency.keys()) {
    const cycle = visit(n);
    if (cycle) return cycle;
  }
  return null;
}

/** Cross-file and referential checks the per-file schemas cannot express. */
export function validateDataset(ds: Dataset): Issue[] {
  const issues: Issue[] = [];
  const err = (where: string, message: string) => issues.push({ severity: "error", where, message });
  const warn = (where: string, message: string) => issues.push({ severity: "warning", where, message });

  const chapters = new Set(ds.reference.ataChapters.map((c) => c.id));
  const sources = new Set(ds.reference.sources.map((s) => s.id));
  const categories = new Set(ds.reference.repairCategories.map((c) => c.id));
  for (const id of ["A", "B", "C", "D"]) if (!categories.has(id as "A")) err("reference.json", `missing repair category ${id}`);

  const typeIds = new Set<string>();
  const melByType = new Map<string, Map<string, MelItemInput>>();

  for (const file of ds.types) {
    const t = file.aircraftType;
    const where = `types/${t.id}`;
    if (typeIds.has(t.id)) err(where, `duplicate aircraft type id ${t.id}`);
    typeIds.add(t.id);
    if (!sources.has(t.sourceId)) err(where, `unknown source ${t.sourceId}`);

    const systems = new Map(file.systems.map((s) => [s.id, s]));
    if (systems.size !== file.systems.length) {
      const seen = new Set<string>();
      for (const s of file.systems) {
        if (seen.has(s.id)) err(where, `duplicate system id ${s.id}`);
        seen.add(s.id);
      }
    }

    const adjacency = new Map<string, string[]>();
    for (const s of file.systems) {
      if (!chapters.has(s.ata)) err(`${where}/${s.id}`, `unknown ATA chapter ${s.ata}`);
      const deps = s.dependsOn.flat();
      if (new Set(deps).size !== deps.length) err(`${where}/${s.id}`, "a dependency may appear in only one group");
      for (const d of deps) {
        if (!systems.has(d)) err(`${where}/${s.id}`, `dependsOn references unknown system ${d}`);
        if (d === s.id) err(`${where}/${s.id}`, "system depends on itself");
      }
      adjacency.set(s.id, deps);
      if (s.kind === "function" && s.dependsOn.length === 0) {
        err(`${where}/${s.id}`, "a function system must declare dependsOn");
      }
    }
    const cycle = findCycle(adjacency);
    if (cycle) err(where, `dependency cycle: ${cycle.join(" -> ")}`);

    const mels = new Map<string, MelItemInput>();
    const governedBy = new Map<string, string>();
    for (const m of file.melItems) {
      const w = `${where}/${m.ata}`;
      if (mels.has(m.ata)) err(w, `duplicate MEL item ${m.ata}`);
      mels.set(m.ata, m);
      if (!chapters.has(m.ata.slice(0, 2))) err(w, `unknown ATA chapter ${m.ata.slice(0, 2)}`);
      const refs: [string, string[]][] = [
        ["governs", m.governs],
        ["considersInop", m.considersInop],
        ["requiresOperative", m.requiresOperative],
      ];
      for (const [field, list] of refs) {
        for (const id of list) if (!systems.has(id)) err(w, `${field} references unknown system ${id}`);
        if (new Set(list).size !== list.length) err(w, `${field} lists a system twice`);
      }
      for (const g of m.governs) {
        const sys = systems.get(g);
        if (sys?.kind === "function") err(w, `governs ${g}, which is a function, not a physical unit`);
        const prev = governedBy.get(g);
        if (prev) err(w, `system ${g} is already governed by ${prev}`);
        governedBy.set(g, m.ata);
        if (m.requiresOperative.includes(g)) err(w, `requiresOperative includes its own governed unit ${g}`);
        if (m.considersInop.includes(g)) err(w, `considersInop includes its own governed unit ${g}`);
      }
    }
    const mmel = ds.mmels.get(t.id);
    if (mmel) {
      // Every curated item must exist in the MMEL; differing counts are reported.
      let verified = 0;
      for (const m of file.melItems) {
        const result = verifyCurated(mmel, { typeId: t.id, ...m });
        if (result.issue) issues.push(result.issue);
        if (result.status === "verified") verified++;
      }
      if (verified < file.melItems.length) {
        warn(where, `${verified} of ${file.melItems.length} curated MEL items match an MMEL relief row`);
      }
    } else {
      warn(where, "MMEL data not found; curated items are unverified (run npm run mmel)");
    }
    melByType.set(t.id, mels);
  }

  // fleet
  const aircraft = new Map<string, string>();
  for (const a of ds.fleet.aircraft) {
    if (aircraft.has(a.id)) err(`fleet/${a.id}`, "duplicate aircraft id");
    aircraft.set(a.id, a.typeId);
    if (!typeIds.has(a.typeId)) err(`fleet/${a.id}`, `unknown aircraft type ${a.typeId}`);
    const typeFile = ds.types.find((t) => t.aircraftType.id === a.typeId);
    if (typeFile && !typeFile.aircraftType.models.includes(a.model)) {
      err(`fleet/${a.id}`, `model ${a.model} is not a ${a.typeId} model`);
    }
  }
  const deferralIds = new Set<string>();
  const openUnits = new Set<string>();
  for (const d of ds.fleet.deferrals) {
    const w = `fleet/${d.id}`;
    if (deferralIds.has(d.id)) err(w, "duplicate deferral id");
    deferralIds.add(d.id);
    const typeId = aircraft.get(d.aircraftId);
    if (!typeId) {
      err(w, `unknown aircraft ${d.aircraftId}`);
      continue;
    }
    const item = melByType.get(typeId)?.get(d.melAta);
    if (!item) {
      err(w, `MEL item ${d.melAta} does not exist for ${typeId}`);
      continue;
    }
    if (!item.governs.includes(d.unit)) err(w, `unit ${d.unit} is not governed by MEL item ${d.melAta}`);
    if (d.status === "OPEN") {
      const key = `${d.aircraftId}/${d.unit}`;
      if (openUnits.has(key)) err(w, `${d.unit} already has an open deferral on ${d.aircraftId}`);
      openUnits.add(key);
    }
  }

  // flights and tech log
  const flightIds = new Set<string>();
  for (const f of ds.fleet.flights) {
    const w = `fleet/${f.id}`;
    if (flightIds.has(f.id)) err(w, "duplicate flight id");
    flightIds.add(f.id);
    if (!aircraft.has(f.aircraftId)) err(w, `unknown aircraft ${f.aircraftId}`);
    if (!f.id.startsWith(`${f.number}-`)) err(w, `id must start with the flight number ${f.number}`);
  }
  // Schedule: times make sense, and each aircraft's flights join up with time to turn around.
  for (const f of ds.fleet.flights) {
    const w = `fleet/${f.id}`;
    if (!f.departs !== !f.arrives) err(w, "give both departs and arrives, or neither");
    if (f.departs && f.arrives) {
      if (f.arrives <= f.departs) err(w, `arrives ${f.arrives} is not after departs ${f.departs}`);
      if (f.departs.slice(0, 10) !== f.date) err(w, `date ${f.date} must be the UTC date of departs (${f.departs.slice(0, 10)})`);
    }
  }
  for (const a of ds.fleet.aircraft) {
    const legs = ds.fleet.flights.filter((f) => f.aircraftId === a.id && f.departs && f.arrives).sort((x, y) => x.departs!.localeCompare(y.departs!));
    for (let i = 1; i < legs.length; i++) {
      const prev = legs[i - 1]!;
      const leg = legs[i]!;
      const w = `fleet/${leg.id}`;
      if (leg.from !== prev.to) err(w, `departs ${leg.from} but ${a.id} is at ${prev.to} after ${prev.id}`);
      const turn = (Date.parse(leg.departs!) - Date.parse(prev.arrives!)) / 60_000;
      if (turn < 0) err(w, `departs before ${prev.id} arrives`);
      else if (turn < MIN_TURN_MINUTES) warn(w, `only ${turn} min after ${prev.id} arrives (minimum turnaround ${MIN_TURN_MINUTES})`);
    }
  }
  if (ds.airports) {
    if (!sources.has(ds.airports.source.id)) err("airports.json", `unknown source ${ds.airports.source.id}`);
    if (!ds.reference.etops) warn("reference.json", "airports.json is present but there are no etops rules, so routes are not checked");
  }
  for (const [flightId, r] of routeChecks(ds)) {
    const f = ds.fleet.flights.find((x) => x.id === flightId)!;
    const w = `fleet/${flightId}`;
    if (!r.ok) {
      warn(w, `route not checked: ${r.reason}`);
      continue;
    }
    const c = r.check;
    const why = `farthest point ${c.farthest.nm} nm (${c.farthest.minutes} min at ${c.speedKt} kt) from ${c.farthest.nearest[0]}`;
    for (const cap of c.requires) {
      if (!f.plannedCapabilities.includes(cap as never)) warn(w, `route needs ${cap} (${why}) but the flight was planned without it; it is added to the plan`);
    }
    if (c.beyondMax) warn(w, `route goes beyond ${ds.reference.etops!.maxMinutes} minutes from an adequate airport (${why})`);
  }
  const deferralAircraft = new Map(ds.fleet.deferrals.map((d) => [d.id, d.aircraftId]));
  const tlIds = new Set<string>();
  for (const t of ds.fleet.techLog) {
    const w = `fleet/${t.id}`;
    if (tlIds.has(t.id)) err(w, "duplicate tech-log id");
    tlIds.add(t.id);
    const typeId = aircraft.get(t.aircraftId);
    if (!typeId) err(w, `unknown aircraft ${t.aircraftId}`);
    if (t.flightId) {
      const f = ds.fleet.flights.find((x) => x.id === t.flightId);
      if (!f) err(w, `unknown flight ${t.flightId}`);
      else if (f.aircraftId !== t.aircraftId) err(w, `flight ${t.flightId} was not flown by ${t.aircraftId}`);
    }
    if (t.resultedIn && deferralAircraft.get(t.resultedIn) !== t.aircraftId) {
      err(w, `deferral ${t.resultedIn} does not exist for ${t.aircraftId}`);
    }
    const systems = new Set(ds.types.find((x) => x.aircraftType.id === typeId)?.systems.map((s) => s.id) ?? []);
    for (const s of t.systems) if (!systems.has(s)) err(w, `unknown system ${s} for ${typeId}`);
  }

  issues.push(...validateAssets(ds, ds.assets));
  return issues;
}

// ---------- graph building ----------

function intervalFor(ds: Dataset, m: MelItemInput): number {
  if (m.category === "A") return m.intervalDays ?? 0;
  const cat = ds.reference.repairCategories.find((c) => c.id === m.category);
  return cat?.intervalDays ?? 0;
}

/** Deferral node properties, including the computed due date. */
export function deferralProps(d: DeferralInput, intervalDays: number): Props {
  return {
    status: d.status,
    melAta: d.melAta,
    unit: d.unit,
    discoveredOn: d.discoveredOn,
    dueOn: dueOn(d.discoveredOn, intervalDays),
    squawk: d.squawk,
  };
}

/** Turn a validated data set into nodes and relationships. */
export function buildGraph(ds: Dataset): Graph {
  const { nodes, edges, node, edge } = graphBuilder();

  for (const c of ds.reference.repairCategories) node("RepairCategory", c.id, { intervalDays: c.intervalDays, description: c.description });
  for (const c of ds.reference.capabilities) node("Capability", c.id, { name: c.name });
  for (const c of ds.reference.ataChapters) node("AtaChapter", c.id, { title: c.title });
  // Chapters that only the full MMEL uses take their title from the document.
  const knownChapters = new Set(ds.reference.ataChapters.map((c) => c.id as string));
  for (const mmel of ds.mmels.values()) {
    for (const r of mmel.reliefs) {
      if (/^\d{2}$/.test(r.chapter) && !knownChapters.has(r.chapter)) {
        knownChapters.add(r.chapter);
        node("AtaChapter", r.chapter, { title: r.chapterTitle });
      }
    }
  }
  for (const s of ds.reference.sources) {
    node("Source", s.id, { title: s.title, publisher: s.publisher, url: s.url, revision: s.revision, note: s.note });
  }

  const melIntervals = new Map<string, number>();

  for (const file of ds.types) {
    const t = file.aircraftType;
    node("AircraftType", t.id, { manufacturer: t.manufacturer, family: t.family, models: t.models });
    edge("DOCUMENTED_IN", ["AircraftType", t.id], ["Source", t.sourceId]);

    for (const s of file.systems) {
      const id = systemId(t.id, s.id);
      node("System", id, {
        typeId: t.id,
        code: s.id,
        name: s.name,
        ata: s.ata,
        kind: s.kind,
        essential: s.essential ?? s.kind === "component",
        keywords: s.keywords,
      });
      edge("PART_OF", ["System", id], ["AircraftType", t.id]);
      edge("IN_CHAPTER", ["System", id], ["AtaChapter", s.ata]);
      s.dependsOn.forEach((group, g) => {
        for (const dep of group) edge("DEPENDS_ON", ["System", id], ["System", systemId(t.id, dep)], { group: g });
      });
      for (const cap of s.requiredFor) edge("REQUIRED_FOR", ["System", id], ["Capability", cap]);
    }

    const mmel = ds.mmels.get(t.id);
    for (const m of file.melItems) {
      const id = melItemId(t.id, m.ata);
      const intervalDays = intervalFor(ds, m);
      melIntervals.set(id, intervalDays);
      const check = mmel ? verifyCurated(mmel, { typeId: t.id, ...m }) : null;
      const verification = check ? check.status : m.verification;
      const firstRelief = mmel?.byItem.get(m.ata)?.[0];
      const matched = check?.relief ? mmel?.byItem.get(m.ata)?.[check.relief - 1] : undefined;
      if (check?.relief) edge("SELECTED_RELIEF", ["MelItem", id], ["Relief", `${id}/R${check.relief}`]);
      if (matched && m.procedures.length === 0) edges.push(...procedureEdges(nodes, id, m.ata, deriveRelief(matched.remarks)));
      node("MelItem", id, {
        typeId: t.id,
        ata: m.ata,
        title: m.title,
        category: m.category,
        intervalDays,
        installed: m.installed,
        required: m.required,
        remarks: m.remarks,
        keywords: m.governs.map((g) => file.systems.find((s) => s.id === g)?.keywords ?? "").join(" "),
        verification,
        sourceLocator: m.sourceLocator ?? (firstRelief ? firstRelief.pageLabel : `ATA ${m.ata}`),
        origin: "curated",
      });
      edge("APPLIES_TO", ["MelItem", id], ["AircraftType", t.id]);
      edge("IN_CHAPTER", ["MelItem", id], ["AtaChapter", m.ata.slice(0, 2)]);
      edge("HAS_CATEGORY", ["MelItem", id], ["RepairCategory", m.category]);
      edge("CITES", ["MelItem", id], ["Source", t.sourceId], firstRelief ? { page: firstRelief.page } : {});
      for (const g of m.governs) edge("GOVERNS", ["MelItem", id], ["System", systemId(t.id, g)]);
      for (const g of m.considersInop) edge("CONSIDERS_INOP", ["MelItem", id], ["System", systemId(t.id, g)]);
      for (const g of m.requiresOperative) edge("REQUIRES_OPERATIVE", ["MelItem", id], ["System", systemId(t.id, g)]);
      for (const c of m.prohibits) edge("PROHIBITS", ["MelItem", id], ["Capability", c]);
      m.procedures.forEach((p, i) => {
        const pid = `${id}/${p.kind}${i + 1}`;
        node("Procedure", pid, { kind: p.kind, text: p.text, order: i + 1 });
        edge("REQUIRES_PROCEDURE", ["MelItem", id], ["Procedure", pid], { order: i + 1 });
      });
    }

    // The full MMEL: relief rows for every item, plus items the curated layer does not model.
    if (mmel) {
      const curated = new Set(file.melItems.map((m) => m.ata));
      const generated = buildMmelGraph(mmel, t.sourceId, curated, buildLinks(mmel).links);
      const days = new Map(ds.reference.repairCategories.map((c) => [c.id as string, c.intervalDays]));
      for (const n of generated.nodes) {
        if (n.label === "MelItem") {
          n.props.intervalDays = days.get(String(n.props.category)) ?? 0;
          melIntervals.set(n.id, Number(n.props.intervalDays));
        }
        nodes.push(n);
      }
      edges.push(...generated.edges);

      // A snapshot of the source page behind every relief row, when `npm run mmel` rendered them.
      if (ds.pagesDir) {
        const reliefPages = new Map<string, ReliefPage>();
        for (const [ata, reliefs] of mmel.byItem) {
          reliefs.forEach((r, i) => reliefPages.set(`${t.id}/${ata}/R${i + 1}`, { page: r.page, label: r.pageLabel, ata, title: r.title }));
        }
        const pages = buildPageAssets(ds.root, ds.pagesDir, t.id, t.sourceId, reliefPages);
        nodes.push(...pages.nodes);
        edges.push(...pages.edges);
      }
    }
  }

  const typeOf = new Map(ds.fleet.aircraft.map((a) => [a.id, a.typeId]));
  for (const a of ds.fleet.aircraft) {
    node("Aircraft", a.id, { typeId: a.typeId, model: a.model });
    edge("OF_TYPE", ["Aircraft", a.id], ["AircraftType", a.typeId]);
    for (const c of a.certifiedFor) edge("CERTIFIED_FOR", ["Aircraft", a.id], ["Capability", c]);
  }
  for (const d of ds.fleet.deferrals) {
    const typeId = typeOf.get(d.aircraftId) ?? "";
    const mid = melItemId(typeId, d.melAta);
    node("Deferral", d.id, deferralProps(d, melIntervals.get(mid) ?? 0));
    edge("HAS_DEFERRAL", ["Aircraft", d.aircraftId], ["Deferral", d.id]);
    edge("AGAINST", ["Deferral", d.id], ["MelItem", mid]);
    edge("INOP_UNIT", ["Deferral", d.id], ["System", systemId(typeId, d.unit)]);
  }

  const routes = routeChecks(ds);
  const airportById = new Map((ds.airports?.airports ?? []).map((a) => [a.icao, a]));
  const airportNodes = new Set<string>();
  const airportNode = (icao: string) => {
    const a = airportById.get(icao);
    if (!a || airportNodes.has(icao)) return;
    airportNodes.add(icao);
    node("Airport", icao, {
      iata: a.iata,
      name: a.name,
      city: a.city,
      country: a.country,
      lat: a.lat,
      lon: a.lon,
      elevationFt: a.elevationFt,
      longestRunwayFt: a.longestRunwayFt,
    });
    edge("LISTED_IN", ["Airport", icao], ["Source", ds.airports!.source.id]);
  };
  for (const f of ds.fleet.flights) {
    const route = routes.get(f.id);
    const planned = effectiveCapabilities(f.plannedCapabilities, route);
    const c = route?.ok ? route.check : null;
    node("Flight", f.id, {
      number: f.number,
      aircraftId: f.aircraftId,
      from: f.from,
      to: f.to,
      date: f.date,
      ...(f.departs && f.arrives ? { departs: f.departs, arrives: f.arrives } : {}),
      status: f.status,
      plannedCapabilities: planned,
      declaredCapabilities: f.plannedCapabilities,
      ...(c
        ? {
            routeCapabilities: c.requires,
            routeNm: c.distanceNm,
            oneEngineInopSpeedKt: c.speedKt,
            farthestNm: c.farthest.nm,
            farthestMinutes: c.farthest.minutes,
            farthestLat: c.farthest.lat,
            farthestLon: c.farthest.lon,
            farthestAlongNm: c.farthest.alongNm,
            farthestNearest: c.farthest.nearest,
          }
        : {}),
    });
    edge("FLOWN_BY", ["Flight", f.id], ["Aircraft", f.aircraftId]);
    const declared = new Set<string>(f.plannedCapabilities);
    for (const cap of planned) edge("PLANS", ["Flight", f.id], ["Capability", cap], { source: declared.has(cap) ? "plan" : "route" });
    if (c) {
      airportNode(f.from);
      airportNode(f.to);
      edge("DEPARTS", ["Flight", f.id], ["Airport", f.from]);
      edge("ARRIVES", ["Flight", f.id], ["Airport", f.to]);
      for (const alt of c.alternates) {
        airportNode(alt.icao);
        edge("ENROUTE_ALTERNATE", ["Flight", f.id], ["Airport", alt.icao], {
          closestNm: alt.closestNm,
          closestMinutes: alt.closestMinutes,
          alongNm: alt.alongNm,
          critical: c.farthest.nearest[0] === alt.icao,
        });
      }
      for (const cap of c.requires) {
        edge("ROUTE_REQUIRES", ["Flight", f.id], ["Capability", cap], {
          farthestNm: c.farthest.nm,
          farthestMinutes: c.farthest.minutes,
          nearestAirport: c.farthest.nearest[0] ?? "",
        });
      }
    }
  }
  for (const t of ds.fleet.techLog) {
    const typeId = typeOf.get(t.aircraftId) ?? "";
    node("TechLogEntry", t.id, {
      aircraftId: t.aircraftId,
      reportedAt: t.reportedAt,
      reportedOn: t.reportedAt.slice(0, 10),
      reportedBy: t.reportedBy,
      text: t.text,
      status: t.resultedIn ? "DEFERRED" : "OPEN",
    });
    edge("WRITTEN_UP_ON", ["TechLogEntry", t.id], ["Aircraft", t.aircraftId]);
    if (t.flightId) edge("REPORTED_ON", ["TechLogEntry", t.id], ["Flight", t.flightId]);
    for (const s of t.systems) edge("ABOUT", ["TechLogEntry", t.id], ["System", systemId(typeId, s)]);
    if (t.resultedIn) edge("RESULTED_IN", ["TechLogEntry", t.id], ["Deferral", t.resultedIn]);
  }

  const assetGraph = buildAssetGraph(ds, ds.assets);
  nodes.push(...assetGraph.nodes);
  edges.push(...assetGraph.edges);

  return { nodes, edges };
}
