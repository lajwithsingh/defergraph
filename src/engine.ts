/**
 * The dispatch engine. Every rule is a Cypher query over the graph; this file
 * only sequences the queries and shapes the answer.
 *
 * Vocabulary
 *  - inoperative set: every system that must be treated as not working, either
 *    because it is deferred, because a deferred MEL item says it is
 *    "considered inoperative", or because everything it depends on is gone.
 *  - items in effect: MEL items that govern at least one inoperative system.
 *    Their restrictions apply even when no one logged a deferral against them.
 */
import { rowText as str, inTransaction, rehearse, type Connection } from "./db.js";
import { addDays, melItemId, systemId } from "./dataset.js";

export type CauseKind = "DEFERRED" | "CONSIDERED_INOP" | "DEPENDENCY";

export interface Cause {
  kind: CauseKind;
  /** Deferral that started this branch of the cascade (DEFERRED, CONSIDERED_INOP). */
  deferralId?: string;
  /** MEL item whose remark made the system "considered inoperative". */
  melItemId?: string;
  /** For DEPENDENCY: the dependency group whose members are all inoperative. */
  lostGroup?: string[];
  /** For a linked CONSIDERED_INOP: an inoperative unit of the item that triggered it. */
  viaSystem?: string;
  /** For a linked CONSIDERED_INOP: the MMEL phrase behind the link. */
  phrase?: string;
  /** Cascade round in which the system became inoperative (0 = directly). */
  round: number;
}

export interface InoperativeSystem {
  id: string;
  code: string;
  name: string;
  kind: string;
  cause: Cause;
}

export type FindingLevel = "NO_GO" | "HOLD" | "ACTION" | "INFO";

/** NO_GO: a rule forbids dispatch. HOLD: it hangs on a link the engine is not sure of; a human checks before release. */
export type Verdict = "GO" | "HOLD" | "NO_GO";
export const VERDICT_SEVERITY: Readonly<Record<Verdict, number>> = { GO: 0, HOLD: 1, NO_GO: 2 };

export function findingCodes(findings: readonly { level: FindingLevel; code: string }[]): string[] {
  return [...new Set(findings.filter((f) => f.level !== "INFO").map((f) => `${f.level}:${f.code}`))].sort();
}

export type FindingCode =
  | "DEFERRAL_EXPIRED"
  | "PREREQUISITE_INOPERATIVE"
  | "BELOW_MINIMUM_EQUIPMENT"
  | "NO_MEL_RELIEF"
  | "CAPABILITY_LOST"
  | "CAPABILITY_NOT_CERTIFIED"
  | "CONSIDERED_INOPERATIVE"
  | "CHECK_CONDITION"
  | "OPEN_WRITE_UP"
  | "WRITE_UP_NOT_ADDRESSED"
  | "DEFERRAL_DUE_TODAY";

export interface Finding {
  level: FindingLevel;
  code: FindingCode;
  message: string;
  /** Graph ids the finding is based on, in reading order. */
  evidence: string[];
  /** The same evidence split into independent reasons, each read left to right. */
  paths?: string[][];
}

export interface ProcedureStep {
  melItemId: string;
  ata: string;
  kind: "M" | "O";
  text: string;
}

export interface OpenDeferral {
  id: string;
  melItemId: string;
  ata: string;
  title: string;
  category: string;
  unit: string;
  discoveredOn: string;
  dueOn: string;
  squawk: string;
}

export interface DispatchReport {
  aircraftId: string;
  typeId: string;
  model: string;
  asOf: string;
  plannedCapabilities: string[];
  verdict: Verdict;
  openDeferrals: OpenDeferral[];
  inoperative: InoperativeSystem[];
  lostCapabilities: { id: string; because: string[] }[];
  findings: Finding[];
  procedures: ProcedureStep[];
}

export interface DispatchOptions {
  plannedCapabilities?: string[];
  /** Evaluation date, YYYY-MM-DD. Defaults to today (UTC). */
  asOf?: string;
}

export class DispatchError extends Error {}

// ---------- flights and evidence ----------

export interface FlightInfo {
  id: string;
  number: string;
  aircraftId: string;
  from: string;
  to: string;
  date: string;
  /** Scheduled times, UTC, when the flight has them. */
  departs?: string;
  arrives?: string;
  status: string;
  plannedCapabilities: string[];
}

const flightFields = `f.id AS id, f.number AS number, a.id AS aircraftId, f.from AS from, f.to AS to,
    f.date AS date, f.status AS status, f.plannedCapabilities AS caps, f.departs AS departs, f.arrives AS arrives`;

export function getFlight(conn: Connection, flightId: string): FlightInfo {
  const row = conn.query(
    `MATCH (f:Flight {id: $id})-[:FLOWN_BY]->(a:Aircraft)
     RETURN ${flightFields}`,
    { id: flightId },
  ).rows[0];
  if (!row) throw new DispatchError(`Unknown flight ${flightId}`);
  return flightFromRow(row);
}

function flightFromRow(row: Record<string, unknown>): FlightInfo {
  return {
    id: str(row.id),
    number: str(row.number),
    aircraftId: str(row.aircraftId),
    from: str(row.from),
    to: str(row.to),
    date: str(row.date),
    ...(row.departs ? { departs: str(row.departs), arrives: str(row.arrives) } : {}),
    status: str(row.status),
    plannedCapabilities: strs(row.caps),
  };
}

export function listPlannedFlights(conn: Connection, aircraftId: string): FlightInfo[] {
  return conn.query(
    `MATCH (f:Flight {status: 'PLANNED'})-[:FLOWN_BY]->(a:Aircraft {id: $id})
     RETURN ${flightFields} ORDER BY date, id`,
    { id: aircraftId },
  ).rows.map(flightFromRow);
}

/**
 * The date a flight is judged on. A deferral must still be valid when the
 * aircraft departs, so asking today about tomorrow's flight is judged on
 * tomorrow; only a date after departure (looking back) moves it later.
 */
export function flightCheckDate(flight: Pick<FlightInfo, "date">, asOf?: string): string {
  return asOf && asOf > flight.date ? asOf : flight.date;
}

/**
 * "Can this flight go?": the date and capabilities come from the Flight node.
 * Give onAircraft to check a tail swap: the same flight flown by another aircraft.
 */
export function evaluateFlight(
  conn: Connection,
  flightId: string,
  options: { asOf?: string; onAircraft?: string } = {},
): DispatchReport & { flight: FlightInfo; tailSwap: boolean } {
  return evaluateFlightInfo(conn, getFlight(conn, flightId), options);
}

export function evaluateFlightInfo(
  conn: Connection,
  flight: FlightInfo,
  options: { asOf?: string; onAircraft?: string } = {},
): ReturnType<typeof evaluateFlight> {
  const report = evaluateDispatch(conn, options.onAircraft ?? flight.aircraftId, {
    asOf: flightCheckDate(flight, options.asOf),
    plannedCapabilities: flight.plannedCapabilities,
  });
  return { ...report, flight, tailSwap: !!options.onAircraft && options.onAircraft !== flight.aircraftId };
}

export interface EvidenceItem {
  assetId: string;
  kind: string;
  title: string;
  path: string;
  mime: string;
  sha256: string | null;
  /** How the file is connected to the subject, read left to right. */
  via: string[];
}

/**
 * Every file connected to a deferral, tech-log entry, flight or aircraft:
 * files attached directly, files on the write-ups behind a deferral, and the
 * MMEL page snapshot behind the relief being applied.
 */
export function getEvidence(conn: Connection, subjectId: string): EvidenceItem[] {
  const r = conn.query(
    `CALL () {
       MATCH (a:Asset)-[r]->(n {id: $id})
       RETURN a, [a.id, type(r), n.id] AS via
       UNION
       MATCH (a:Asset)-[r]->(t:TechLogEntry)-[:RESULTED_IN]->(d:Deferral {id: $id})
       RETURN a, [a.id, type(r), t.id, 'RESULTED_IN', d.id] AS via
       UNION
       MATCH (d:Deferral {id: $id})-[:AGAINST]->(m:MelItem)-[:SELECTED_RELIEF]->(rel:Relief)-[:ON_PAGE]->(a:Asset)
       RETURN a, [d.id, 'AGAINST', m.id, 'SELECTED_RELIEF', rel.id, 'ON_PAGE', a.id] AS via
       UNION
       MATCH (a:Asset)-[r]->(t:TechLogEntry)-[:WRITTEN_UP_ON|REPORTED_ON]->(n {id: $id})
       RETURN a, [a.id, type(r), t.id] AS via
       UNION
       MATCH (a:Asset)-[r]->(d:Deferral)<-[:HAS_DEFERRAL]-(:Aircraft {id: $id})
       RETURN a, [a.id, type(r), d.id] AS via
     }
     RETURN a.id AS id, a.kind AS kind, a.title AS title, a.path AS path, a.mime AS mime, a.sha256 AS sha256, via
     ORDER BY kind, id`,
    { id: subjectId },
  );
  const seen = new Set<string>();
  const items: EvidenceItem[] = [];
  for (const row of r.rows) {
    const id = str(row.id);
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      assetId: id,
      kind: str(row.kind),
      title: str(row.title),
      path: str(row.path),
      mime: str(row.mime),
      sha256: row.sha256 === null ? null : str(row.sha256),
      via: strs(row.via),
    });
  }
  // A planned flight has few files of its own; what matters is its aircraft's open items.
  const flight = conn.query("MATCH (f:Flight {id: $id})-[:FLOWN_BY]->(a:Aircraft) RETURN a.id AS aircraft", { id: subjectId }).rows[0];
  if (flight) {
    const aircraftId = str(flight.aircraft);
    for (const e of getEvidence(conn, aircraftId)) {
      if (seen.has(e.assetId)) continue;
      seen.add(e.assetId);
      items.push({ ...e, via: [subjectId, "FLOWN_BY", aircraftId, ...e.via] });
    }
    // Open write-ups and open deferrals also bring the MMEL page behind their relief.
    const subjects = conn.query(
      `MATCH (:Aircraft {id: $a})-[:HAS_DEFERRAL]->(d:Deferral {status: 'OPEN'}) RETURN d.id AS id
       UNION
       MATCH (t:TechLogEntry)-[:WRITTEN_UP_ON]->(:Aircraft {id: $a}) RETURN t.id AS id`,
      { a: aircraftId },
    ).rows;
    for (const s of subjects) {
      for (const e of getEvidence(conn, str(s.id))) {
        if (seen.has(e.assetId)) continue;
        seen.add(e.assetId);
        items.push({ ...e, via: [subjectId, "FLOWN_BY", aircraftId, ...e.via] });
      }
    }
  }
  return items;
}

/** A search hit; `matched` says whether it came from the words, the meaning, or both. */
export interface SearchHit {
  id: string;
  title: string;
  score: number;
  matched: ("words" | "meaning")[];
}

export interface SearchResults {
  writeUps: SearchHit[];
  /** Evidence files: voice notes, photos, video, work orders, notes. */
  files: SearchHit[];
  mmelReliefs: (SearchHit & { item: string | null; aircraftType: string | null })[];
  /** MMEL page snapshots, by the items printed on them. */
  mmelPages: SearchHit[];
}

/** Keep only words: full-text query syntax in user text must not break the query. */
const words = (s: string) => s.replace(/[^A-Za-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Reciprocal rank fusion: merge ranked lists whose raw scores are not
 * comparable (BM25 full-text vs cosine similarity) by rank alone.
 */
function fuse(lists: { name: "words" | "meaning"; ids: string[] }[], k = 60) {
  const out = new Map<string, { score: number; matched: ("words" | "meaning")[] }>();
  for (const list of lists) {
    list.ids.forEach((id, rank) => {
      const e = out.get(id) ?? { score: 0, matched: [] };
      e.score += 1 / (k + rank + 1);
      e.matched.push(list.name);
      out.set(id, e);
    });
  }
  return [...out.entries()].sort((a, b) => b[1].score - a[1].score);
}

/**
 * Hybrid search, grouped by kind. Each group fuses a full-text ranking with a
 * vector (meaning) ranking when a query vector is given. Groups stay separate
 * because ~2,700 MMEL relief rows would otherwise crowd out the one write-up
 * that matters.
 */
export function searchEvidence(
  conn: Connection,
  query: string,
  limit = 5,
  typeId?: string,
  queryVector?: number[],
): SearchResults {
  const q = words(query);
  // SEARCH takes no WHERE for full text, so a type filter over-fetches and filters afterwards.
  const k = Math.max(limit * 40, 200);
  const group = (textIndex: string, vectorIndex: string, label: string, titleExpr: string, typeExpr: string, where = "true"): SearchHit[] => {
    const titles = new Map<string, string>();
    const ranked = (rows: Record<string, unknown>[]) =>
      rows.map((r) => {
        titles.set(str(r.id), str(r.title));
        return str(r.id);
      });
    // Over-fetch: SEARCH ranks the whole index, then the kind and type filters apply.
    const filter = `WITH n, score WHERE (${where}) AND ($type IS NULL OR ${typeExpr} = $type) RETURN n.id AS id, ${titleExpr} AS title ORDER BY score DESC LIMIT $k`;
    const lists: { name: "words" | "meaning"; ids: string[] }[] = [];
    if (q) {
      lists.push({
        name: "words",
        ids: ranked(conn.query(`MATCH (n:${label}) SEARCH n IN (FULLTEXT INDEX ${textIndex} FOR $q LIMIT $k) SCORE AS score ${filter}`, { q, k, type: typeId ?? null }).rows),
      });
    }
    if (queryVector) {
      lists.push({
        name: "meaning",
        ids: ranked(
          conn.query(`MATCH (n:${label}) SEARCH n IN (VECTOR INDEX ${vectorIndex} FOR vector($v, ${queryVector.length}, FLOAT32) LIMIT $k) SCORE AS score ${filter}`, {
            v: queryVector,
            k,
            type: typeId ?? null,
          }).rows,
        ),
      });
    }
    return fuse(lists)
      .slice(0, limit)
      .map(([id, e]) => ({ id, title: titles.get(id) ?? "", score: Number(e.score.toFixed(4)), matched: e.matched }));
  };
  const aircraftType = "COLLECT { MATCH (n)-[:WRITTEN_UP_ON|ABOUT_AIRCRAFT]->(:Aircraft)-[:OF_TYPE]->(t) RETURN t.id }[0]";
  const reliefs = group("relief_text", "relief_vec", "Relief", "n.ata + ' ' + n.title", "n.typeId");
  const parents = reliefs.length
    ? conn.query(
      `MATCH (m:MelItem)-[:HAS_RELIEF]->(r:Relief) WHERE r.id IN $ids
       RETURN r.id AS id, m.ata AS item, m.typeId AS aircraftType`,
      { ids: reliefs.map((hit) => hit.id) },
    ).rows
    : [];
  const parentByRelief = new Map(parents.map((row) => [str(row.id), row]));
  return {
    writeUps: group("techlog_text", "techlog_vec", "TechLogEntry", "n.text", aircraftType),
    files: group("asset_text", "asset_vec", "Asset", "n.title", "coalesce(n.typeId, $type)", "n.kind <> 'page'"),
    mmelReliefs: reliefs.map((hit) => {
      const parent = parentByRelief.get(hit.id);
      return { ...hit, item: parent ? str(parent.item) : null, aircraftType: parent ? str(parent.aircraftType) : null };
    }),
    mmelPages: group("asset_text", "asset_vec", "Asset", "n.title", "n.typeId", "n.kind = 'page'"),
  };
}

export interface MelCandidate {
  item: string;
  ata: string;
  title: string;
  category: string;
  installed: number;
  required: number;
  /** Unit codes to pass to a what-if, in the order the item governs them. */
  units: string[];
  /** "exact": it governs a system the write-up names. "text": its relief wording or meaning matches the write-up. */
  match: "exact" | "text";
  /** Why it was suggested, in words. */
  via: string;
  /** 1.0 for an exact match; text matches are scaled to 0-0.9 relative to the best text match. */
  score: number;
}

/**
 * Which MEL items could cover a write-up or a system? Items that govern the
 * write-up's systems come first (exact, from the graph); then items whose
 * relief rows best match the write-up by wording and, with a query vector,
 * by meaning, for the same aircraft type.
 */
export function findMelItems(
  conn: Connection,
  input: { aircraftId: string; techLogId?: string; system?: string; text?: string },
  limit = 6,
  queryVector?: number[],
): MelCandidate[] {
  const { typeId } = getAircraft(conn, input.aircraftId);
  let systems: string[] = [];
  let text = input.text ?? "";
  if (input.techLogId) {
    const tl = conn.query(
      `MATCH (t:TechLogEntry {id: $t})-[:WRITTEN_UP_ON]->(:Aircraft {id: $a})
       RETURN t.text AS text, COLLECT { MATCH (t)-[:ABOUT]->(s:System) RETURN s.id } AS systems`,
      { t: input.techLogId, a: input.aircraftId },
    ).rows[0];
    if (!tl) throw new DispatchError(`${input.techLogId} is not a write-up on ${input.aircraftId}`);
    systems = strs(tl.systems);
    text = text || str(tl.text);
  }
  if (input.system) systems.push(input.system.includes("/") ? input.system : systemId(typeId, input.system));

  const describe = `RETURN m.id AS item, m.ata AS ata, m.title AS title, m.category AS category,
                            m.installed AS installed, m.required AS required,
                            COLLECT { MATCH (m)-[:GOVERNS]->(u:System) RETURN u.code ORDER BY u.code } AS units`;
  const out: MelCandidate[] = [];
  const seen = new Set<string>();
  const add = (r: Record<string, unknown>, match: "exact" | "text", via: string, score: number) => {
    const item = str(r.item);
    if (seen.has(item)) return;
    seen.add(item);
    out.push({
      item,
      ata: str(r.ata),
      title: str(r.title),
      category: str(r.category),
      installed: Number(r.installed),
      required: Number(r.required),
      units: strs(r.units),
      match,
      via,
      score,
    });
  };
  if (systems.length) {
    const rows = conn.query(
      `MATCH (m:MelItem {typeId: $type})-[:GOVERNS]->(s:System) WHERE s.id IN $systems
       WITH DISTINCT m, collect(s.code) AS hit
       ${describe}, hit`,
      { type: typeId, systems },
    ).rows;
    for (const r of rows) add(r, "exact", `governs ${strs(r.hit).join(", ")} named in the write-up`, 1);
  }

  const q = words(text);
  if (q || queryVector) {
    // Rank items by their best relief row, separately by wording and by meaning, then fuse the two rankings.
    const itemRanking = (search: string, params: Record<string, unknown>) =>
      strs(
        conn.query(
          `MATCH (r:Relief) ${search} SCORE AS score
           WITH r, score WHERE r.typeId = $type
           MATCH (m:MelItem)-[:HAS_RELIEF]->(r)
           WITH m, max(score) AS best ORDER BY best DESC LIMIT 30
           RETURN collect(m.id) AS ids`,
          { ...params, type: typeId },
        ).rows[0]?.ids,
      );
    const lists: { name: "words" | "meaning"; ids: string[] }[] = [];
    if (q) lists.push({ name: "words", ids: itemRanking("SEARCH r IN (FULLTEXT INDEX relief_text FOR $q LIMIT 200)", { q }) });
    if (queryVector) {
      lists.push({
        name: "meaning",
        ids: itemRanking(`SEARCH r IN (VECTOR INDEX relief_vec FOR vector($v, ${queryVector.length}, FLOAT32) LIMIT 200)`, { v: queryVector }),
      });
    }
    const fused = fuse(lists).filter(([id]) => !seen.has(id)).slice(0, limit);
    const best = fused[0]?.[1].score ?? 1;
    const rows = new Map(
      conn.query(`MATCH (m:MelItem) WHERE m.id IN $ids ${describe}`, { ids: fused.map(([id]) => id) }).rows.map((r) => [str(r.item), r]),
    );
    for (const [id, e] of fused) {
      const r = rows.get(id);
      if (!r) continue;
      const how = e.matched.length === 2 ? "wording and meaning" : e.matched[0] === "meaning" ? "meaning" : "wording";
      add(r, "text", `relief ${how} match the write-up`, Number(((e.score / best) * 0.9).toFixed(2)));
    }
  }
  return out.slice(0, limit);
}

const today = () => new Date().toISOString().slice(0, 10);

const strs = (v: unknown) => (Array.isArray(v) ? v.map(str) : []);

// ---------- aircraft and deferrals ----------

interface AircraftRow {
  id: string;
  typeId: string;
  model: string;
  certified: string[];
}

export function listAircraft(conn: Connection): Omit<AircraftRow, "certified">[] {
  return conn.query(
    "MATCH (a:Aircraft)-[:OF_TYPE]->(t:AircraftType) RETURN a.id AS id, a.model AS model, t.id AS typeId ORDER BY id",
  ).rows.map((row) => ({ id: str(row.id), typeId: str(row.typeId), model: str(row.model) }));
}

export function getAircraft(conn: Connection, aircraftId: string): AircraftRow {
  const r = conn.query(
    `MATCH (a:Aircraft {id: $id})-[:OF_TYPE]->(t:AircraftType)
     OPTIONAL MATCH (a)-[:CERTIFIED_FOR]->(c:Capability)
     RETURN a.id AS id, t.id AS typeId, a.model AS model, collect(c.id) AS certified`,
    { id: aircraftId },
  );
  const row = r.rows[0];
  if (!row) throw new DispatchError(`Unknown aircraft ${aircraftId}`);
  return { id: str(row.id), typeId: str(row.typeId), model: str(row.model), certified: strs(row.certified).sort() };
}

interface DetailedDeferral extends OpenDeferral {
  systemName: string;
  systemAta: string;
}

export function listOpenDeferrals(conn: Connection, aircraftId: string): OpenDeferral[];
export function listOpenDeferrals(conn: Connection, aircraftId: string, options: { systemDetails: true }): DetailedDeferral[];
export function listOpenDeferrals(conn: Connection, aircraftId: string, options?: { systemDetails: true }): OpenDeferral[] {
  const r = conn.query(
    `MATCH (:Aircraft {id: $id})-[:HAS_DEFERRAL]->(d:Deferral {status: 'OPEN'})
     MATCH (d)-[:AGAINST]->(m:MelItem)
     MATCH (d)-[:INOP_UNIT]->(s:System)
     RETURN d.id AS id, m.id AS melItemId, m.ata AS ata, m.title AS title, m.category AS category,
            s.id AS unit, d.discoveredOn AS discoveredOn, d.dueOn AS dueOn, d.squawk AS squawk,
            s.name AS systemName, coalesce(s.ata, split(m.ata, '-')[0]) AS systemAta
     ORDER BY d.id`,
    { id: aircraftId },
  );
  return r.rows.map((row) => ({
    id: str(row.id),
    melItemId: str(row.melItemId),
    ata: str(row.ata),
    title: str(row.title),
    category: str(row.category),
    unit: str(row.unit),
    discoveredOn: str(row.discoveredOn),
    dueOn: str(row.dueOn),
    squawk: str(row.squawk),
    ...(options?.systemDetails ? { systemName: str(row.systemName), systemAta: str(row.systemAta) } : {}),
  }));
}

interface WriteUpSystem {
  id: string;
  name: string;
  ata: string | null;
}

export function listOpenWriteUps(conn: Connection, aircraftId: string, asOf: string) {
  return conn.query(
    `MATCH (t:TechLogEntry {status: 'OPEN'})-[:WRITTEN_UP_ON]->(:Aircraft {id: $id})
     WHERE t.reportedOn <= $asOf
     RETURN t.id AS id, t.text AS text, t.reportedAt AS at, t.reportedBy AS by, t.reportedOn AS on,
            COLLECT {
              MATCH (t)-[:ABOUT]->(s:System)
              RETURN { id: s.id, name: s.name, ata: s.ata }
            } AS systems
     ORDER BY id`,
    { id: aircraftId, asOf },
  ).rows.map((row) => ({
    id: str(row.id), text: str(row.text), at: str(row.at), by: str(row.by), on: str(row.on),
    systems: row.systems as WriteUpSystem[],
  }));
}

// ---------- the cascade ----------

/**
 * Compute the inoperative set as a fixpoint.
 *
 * Round 0 seeds deferred units and the systems their MEL items consider
 * inoperative. Each later round is one Cypher statement that finds systems
 * with a dependency group whose members are all inoperative. The loop stops
 * when a round adds nothing; it is bounded by the number of systems.
 */
export function computeInoperative(conn: Connection, aircraftId: string): Map<string, InoperativeSystem> {
  const { typeId } = getAircraft(conn, aircraftId);
  const inop = new Map<string, InoperativeSystem>();
  const add = (row: Record<string, unknown>, cause: Cause) => {
    const id = str(row.id);
    if (inop.has(id)) return false;
    inop.set(id, { id, code: str(row.code), name: str(row.name), kind: str(row.kind), cause });
    return true;
  };

  const seeds = conn.query(
    `MATCH (:Aircraft {id: $id})-[:HAS_DEFERRAL]->(d:Deferral {status: 'OPEN'})-[:INOP_UNIT]->(s:System)
     RETURN s.id AS id, s.code AS code, s.name AS name, s.kind AS kind, d.id AS deferralId
     ORDER BY d.id`,
    { id: aircraftId },
  );
  for (const row of seeds.rows) add(row, { kind: "DEFERRED", deferralId: str(row.deferralId), round: 0 });

  const considered = conn.query(
    `MATCH (:Aircraft {id: $id})-[:HAS_DEFERRAL]->(d:Deferral {status: 'OPEN'})-[:AGAINST]->(m:MelItem)
     MATCH (m)-[:CONSIDERS_INOP]->(s:System)
     RETURN s.id AS id, s.code AS code, s.name AS name, s.kind AS kind, d.id AS deferralId, m.id AS melItemId
     ORDER BY d.id, s.id`,
    { id: aircraftId },
  );
  for (const row of considered.rows) {
    add(row, { kind: "CONSIDERED_INOP", deferralId: str(row.deferralId), melItemId: str(row.melItemId), round: 0 });
  }

  const totalSystems = Number(
    conn.query(`MATCH (s:System {typeId: $typeId}) RETURN count(s) AS n`, { typeId }).rows[0]?.n ?? 0,
  );
  for (let round = 1; round <= totalSystems; round++) {
    const r = conn.query(
      `MATCH (x:System {typeId: $typeId})-[d:DEPENDS_ON]->(y:System)
       WHERE NOT x.id IN $inop
       WITH x, d.group AS g, collect(y.id) AS members
       WHERE all(m IN members WHERE m IN $inop)
       WITH x, g, members ORDER BY g
       WITH x, collect(members)[0] AS lost
       RETURN x.id AS id, x.code AS code, x.name AS name, x.kind AS kind, lost
       ORDER BY id`,
      { typeId, inop: [...inop.keys()] },
    );
    let added = 0;
    for (const row of r.rows) if (add(row, { kind: "DEPENDENCY", lostGroup: strs(row.lost), round })) added++;

    // MMEL remarks such as "associated pack is considered inoperative": an item in
    // effect takes the referenced item's units down too. Only high-confidence links
    // act here; "some" scope takes one unit, and only if none is down yet.
    const linked = conn.query(
      `MATCH (m:MelItem {typeId: $typeId})-[:GOVERNS]->(g:System)
       WHERE g.id IN $inop
       WITH m, min(g.id) AS via
       MATCH (m)-[:SELECTED_RELIEF]->(:Relief)-[c:CONSIDERS_INOP_ITEM]->(t:MelItem)
       WHERE c.hard = true
         AND (c.scope = 'all' OR NOT EXISTS { (t)-[:GOVERNS]->(z:System) WHERE z.id IN $inop })
       MATCH (t)-[:GOVERNS]->(s:System)
       WHERE NOT s.id IN $inop
       WITH m, via, c, t, s ORDER BY s.id
       WITH m, via, c, t, collect(s) AS units
       WITH m, via, c, CASE WHEN c.scope = 'all' THEN units ELSE units[0..1] END AS take
       UNWIND take AS s
       RETURN s.id AS id, s.code AS code, s.name AS name, s.kind AS kind,
              m.id AS melItemId, via, c.phrase AS phrase
       ORDER BY id`,
      { typeId, inop: [...inop.keys()] },
    );
    for (const row of linked.rows) {
      const cause: Cause = {
        kind: "CONSIDERED_INOP",
        melItemId: str(row.melItemId),
        viaSystem: str(row.via),
        phrase: str(row.phrase),
        round,
      };
      if (add(row, cause)) added++;
    }
    if (added === 0) break;
  }
  return inop;
}

/**
 * The graph path that explains why `systemId` is inoperative: from the system
 * down its DEPENDS_ON edges to a directly deferred or considered-inoperative
 * system, passing only through inoperative systems.
 */
export function explainInoperative(
  conn: Connection,
  aircraftId: string,
  sysId: string,
  precomputed?: Map<string, InoperativeSystem>,
): string[] {
  return explainWith(conn, aircraftId, sysId, precomputed ?? computeInoperative(conn, aircraftId), 0);
}

function explainWith(
  conn: Connection,
  aircraftId: string,
  sysId: string,
  inop: Map<string, InoperativeSystem>,
  depth: number,
): string[] {
  const target = inop.get(sysId);
  if (!target || depth > 12) return [];
  // A chain ends at a system that went down for a reason other than a dependency.
  const roots = [...inop.values()].filter((s) => s.cause.kind !== "DEPENDENCY").map((s) => s.id);
  const r = conn.query(
    `MATCH p = (x:System {id: $sys})-[:DEPENDS_ON]->{0,12}(root:System)
     WHERE root.id IN $roots AND all(n IN nodes(p) WHERE n.id IN $inop)
     RETURN [n IN nodes(p) | n.id] AS chain
     ORDER BY length(p) ASC
     LIMIT 1`,
    { sys: sysId, roots, inop: [...inop.keys()] },
  );
  const chain = strs(r.rows[0]?.chain).reverse();
  const root = chain[0] ? inop.get(chain[0]) : undefined;
  const origin: string[] = [];
  if (root?.cause.viaSystem && !root.cause.deferralId) {
    // Reached through an MMEL "considered inoperative" link: explain the item that triggered it.
    origin.push(...explainWith(conn, aircraftId, root.cause.viaSystem, inop, depth + 1));
  }
  if (root?.cause.deferralId) origin.push(root.cause.deferralId);
  if (root?.cause.melItemId) origin.push(root.cause.melItemId);
  return [...origin, ...chain];
}

// ---------- dispatch evaluation ----------

/** Evaluate every dispatch rule for one aircraft and return the full report. */
export function evaluateDispatch(conn: Connection, aircraftId: string, options: DispatchOptions = {}): DispatchReport {
  const asOf = options.asOf ?? today();
  const requested = new Set(options.plannedCapabilities ?? []);
  // An ETOPS flight beyond 120 minutes is still an ETOPS flight.
  if (requested.has("ETOPS_BEYOND_120")) requested.add("ETOPS");
  const planned = [...requested].sort();
  const aircraft = getAircraft(conn, aircraftId);
  const deferrals = listOpenDeferrals(conn, aircraftId);
  const inopMap = computeInoperative(conn, aircraftId);
  const inopIds = [...inopMap.keys()];
  const findings: Finding[] = [];

  // 1. Expired deferrals.
  for (const d of deferrals) {
    if (d.dueOn < asOf) {
      findings.push({
        level: "NO_GO",
        code: "DEFERRAL_EXPIRED",
        message: `${d.id} (${d.ata} ${d.title}, category ${d.category}) expired at the end of ${d.dueOn}.`,
        evidence: [d.id, d.melItemId],
      });
    } else if (d.dueOn === asOf) {
      // The due date is inclusive: still valid today, gone tomorrow.
      findings.push({
        level: "ACTION",
        code: "DEFERRAL_DUE_TODAY",
        message: `${d.id} (${d.ata} ${d.title}, category ${d.category}) is valid through the end of ${d.dueOn} only. Repair it or extend it before any flight that departs after today.`,
        evidence: [d.id, d.melItemId],
      });
    }
  }

  // 1b. A tech-log write-up that is neither rectified nor deferred grounds the aircraft.
  for (const row of listOpenWriteUps(conn, aircraftId, asOf)) {
    findings.push({
      level: "NO_GO",
      code: "OPEN_WRITE_UP",
      message: `${row.id} (${row.by}, ${row.on}) is not rectified or deferred: "${row.text}"`,
      evidence: [row.id, ...row.systems.map((system) => system.id)],
    });
  }

  // 1c. A write-up closed by a deferral that does not cover what the write-up reported.
  // Deferring "GEN 1 DRIVE light, IDG oil temperature high" as a light-only item leaves the IDG fault untreated.
  const unaddressed = conn.query(
    `MATCH (:Aircraft {id: $id})-[:HAS_DEFERRAL]->(d:Deferral {status: 'OPEN'})<-[:RESULTED_IN]-(t:TechLogEntry)
     MATCH (t)-[:ABOUT]->(s:System)
     WHERE NOT EXISTS { (d)-[:INOP_UNIT]->(s) }
       AND NOT EXISTS { (d)-[:AGAINST]->(:MelItem)-[:GOVERNS]->(s) }
     MATCH (d)-[:AGAINST]->(m:MelItem)
     RETURN t.id AS tl, d.id AS deferral, m.id AS item, m.ata AS ata, m.title AS title, collect(s.id) AS reported
     ORDER BY tl`,
    { id: aircraftId },
  );
  for (const row of unaddressed.rows) {
    const reported = strs(row.reported);
    findings.push({
      level: "NO_GO",
      code: "WRITE_UP_NOT_ADDRESSED",
      message: `${row.tl} reports ${reported.map((s) => s.replace(/^[A-Z0-9]+\//, "")).join(", ")}, but ${row.deferral} defers ${row.ata} ${row.title}, which does not cover it.`,
      evidence: [str(row.tl), str(row.deferral), str(row.item), ...reported],
    });
  }

  // 2. Relief conditions: an item in effect requires a system that is inoperative.
  const prereq = conn.query(
    `MATCH (m:MelItem {typeId: $typeId})-[:GOVERNS]->(g:System)
     WHERE g.id IN $inop
     WITH DISTINCT m
     MATCH (m)-[:REQUIRES_OPERATIVE]->(need:System)
     WHERE need.id IN $inop
     RETURN m.id AS item, m.ata AS ata, m.title AS title, need.id AS need, need.name AS needName
     ORDER BY ata, need`,
    { typeId: aircraft.typeId, inop: inopIds },
  );
  for (const row of prereq.rows) {
    const chain = explainInoperative(conn, aircraftId, str(row.need), inopMap);
    findings.push({
      level: "NO_GO",
      code: "PREREQUISITE_INOPERATIVE",
      message: `${row.ata} ${row.title} relief requires ${row.needName} to be operative, but it is inoperative.`,
      evidence: [str(row.item), ...chain],
    });
  }

  // 2b. Relief conditions read from the MMEL remarks ("provided X operates normally").
  // A "some" reference is broken only when every unit of X is down; "both"/"all" when any is.
  const reported = new Set(
    findings.filter((f) => f.code === "PREREQUISITE_INOPERATIVE").map((f) => `${f.evidence[0]}|${f.evidence.at(-1)}`),
  );
  const linkedPrereq = conn.query(
    `MATCH (m:MelItem {typeId: $typeId})-[:GOVERNS]->(g:System)
     WHERE g.id IN $inop
     WITH DISTINCT m
     MATCH (m)-[:SELECTED_RELIEF]->(:Relief)-[q:REQUIRES_ITEM]->(t:MelItem)
     WITH m, q, t,
          COUNT { (t)-[:GOVERNS]->() } AS total,
          [(t)-[:GOVERNS]->(z:System) WHERE z.id IN $inop | z.id] AS down
     WHERE size(down) > 0 AND (q.scope = 'all' OR size(down) = total)
     RETURN m.id AS item, m.ata AS ata, m.title AS title, t.id AS target, t.ata AS targetAta, t.title AS targetTitle,
            q.phrase AS phrase, q.confidence AS confidence, q.hard AS hard, down
     ORDER BY ata, targetAta`,
    { typeId: aircraft.typeId, inop: inopIds },
  );
  for (const row of linkedPrereq.rows) {
    const down = strs(row.down);
    const chain = explainInoperative(conn, aircraftId, down[0]!, inopMap);
    if (reported.has(`${str(row.item)}|${chain.at(-1)}`)) continue; // same rule as a curated one
    const hard = row.hard === true;
    findings.push({
      level: hard ? "NO_GO" : "HOLD",
      code: hard ? "PREREQUISITE_INOPERATIVE" : "CHECK_CONDITION",
      message: hard
        ? `${row.ata} ${row.title} relief requires "${row.phrase}" (${row.targetAta} ${row.targetTitle}) to operate normally, but it is inoperative.`
        : `${row.ata} ${row.title} relief mentions "${row.phrase}"; it may refer to ${row.targetAta} ${row.targetTitle}, which is inoperative. Check the condition (link confidence ${row.confidence}).`,
      evidence: [str(row.item), str(row.target), ...chain],
      paths: [[str(row.item), str(row.target)], chain],
    });
  }

  // 2c. Weaker "considered inoperative" links do not change the cascade; they hold the release for a check.
  const softInop = conn.query(
    `MATCH (m:MelItem {typeId: $typeId})-[:GOVERNS]->(g:System)
     WHERE g.id IN $inop
     WITH DISTINCT m
     MATCH (m)-[:SELECTED_RELIEF]->(:Relief)-[c:CONSIDERS_INOP_ITEM]->(t:MelItem)
     WHERE c.hard = false
     RETURN m.id AS item, m.ata AS ata, t.id AS target, t.ata AS targetAta, t.title AS targetTitle,
            c.phrase AS phrase, c.confidence AS confidence
     ORDER BY ata, targetAta`,
    { typeId: aircraft.typeId, inop: inopIds },
  );
  for (const row of softInop.rows) {
    findings.push({
      level: "HOLD",
      code: "CHECK_CONDITION",
      message: `${row.ata} relief says "${row.phrase}" is considered inoperative; it may refer to ${row.targetAta} ${row.targetTitle} (link confidence ${row.confidence}).`,
      evidence: [str(row.item), str(row.target)],
    });
  }

  // 3. Minimum equipment count, including units only considered inoperative.
  const minimum = conn.query(
    `MATCH (m:MelItem {typeId: $typeId})-[:GOVERNS]->(s:System)
     WITH m, count(s) AS installed, [x IN collect(s.id) WHERE x IN $inop] AS down
     WHERE size(down) > 0 AND installed - size(down) < m.required
     RETURN m.id AS item, m.ata AS ata, m.title AS title, installed, m.required AS required, down
     ORDER BY ata`,
    { typeId: aircraft.typeId, inop: inopIds },
  );
  for (const row of minimum.rows) {
    const down = strs(row.down);
    findings.push({
      level: "NO_GO",
      code: "BELOW_MINIMUM_EQUIPMENT",
      message: `${row.ata} ${row.title}: ${Number(row.installed) - down.length} of ${row.installed} operative, ${row.required} required.`,
      evidence: [str(row.item), ...down],
    });
  }

  // 4. Essential systems with no MEL item to give relief.
  const noRelief = conn.query(
    `MATCH (s:System {typeId: $typeId})
     WHERE s.id IN $inop AND s.essential = true
       AND NOT EXISTS { (:MelItem)-[:GOVERNS]->(s) }
     RETURN s.id AS id, s.name AS name
     ORDER BY id`,
    { typeId: aircraft.typeId, inop: inopIds },
  );
  for (const row of noRelief.rows) {
    findings.push({
      level: "NO_GO",
      code: "NO_MEL_RELIEF",
      message: `${row.name} is inoperative and no MEL item allows dispatch without it.`,
      evidence: explainInoperative(conn, aircraftId, str(row.id), inopMap),
    });
  }

  // 5. Systems pulled in by the cascade that carry their own MEL item.
  const deferredUnits = new Set(deferrals.map((d) => d.unit));
  const pulledIn = conn.query(
    `MATCH (m:MelItem {typeId: $typeId})-[:GOVERNS]->(s:System)
     WHERE s.id IN $inop AND NOT s.id IN $deferred
     RETURN m.id AS item, m.ata AS ata, m.title AS title, s.id AS sys, s.name AS name
     ORDER BY ata, sys`,
    { typeId: aircraft.typeId, inop: inopIds, deferred: [...deferredUnits] },
  );
  for (const row of pulledIn.rows) {
    findings.push({
      level: "ACTION",
      code: "CONSIDERED_INOPERATIVE",
      message: `${row.name} must be treated as inoperative; apply ${row.ata} ${row.title}.`,
      evidence: [str(row.item), ...explainInoperative(conn, aircraftId, str(row.sys), inopMap)],
    });
  }

  // 6. Capabilities lost through system requirements or MEL prohibitions.
  const caps = conn.query(
    `CALL () {
       MATCH (s:System {typeId: $typeId})-[:REQUIRED_FOR]->(c:Capability)
       WHERE s.id IN $inop
       RETURN c.id AS cap, s.id AS because
       UNION
       MATCH (m:MelItem {typeId: $typeId})-[:GOVERNS]->(s:System)
       WHERE s.id IN $inop
       MATCH (m)-[:PROHIBITS]->(c:Capability)
       RETURN c.id AS cap, m.id AS because
     }
     RETURN cap, collect(DISTINCT because) AS because
     ORDER BY cap`,
    { typeId: aircraft.typeId, inop: inopIds },
  );
  const lostCapabilities = caps.rows.map((row) => ({ id: str(row.cap), because: strs(row.because).sort() }));
  // Losing ETOPS altogether also rules out ETOPS beyond 120 minutes.
  const etops = lostCapabilities.find((c) => c.id === "ETOPS");
  const beyond = lostCapabilities.find((c) => c.id === "ETOPS_BEYOND_120");
  if (etops && !beyond) lostCapabilities.push({ id: "ETOPS_BEYOND_120", because: etops.because });
  else if (etops && beyond) beyond.because = [...new Set([...beyond.because, ...etops.because])].sort();
  lostCapabilities.sort((a, b) => a.id.localeCompare(b.id));
  for (const cap of planned) {
    if (!aircraft.certified.includes(cap)) {
      findings.push({
        level: "NO_GO",
        code: "CAPABILITY_NOT_CERTIFIED",
        message: `${aircraft.id} is not certified for ${cap}.`,
        evidence: [aircraft.id, cap],
      });
    }
  }
  for (const lost of lostCapabilities) {
    findings.push({
      level: planned.includes(lost.id) ? "NO_GO" : "INFO",
      code: "CAPABILITY_LOST",
      message: planned.includes(lost.id)
        ? `${lost.id} is required for this flight but is not available.`
        : `${lost.id} is not available.`,
      // Every reason reads as one chain from a deferral to the capability:
      //   system needed for it:   DEF-0001 -> APU -> APU-GEN -> REQUIRED_FOR -> ETOPS
      //   MEL item ruling it out: DEF-0001 -> APU -> GOVERNED_BY -> 49-01 -> PROHIBITS -> ETOPS
      ...(() => {
        const paths = lost.because.map((id) => {
          if (inopMap.has(id)) return [...explainInoperative(conn, aircraftId, id, inopMap), "REQUIRED_FOR", lost.id];
          const unit = conn
            .query(`MATCH (:MelItem {id: $item})-[:GOVERNS]->(s:System) WHERE s.id IN $inop RETURN s.id AS id ORDER BY id LIMIT 1`, {
              item: id,
              inop: inopIds,
            })
            .rows[0];
          const chain = unit ? explainInoperative(conn, aircraftId, str(unit.id), inopMap) : [];
          return [...chain, "GOVERNED_BY", id, "PROHIBITS", lost.id];
        });
        return { evidence: paths.flat(), paths };
      })(),
    });
  }

  // 7. Procedures for every item in effect: all (M) steps before any (O) step.
  const procs = conn.query(
    `MATCH (m:MelItem {typeId: $typeId})-[:GOVERNS]->(s:System)
     WHERE s.id IN $inop
     WITH DISTINCT m
     MATCH (m)-[r:REQUIRES_PROCEDURE]->(p:Procedure)
     RETURN m.id AS item, m.ata AS ata, p.kind AS kind, p.text AS text, r.order AS ord
     ORDER BY kind, ata, ord`,
    { typeId: aircraft.typeId, inop: inopIds },
  );
  const procedures: ProcedureStep[] = procs.rows.map((row) => ({
    melItemId: str(row.item),
    ata: str(row.ata),
    kind: str(row.kind) === "M" ? "M" : "O",
    text: str(row.text),
  }));

  const order: Record<FindingLevel, number> = { NO_GO: 0, HOLD: 1, ACTION: 2, INFO: 3 };
  findings.sort((a, b) => order[a.level] - order[b.level]);

  return {
    aircraftId: aircraft.id,
    typeId: aircraft.typeId,
    model: aircraft.model,
    asOf,
    plannedCapabilities: planned,
    // Two passes over soft links: strict (soft = hard) and permissive (soft ignored); if they disagree, HOLD.
    verdict: findings.some((f) => f.level === "NO_GO") ? "NO_GO" : findings.some((f) => f.level === "HOLD") ? "HOLD" : "GO",
    openDeferrals: deferrals,
    inoperative: [...inopMap.values()].sort((a, b) => a.cause.round - b.cause.round || a.id.localeCompare(b.id)),
    lostCapabilities,
    findings,
    procedures,
  };
}

// ---------- what-if ----------

export interface ProposedDeferral {
  melAta: string;
  /**
   * Local system code, for example "IDG-1". For items that come only from the
   * full MMEL, give the unit number ("1", "#2") or omit it for unit 1.
   */
  unit?: string;
  discoveredOn?: string;
  squawk?: string;
  /** The tech-log write-up this deferral resolves; it stops counting as an open write-up. */
  techLogId?: string;
}

/**
 * Resolve a proposal's unit to a local system code. Accepts every spelling a
 * tool result shows: "IDG-1", "B737NG/IDG-1", "2", "#2", "24-03-02#2" and
 * "B737NG/24-03-02#2". Omitted means unit 1.
 */
export function resolveUnit(p: ProposedDeferral): string {
  let unit = (p.unit ?? "").trim();
  if (unit.includes("/")) unit = unit.slice(unit.lastIndexOf("/") + 1);
  if (unit === "") return `${p.melAta}#1`;
  const n = unit.match(/^#?(\d+)$/);
  return n ? `${p.melAta}#${n[1]}` : unit;
}

/** Write a deferral inside the caller's open transaction. Validates the unit against the MEL item. */
export function stageDeferral(conn: Connection, aircraftId: string, typeId: string, id: string, p: ProposedDeferral) {
  const melId = melItemId(typeId, p.melAta);
  const unit = resolveUnit(p);
  const unitId = systemId(typeId, unit);
  const check = conn.query(
    `MATCH (m:MelItem {id: $mel})-[:GOVERNS]->(s:System {id: $unit})
     RETURN m.intervalDays AS days`,
    { mel: melId, unit: unitId },
  );
  const row = check.rows[0];
  if (!row) throw new DispatchError(`${unit} is not governed by MEL item ${p.melAta} on ${typeId}`);
  const open = conn.query(
    `MATCH (:Aircraft {id: $a})-[:HAS_DEFERRAL]->(d:Deferral {status: 'OPEN'})-[:INOP_UNIT]->(:System {id: $unit})
     RETURN d.id AS id`,
    { a: aircraftId, unit: unitId },
  );
  if (open.rows.length > 0) throw new DispatchError(`${unit} already has open deferral ${str(open.rows[0]?.id)}`);
  const discoveredOn = p.discoveredOn ?? today();
  conn.query(
    `MATCH (a:Aircraft {id: $a}), (m:MelItem {id: $mel}), (s:System {id: $unit})
     CREATE (d:Deferral {id: $id, status: 'OPEN', melAta: $ata, unit: $local,
                         discoveredOn: $on, dueOn: $due, squawk: $squawk})
     CREATE (a)-[:HAS_DEFERRAL]->(d), (d)-[:AGAINST]->(m), (d)-[:INOP_UNIT]->(s)`,
    {
      a: aircraftId,
      mel: melId,
      unit: unitId,
      id,
      ata: p.melAta,
      local: unit,
      on: discoveredOn,
      due: addDays(discoveredOn, Number(row.days ?? 0)),
      squawk: p.squawk ?? "",
    },
  );
  if (p.techLogId) {
    const linked = conn.query(
      `MATCH (t:TechLogEntry {id: $t})-[:WRITTEN_UP_ON]->(:Aircraft {id: $a}), (d:Deferral {id: $id})
       SET t.status = 'DEFERRED'
       CREATE (t)-[:RESULTED_IN]->(d)
       RETURN t.id AS id`,
      { t: p.techLogId, a: aircraftId, id },
    );
    if (linked.rows.length === 0) throw new DispatchError(`Tech-log entry ${p.techLogId} does not belong to ${aircraftId}`);
  }
}

export interface RehearsalResult {
  before: DispatchReport;
  after: DispatchReport;
  newlyInoperative: string[];
  newlyLostCapabilities: string[];
  /** Systems back in service because a rehearsed repair closed their deferral. */
  restored: string[];
  /** Number of deferrals after the rollback; proves the store was not changed. */
  deferralsAfterRollback: number;
}

/** A set of changes to rehearse together: new deferrals, and open deferrals repaired (closed). */
export interface ProposedChanges {
  defer?: ProposedDeferral[];
  /** Ids of open deferrals to treat as repaired, for example DEF-0001 to restore the APU. */
  close?: string[];
  /** Ids of open write-ups to treat as fixed (rectified), for example TL-0003 after the IDG is replaced. */
  rectify?: string[];
}

/** Request fields shared by the web and MCP rehearsal entry points. */
export interface RehearsalRequest {
  defer?: { melItem: string; unit?: string; techLogId?: string; discoveredOn?: string }[];
  repair?: string[];
  rectify?: string[];
}

export function rehearsalChanges(request: RehearsalRequest, asOf: string): ProposedChanges {
  return {
    defer: (request.defer ?? []).map(({ melItem, unit, techLogId, discoveredOn }) => ({
      melAta: melItem,
      ...(unit ? { unit } : {}),
      ...(techLogId ? { techLogId } : {}),
      discoveredOn: discoveredOn ?? asOf,
    })),
    close: request.repair ?? [],
    rectify: request.rectify ?? [],
  };
}

/** Apply repairs inside the caller's open transaction. */
export function stageRepairs(
  conn: Connection, aircraftId: string, changes: Pick<ProposedChanges, "close" | "rectify">, closedOn: string,
): void {
  for (const id of changes.close ?? []) {
    const closed = conn.query(
      `MATCH (:Aircraft {id: $a})-[:HAS_DEFERRAL]->(d:Deferral {id: $id, status: 'OPEN'})
       SET d.status = 'CLOSED', d.closedOn = $on
       RETURN d.id AS id`,
      { a: aircraftId, id, on: closedOn },
    );
    if (closed.rows.length === 0) throw new DispatchError(`${id} is not an open deferral on ${aircraftId}`);
  }
  for (const id of changes.rectify ?? []) {
    const fixed = conn.query(
      `MATCH (t:TechLogEntry {id: $id, status: 'OPEN'})-[:WRITTEN_UP_ON]->(:Aircraft {id: $a})
       SET t.status = 'RECTIFIED', t.rectifiedOn = $on
       RETURN t.id AS id`,
      { a: aircraftId, id, on: closedOn },
    );
    if (fixed.rows.length === 0) throw new DispatchError(`${id} is not an open write-up on ${aircraftId}`);
  }
}

/**
 * Answer "what happens if we do all of this?" without changing anything. Every
 * change is written inside one transaction, the full dispatch check runs
 * against the result, and the transaction is rolled back.
 */
export function rehearseChanges(
  conn: Connection,
  aircraftId: string,
  changes: ProposedChanges,
  options: DispatchOptions = {},
): RehearsalResult {
  const before = evaluateDispatch(conn, aircraftId, options);
  const closedOn = options.asOf ?? today();
  const after = rehearse(conn, () => {
    stageRepairs(conn, aircraftId, changes, closedOn);
    (changes.defer ?? []).forEach((p, i) => stageDeferral(conn, aircraftId, before.typeId, `DEF-REHEARSAL-${i + 1}`, p));
    return evaluateDispatch(conn, aircraftId, options);
  });
  const beforeInop = new Set(before.inoperative.map((s) => s.id));
  const afterInop = new Set(after.inoperative.map((s) => s.id));
  const beforeCaps = new Set(before.lostCapabilities.map((c) => c.id));
  return {
    before,
    after,
    newlyInoperative: [...afterInop].filter((id) => !beforeInop.has(id)),
    newlyLostCapabilities: after.lostCapabilities.map((c) => c.id).filter((id) => !beforeCaps.has(id)),
    restored: [...beforeInop].filter((id) => !afterInop.has(id)),
    deferralsAfterRollback: listOpenDeferrals(conn, aircraftId).length,
  };
}

/** Rehearse a single deferral. See rehearseChanges. */
export function rehearseDeferral(
  conn: Connection,
  aircraftId: string,
  proposal: ProposedDeferral,
  options: DispatchOptions = {},
): RehearsalResult {
  return rehearseChanges(conn, aircraftId, { defer: [proposal] }, options);
}

/** Record a deferral for real. Returns the new deferral id. */
export function commitDeferral(conn: Connection, aircraftId: string, proposal: ProposedDeferral): string {
  const { typeId } = getAircraft(conn, aircraftId);
  const last = conn.query(`MATCH (d:Deferral) WHERE d.id STARTS WITH 'DEF-' AND d.id <> 'DEF-REHEARSAL' RETURN d.id AS id ORDER BY id DESC LIMIT 1`);
  const n = Number(str(last.rows[0]?.id).replace("DEF-", "")) || 0;
  const id = `DEF-${String(n + 1).padStart(4, "0")}`;
  inTransaction(conn, () => stageDeferral(conn, aircraftId, typeId, id, proposal));
  return id;
}

// ---------- route geometry ----------

export interface RouteView {
  flightId: string;
  from: { icao: string; name: string; city: string } | null;
  to: { icao: string; name: string; city: string } | null;
  distanceNm: number;
  oneEngineInopSpeedKt: number;
  farthest: { nm: number; minutes: number; lat: number; lon: number; alongNm: number; nearest: string[] };
  declaredCapabilities: string[];
  routeCapabilities: string[];
  /** Capabilities the route requires that the flight plan did not list. */
  addedByRoute: string[];
  alternates: { icao: string; name: string; city: string; closestNm: number; closestMinutes: number; alongNm: number; critical: boolean }[];
  source: { id: string; title: string; url: string } | null;
  plain: string;
}

/**
 * Why a flight needs (or does not need) ETOPS, read back from the graph:
 * Flight -[:DEPARTS|ARRIVES|ENROUTE_ALTERNATE]-> Airport -[:LISTED_IN]-> Source.
 * Null when the route was not checked (no airport data for it).
 */
export function getRouteView(conn: Connection, flightId: string): RouteView | null {
  const f = conn.query(
    `MATCH (f:Flight {id: $id})
     WHERE f.routeNm IS NOT NULL
     OPTIONAL MATCH (f)-[:DEPARTS]->(o:Airport)
     OPTIONAL MATCH (f)-[:ARRIVES]->(d:Airport)
     OPTIONAL MATCH (o)-[:LISTED_IN]->(s:Source)
     RETURN f.routeNm AS nm, f.oneEngineInopSpeedKt AS kt, f.farthestNm AS fnm, f.farthestMinutes AS fmin,
            f.farthestLat AS lat, f.farthestLon AS lon, f.farthestAlongNm AS along, f.farthestNearest AS nearest,
            f.declaredCapabilities AS declared, f.routeCapabilities AS required,
            o.id AS oId, o.name AS oName, o.city AS oCity, d.id AS dId, d.name AS dName, d.city AS dCity,
            s.id AS sId, s.title AS sTitle, s.url AS sUrl`,
    { id: flightId },
  ).rows[0];
  if (!f) return null;
  const alternates = conn
    .query(
      `MATCH (:Flight {id: $id})-[r:ENROUTE_ALTERNATE]->(a:Airport)
       RETURN a.id AS icao, a.name AS name, a.city AS city, r.closestNm AS nm, r.closestMinutes AS min,
              r.alongNm AS along, r.critical AS critical
       ORDER BY along, icao`,
      { id: flightId },
    )
    .rows.map((r) => ({
      icao: str(r.icao),
      name: str(r.name),
      city: str(r.city),
      closestNm: Number(r.nm),
      closestMinutes: Number(r.min),
      alongNm: Number(r.along),
      critical: r.critical === true,
    }));
  const declared = strs(f.declared);
  const required = strs(f.required);
  const nearest = strs(f.nearest);
  const minutes = Number(f.fmin);
  const near = alternates.find((a) => a.icao === nearest[0]);
  const nearName = near ? `${near.city || near.name} (${near.icao})` : (nearest[0] ?? "");
  const verdict = required.includes("ETOPS_BEYOND_120")
    ? "so it needs ETOPS approval beyond 120 minutes"
    : required.includes("ETOPS")
      ? "so it is an ETOPS flight (more than 60 minutes)"
      : "so it stays within 60 minutes and needs no ETOPS approval";
  return {
    flightId,
    from: f.oId ? { icao: str(f.oId), name: str(f.oName), city: str(f.oCity) } : null,
    to: f.dId ? { icao: str(f.dId), name: str(f.dName), city: str(f.dCity) } : null,
    distanceNm: Number(f.nm),
    oneEngineInopSpeedKt: Number(f.kt),
    farthest: { nm: Number(f.fnm), minutes, lat: Number(f.lat), lon: Number(f.lon), alongNm: Number(f.along), nearest },
    declaredCapabilities: declared,
    routeCapabilities: required,
    addedByRoute: required.filter((c) => !declared.includes(c)),
    alternates,
    source: f.sId ? { id: str(f.sId), title: str(f.sTitle), url: str(f.sUrl) } : null,
    plain: `At its farthest point the route is ${Number(f.fnm).toLocaleString("en-US")} nm from the nearest adequate airport, ${nearName}: about ${minutes} minutes on one engine at ${Number(f.kt)} knots, ${verdict}.`,
  };
}
