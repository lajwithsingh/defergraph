/**
 * The agent's tools over the DeferGraph store.
 *
 * Every tool is a plain function of (connection, validated input) returning a
 * JSON-friendly result, so the MCP server, the tests and any other host call
 * exactly the same code. Results are trimmed to what an agent needs to reason
 * and cite: verdicts, findings with their graph paths, ids and file paths.
 */
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { z } from "zod";
import { findAsset, resolveAssetFile } from "../asset-file.js";
import { filterSchedule, fleetSchedule, swapOptions } from "../schedule.js";
import { waysToGo } from "../ways.js";
import { compareRecovery, traceRecoverySwap } from "../recovery.js";
import { forecast } from "../forecast.js";
import { rowText as str, inTransaction, rehearse, type Connection } from "../db.js";
import {
  evaluateDispatch,
  evaluateFlight,
  flightCheckDate,
  getFlight,
  getEvidence,
  getRouteView,
  findMelItems,
  listAircraft,
  listOpenWriteUps,
  listPlannedFlights,
  rehearseChanges,
  rehearsalChanges,
  searchEvidence,
  type DispatchReport,
} from "../engine.js";

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Evaluation date, YYYY-MM-DD");
const Capability = z.enum(["ETOPS", "ETOPS_BEYOND_120", "RVSM", "CAT_IIIA", "KNOWN_ICING"]);


/** A dispatch report trimmed for an agent: what was decided, and the graph paths that decided it. */
function summarize(r: DispatchReport) {
  return {
    aircraftId: r.aircraftId,
    type: r.typeId,
    asOf: r.asOf,
    plannedCapabilities: r.plannedCapabilities,
    verdict: r.verdict,
    findings: r.findings.map((f) => ({
      level: f.level,
      code: f.code,
      message: f.message,
      paths: f.paths ?? [f.evidence],
    })),
    openDeferrals: r.openDeferrals.map((d) => ({
      id: d.id,
      melItem: d.melItemId,
      title: d.title,
      category: d.category,
      unit: d.unit,
      dueOn: d.dueOn,
    })),
    inoperative: r.inoperative.map((s) => ({ id: s.id, name: s.name, cause: s.cause.kind, round: s.cause.round })),
    lostCapabilities: r.lostCapabilities.map((c) => c.id),
    procedures: r.procedures.map((p) => `(${p.kind}) ${p.ata}: ${p.text}`),
  };
}

// ---------- tool definitions ----------

export interface ToolDef<S extends z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  input: S;
  /** True when the tool commits a change to the store. */
  writes: boolean;
  run: (conn: Connection, input: z.infer<z.ZodObject<S>>, ctx: ToolContext) => unknown;
  /** Text to embed for meaning-based search before run; the vector arrives as ctx.queryVector. */
  embedText?: (conn: Connection, input: z.infer<z.ZodObject<S>>) => string | undefined;
}

export interface ToolContext {
  /** Project root; asset paths in the graph are relative to it. */
  root: string;
  /** Date used when a tool call gives none. */
  today: () => string;
  /** Local embedder for meaning-based search; without it, search uses words only. */
  embed?: (text: string) => Promise<number[]>;
  /** Set by callTool for tools with embedText. */
  queryVector?: number[];
  /** Public demo: tools with writes: true are refused. */
  readOnly?: boolean;
  /** Set by the Dispatch board when a person records a decision in the UI. */
  decisionAuthor?: "dispatch board";
}

export const READ_ONLY_MESSAGE = "Read-only demo. Run it locally to record changes.";

/** Thrown when a write tool is called on a read-only (public) server. */
export class ReadOnlyError extends Error {
  constructor() {
    super(READ_ONLY_MESSAGE);
    this.name = "ReadOnlyError";
  }
}

/** Content a tool can hand back besides JSON: an image the model should look at. */
export interface ImagePart {
  kind: "image";
  mimeType: string;
  base64: string;
}
export interface ToolOutput {
  json: unknown;
  images?: ImagePart[];
}

const def = <S extends z.ZodRawShape>(d: ToolDef<S>) => d;

export const TOOLS = [
  def({
    name: "fleet_overview",
    title: "Fleet overview",
    description:
      "Every aircraft in the fleet with its dispatch verdict, open deferrals, open tech-log write-ups and upcoming flights. Start here when the question is about the fleet or you do not yet know which aircraft or flight is involved.",
    input: { asOf: IsoDate.optional() },
    writes: false,
    run(conn, input, ctx) {
      const asOf = input.asOf ?? ctx.today();
      return listAircraft(conn).map(({ id }) => {
        const r = evaluateDispatch(conn, id, { asOf });
        return {
          aircraftId: id,
          type: r.typeId,
          verdictForStandardFlight: r.verdict,
          noGoReasons: r.findings.filter((f) => f.level === "NO_GO").map((f) => f.code),
          holdReasons: r.findings.filter((f) => f.level === "HOLD").map((f) => f.code),
          openDeferrals: r.openDeferrals.map((d) => `${d.id} ${d.ata} ${d.title} (cat ${d.category}, due ${d.dueOn})`),
          openWriteUps: listOpenWriteUps(conn, id, asOf).map((w) => `${w.id}: ${w.text}`),
          lostCapabilities: r.lostCapabilities.map((c) => c.id),
          plannedFlights: listPlannedFlights(conn, id).map((f) => `${f.id} ${f.from}-${f.to} ${f.date} needs [${f.plannedCapabilities.join(", ")}]`),
        };
      });
    },
  }),

  def({
    name: "check_flight",
    title: "Check a flight",
    description:
      "Run every dispatch rule for one planned flight, using its aircraft, date and required capabilities (ETOPS, RVSM, CAT IIIA, known icing). Returns GO, HOLD or NO_GO with each finding and the graph paths behind it. Give onAircraft to check a tail swap: the same flight flown by another aircraft.",
    input: {
      flightId: z.string().describe("Flight id, for example DG101-20261130"),
      onAircraft: z.string().optional().describe("Check the flight on this aircraft instead of its planned one, for example DG-B738-02"),
      asOf: IsoDate.optional(),
    },
    writes: false,
    run(conn, input) {
      const r = evaluateFlight(conn, input.flightId, {
        ...(input.asOf ? { asOf: input.asOf } : {}),
        ...(input.onAircraft ? { onAircraft: input.onAircraft } : {}),
      });
      return { flight: r.flight, tailSwap: r.tailSwap, ...summarize(r) };
    },
  }),

  def({
    name: "ways_to_go",
    title: "Ways to GO",
    description:
      "For a flight that is NO_GO or HOLD, find the smallest sets of repairs (closing deferrals, fixing write-ups) or a tail swap that would let it go. Each way is proved by a rehearsal in a transaction that is rolled back, so nothing changes. Returns no ways for a flight that can already go.",
    input: {
      flightId: z.string().describe("Flight id, for example DG101-20261130"),
      asOf: IsoDate.optional(),
    },
    writes: false,
    run(conn, input, ctx) {
      return waysToGo(conn, input.flightId, { asOf: input.asOf ?? ctx.today() });
    },
  }),

  def({
    name: "compare_recovery",
    title: "Compare flight recovery plans",
    description:
      "Compare repairs and tail swaps against the same scheduled flights. Returns recommendations, assignments, verdicts and blocker paths. With traceSwap, return the selected swap's connected rotations, inherited write-ups, source files and baseline rule paths. Give a query to see which connected records were also found by search. Every simulation rolls back.",
    input: {
      flightId: z.string().describe("Scheduled flight id, for example DG101-20261130"),
      asOf: IsoDate.optional(),
      traceSwap: z.string().max(128).optional().describe("Selected swap plan id from a comparison, for example swap:DG-B738-03"),
      query: z.string().trim().max(120).optional().describe("Optional evidence search phrase for the selected swap"),
    },
    writes: false,
    embedText(_conn, input) {
      return input.traceSwap ? input.query : undefined;
    },
    run(conn, input, ctx) {
      const asOf = input.asOf ?? ctx.today();
      return input.traceSwap === undefined
        ? compareRecovery(conn, input.flightId, asOf)
        : traceRecoverySwap(conn, input.flightId, input.traceSwap, asOf, input.query, ctx.queryVector);
    },
  }),

  def({
    name: "fleet_forecast",
    title: "Fleet forecast",
    description:
      "The dispatch verdict (GO, HOLD or NO_GO) for every aircraft on each of the next days: flights that day are judged on their own needs, other days as a standard flight. Each day lists its reasons and the deferrals that fall due that day.",
    input: {
      from: IsoDate.optional().describe("First day, YYYY-MM-DD; defaults to today"),
      days: z.number().int().min(1).max(14).optional().describe("Number of days, 1-14; default 7"),
    },
    writes: false,
    run(conn, input, ctx) {
      return forecast(conn, input.from ?? ctx.today(), input.days ?? 7);
    },
  }),

  def({
    name: "fleet_schedule",
    title: "Fleet schedule",
    description:
      "The fleet's flights with times (UTC) for the next days, one row per aircraft, each flight checked GO, HOLD or NO_GO. Use it to see which aircraft are busy, which are free, and which flights cannot go.",
    input: {
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("First day, YYYY-MM-DD (default: today)"),
      days: z.number().int().min(1).max(7).optional().describe("Number of days (default 3)"),
      flightIds: z.array(z.string()).max(1000).optional().describe("Only return these flights from the window"),
      aircraftId: z.string().optional().describe("Only return this aircraft"),
    },
    writes: false,
    run(conn, input, ctx) {
      const from = input.from ?? ctx.today();
      const rows = fleetSchedule(conn, from, input.days ?? 3, ctx.today());
      return filterSchedule(rows, input);
    },
  }),

  def({
    name: "swap_options",
    title: "Swap aircraft to save a flight",
    description:
      "For a flight that cannot go, list same-type aircraft that are on the ground at its airport in time, and what happens if the two aircraft swap the rest of their lines. Every moved flight is checked in a rolled-back Relate transaction. Full means every moved flight is GO. Partial means the target is GO or HOLD and at least one moved flight still needs attention. None means the target remains NO_GO.",
    input: { flightId: z.string().describe("Flight id, for example DG121-20261130") },
    writes: false,
    run(conn, input, ctx) {
      return swapOptions(conn, input.flightId, { asOf: ctx.today() });
    },
  }),

  def({
    name: "route_check",
    title: "Why a route needs ETOPS",
    description:
      "Explain a flight's ETOPS requirement from real airport data (OurAirports, public domain): the great-circle distance, the point farthest from any adequate airport, the minutes on one engine to get there, and the en-route alternates. Shows which capabilities the route itself requires and any the flight plan left out.",
    input: { flightId: z.string().describe("Flight id, for example DG101-20261130") },
    writes: false,
    run(conn, input) {
      const view = getRouteView(conn, input.flightId);
      if (!view) throw new Error(`No route check for ${input.flightId}: unknown flight, or an airport missing from data/airports.json`);
      return view;
    },
  }),

  def({
    name: "check_aircraft",
    title: "Check an aircraft",
    description:
      "Run every dispatch rule for one aircraft and a set of capabilities the flight needs. Use check_flight instead when there is a flight id.",
    input: {
      aircraftId: z.string(),
      capabilities: z.array(Capability).optional().describe("Capabilities the flight needs; empty for a standard flight"),
      asOf: IsoDate.optional(),
    },
    writes: false,
    run(conn, input, ctx) {
      return summarize(
        evaluateDispatch(conn, input.aircraftId, {
          asOf: input.asOf ?? ctx.today(),
          plannedCapabilities: input.capabilities ?? [],
        }),
      );
    },
  }),

  def({
    name: "find_mel_items",
    title: "Find the MEL items for a write-up",
    description:
      "Which MEL items could cover a tech-log write-up or a system? Items that govern the systems the write-up is about come first (exact, from the graph), then items whose relief text matches the write-up's words, for the aircraft's own type. Each candidate lists the unit codes to pass to rehearse_changes.",
    input: {
      aircraftId: z.string(),
      techLogId: z.string().optional().describe("Write-up to cover, for example TL-0003"),
      system: z.string().optional().describe("System code such as IDG-1, when there is no write-up"),
      text: z.string().optional().describe("Free-text defect description, when there is no write-up"),
    },
    writes: false,
    run(conn, input, ctx) {
      if (!input.techLogId && !input.system && !input.text) throw new Error("Give techLogId, system or text");
      return findMelItems(
        conn,
        {
          aircraftId: input.aircraftId,
          ...(input.techLogId ? { techLogId: input.techLogId } : {}),
          ...(input.system ? { system: input.system } : {}),
          ...(input.text ? { text: input.text } : {}),
        },
        6,
        ctx.queryVector,
      );
    },
    embedText(conn, input) {
      if (input.text) return input.text;
      if (!input.techLogId) return undefined;
      const row = conn.query("MATCH (t:TechLogEntry {id: $id}) RETURN t.text AS text", { id: input.techLogId }).rows[0];
      return row ? str(row.text) : undefined;
    },
  }),

  def({
    name: "rehearse_changes",
    title: "Rehearse changes (what-if)",
    description:
      "Answer 'what happens if we do this?' without changing anything. Rehearse any mix of new deferrals, repairs of open deferrals, and write-ups fixed outright (for example: repair DEF-0001 to restore the APU and rectify TL-0003 after replacing the IDG). Everything is written inside one transaction, every dispatch rule runs, and the transaction is rolled back. Give techLogId on a deferral to rehearse resolving that write-up with it. Use find_mel_items or mel_item first to pick the item and unit.",
    input: {
      flightId: z
        .string()
        .optional()
        .describe("Rehearse for this flight: its aircraft, capabilities and departure date are used. Give this or aircraftId."),
      aircraftId: z.string().optional().describe("The aircraft, when there is no flight"),
      defer: z
        .array(
          z.object({
            melItem: z.string().describe("MEL item number, for example 24-01-02"),
            unit: z
              .string()
              .optional()
              .describe("Any unit code mel_item or find_mel_items listed (IDG-1, 24-03-02#1) or just a unit number; omit for unit 1"),
            techLogId: z.string().optional().describe("Write-up this deferral would resolve, for example TL-0003"),
            discoveredOn: IsoDate.optional().describe("Date the defect was deferred, when it was before the check date. The repair interval runs from this date. Omit for a deferral made on the check date."),
          }),
        )
        .max(6)
        .optional(),
      repair: z.array(z.string()).max(6).optional().describe("Open deferral ids to treat as repaired, for example DEF-0001"),
      rectify: z
        .array(z.string())
        .max(6)
        .optional()
        .describe("Open write-up ids to treat as fixed rather than deferred, for example TL-0003 after the IDG is replaced"),
      capabilities: z.array(Capability).optional().describe("Capabilities needed, when there is no flight"),
      asOf: IsoDate.optional(),
    },
    writes: false,
    run(conn, input, ctx) {
      if (!input.defer?.length && !input.repair?.length && !input.rectify?.length) throw new Error("Give at least one deferral, repair or rectification to rehearse");
      const flight = input.flightId ? getFlight(conn, input.flightId) : null;
      const aircraftId = input.aircraftId ?? flight?.aircraftId;
      if (!aircraftId) throw new Error("Give flightId or aircraftId");
      const asOf = flight ? flightCheckDate(flight, input.asOf) : (input.asOf ?? ctx.today());
      const capabilities = input.capabilities ?? flight?.plannedCapabilities ?? [];
      const res = rehearseChanges(
        conn,
        aircraftId,
        rehearsalChanges(input, asOf),
        { asOf, plannedCapabilities: capabilities },
      );
      return {
        ...(flight ? { flight: flight.id, judgedOn: asOf } : {}),
        rolledBack: res.deferralsAfterRollback === res.before.openDeferrals.length,
        verdictBefore: res.before.verdict,
        verdictAfter: res.after.verdict,
        newlyInoperative: res.newlyInoperative,
        restored: res.restored,
        newlyLostCapabilities: res.newlyLostCapabilities,
        after: summarize(res.after),
      };
    },
  }),

  def({
    name: "mel_item",
    title: "Read an MEL item",
    description:
      "The MMEL item for an aircraft type: its relief rows, quantities, remarks, conditions, linked items, page snapshots and modeled maintenance and operations procedures.",
    input: {
      aircraftType: z.enum(["B737NG", "A320CEO"]),
      item: z.string().trim().min(1).max(80).describe("MEL item number, for example 24-01-02"),
    },
    writes: false,
    run(conn, input) {
      const id = `${input.aircraftType}/${input.item}`;
      const item = conn.query(
        `MATCH (m:MelItem {id: $id})
         RETURN m.ata AS ata, m.title AS title, m.category AS category, m.installed AS installed, m.required AS required,
                m.origin AS origin, m.verification AS verification,
                COLLECT { MATCH (m)-[c:CITES]->(s:Source) RETURN { title: s.title, url: s.url, page: c.page } } AS sources,
                COLLECT { MATCH (m)-[:GOVERNS]->(s:System) RETURN s.code ORDER BY s.code } AS unitsForWhatIf,
                COLLECT { MATCH (m)-[:PROHIBITS]->(c:Capability) RETURN c.id } AS prohibits,
                COLLECT { MATCH (m)-[:SELECTED_RELIEF]->(r:Relief) RETURN r.id } AS selected`,
        { id },
      ).rows[0];
      if (!item) {
        // Suggest what the caller probably meant: sub-items of a parent number, or the nearest numbers.
        const near = conn.query(
          `MATCH (m:MelItem {typeId: $type})
           WHERE m.ata STARTS WITH $item OR m.ata STARTS WITH $chapter
           RETURN m.ata AS ata, m.title AS title
           ORDER BY CASE WHEN m.ata STARTS WITH $item THEN 0 ELSE 1 END, ata
           LIMIT 8`,
          { type: input.aircraftType, item: input.item, chapter: input.item.slice(0, 5) },
        ).rows;
        const hint = near.length ? ` Did you mean: ${near.map((n) => `${str(n.ata)} (${str(n.title)})`).join("; ")}?` : "";
        throw new Error(`No MEL item ${input.item} for ${input.aircraftType}.${hint} find_mel_items can also locate the item for a write-up.`);
      }
      const reliefs = conn.query(
        `MATCH (:MelItem {id: $id})-[h:HAS_RELIEF]->(r:Relief)
         OPTIONAL MATCH (r)-[:ON_PAGE]->(p:Asset)
         RETURN r.id AS id, r.option AS option, r.variant AS variant, r.variantTitle AS variantTitle, r.category AS category,
                r.installed AS installed, r.required AS required, r.remarks AS remarks, r.conditions AS conditions,
                r.maxFlightLevel AS maxFlightLevel, r.repairLimit AS repairLimit, r.pageLabel AS pageLabel, p.id AS pageAsset,
                COLLECT { MATCH (r)-[:PROHIBITS]->(c:Capability) RETURN c.id } AS prohibits,
                COLLECT { MATCH (r)-[q:REQUIRES_ITEM|CONSIDERS_INOP_ITEM]->(t:MelItem)
                          RETURN {kind: type(q), item: t.ata, title: t.title, phrase: q.phrase, hard: q.hard, confidence: q.confidence} } AS links
         ORDER BY h.order`,
        { id },
      ).rows;
      const procedures = conn.query(
        `MATCH (:MelItem {id: $id})-[r:REQUIRES_PROCEDURE]->(p:Procedure)
         RETURN p.kind AS kind, p.text AS text ORDER BY kind, r.order`,
        { id },
      ).rows;
      return { ...item, aircraftType: input.aircraftType, reliefs, procedures };
    },
  }),

  def({
    name: "get_evidence",
    title: "Get connected evidence",
    description:
      "Every file connected to a deferral, tech-log entry, flight or aircraft: voice notes, flight-deck photos, video, work orders, maintenance notes and the MMEL page behind the relief, each with the graph path that connects it. Open one with open_asset.",
    input: { subjectId: z.string().describe("DEF-0001, TL-0003, DG101-20261130 or DG-B738-01") },
    writes: false,
    run(conn, input) {
      return getEvidence(conn, input.subjectId);
    },
  }),

  def({
    name: "search",
    title: "Search everything said or written",
    description:
      "Hybrid search (words plus meaning, run locally) over voice-note transcripts, photo captions, documents, tech-log write-ups and MMEL relief remarks, grouped by kind. Results are grouped into write-ups, evidence files, MMEL relief rows and MMEL page snapshots; each hit says whether it matched by words, meaning or both. Give aircraftType to keep only that type's MMEL rows. To find the MEL item for a write-up, find_mel_items is more direct.",
    input: {
      query: z.string().min(2),
      aircraftType: z.enum(["B737NG", "A320CEO"]).optional(),
      limit: z.number().int().min(1).max(20).optional().describe("Hits per group (write-ups, files, MMEL reliefs)"),
    },
    writes: false,
    run(conn, input, ctx) {
      return searchEvidence(conn, input.query, input.limit ?? 5, input.aircraftType, ctx.queryVector);
    },
    embedText: (_conn, input) => input.query,
  }),

  def({
    name: "open_asset",
    title: "Open an evidence file",
    description:
      "Open one asset by id. Images and MMEL page snapshots come back as images you can look at; documents and voice notes come back as their text (transcript for audio, body for documents). Video comes back as its description.",
    input: { assetId: z.string().describe("AST-0003 or PAGE/B737NG/300") },
    writes: false,
    run(conn, input, ctx): ToolOutput {
      const asset = findAsset(conn, input.assetId);
      if (!asset) throw new Error(`No asset ${input.assetId}`);
      const { text, ...meta } = asset;
      const { kind, path, mime } = meta;
      const entry = resolveAssetFile(ctx.root, path);
      if (entry.status === "outside") throw new Error(`Refusing to open ${path} outside the project`);
      if (entry.status === "missing") return { json: { ...meta, error: "file not found on this machine" } };
      if (kind === "image" || kind === "page") {
        return {
          json: { ...meta, caption: text },
          images: [{ kind: "image", mimeType: mime, base64: readFileSync(entry.file).toString("base64") }],
        };
      }
      if (kind === "document" && extname(path) === ".md") return { json: { ...meta, content: readFileSync(entry.file, "utf8") } };
      return { json: { ...meta, content: text, note: kind === "audio" ? "transcript of the recording" : undefined } };
    },
  }),

  def({
    name: "record_decision",
    title: "Record a decision",
    description:
      "Write the agent's dispatch decision into the graph as a Decision node linked to its subject and to every node it cites (findings' ids, deferrals, MEL items, relief rows, assets). Call it once, at the end, when you were asked to decide. This is the only tool that changes the store.",
    input: {
      subjectId: z.string().describe("The flight, aircraft, write-up or deferral decided on"),
      verdict: z.enum(["GO", "NO_GO", "DEFER_AND_GO", "HOLD_FOR_ENGINEERING"]),
      summary: z.string().min(10).max(2000),
      citedIds: z.array(z.string()).min(1).describe("Graph ids the decision relies on"),
    },
    writes: true,
    run(conn, input, ctx) {
      return inTransaction(conn, () => {
        const subject = conn.query("MATCH (n {id: $id}) RETURN labels(n)[0] AS label", { id: input.subjectId }).rows[0];
        if (!subject) throw new Error(`Unknown subject ${input.subjectId}`);
        const n = Number(conn.query("MATCH (d:Decision) RETURN count(d) AS n").rows[0]?.n ?? 0) + 1;
        const id = `DEC-${String(n).padStart(4, "0")}`;
        conn.query(
          `MATCH (s {id: $subject})
           CREATE (d:Decision {id: $id, verdict: $verdict, summary: $summary, decidedAt: $at, decidedBy: $author})
           CREATE (d)-[:DECIDES]->(s)`,
          { subject: input.subjectId, id, verdict: input.verdict, summary: input.summary, at: ctx.today(), author: ctx.decisionAuthor ?? "agent" },
        );
        const cited = conn.query(
          `MATCH (d:Decision {id: $id})
           UNWIND $ids AS cid
           MATCH (n {id: cid})
           MERGE (d)-[:CITES]->(n)
           RETURN collect(DISTINCT n.id) AS found`,
          { id, ids: [...new Set(input.citedIds)] },
        ).rows[0];
        const found = new Set((cited?.found as string[]) ?? []);
        return { decisionId: id, cited: [...found], notFound: input.citedIds.filter((c) => !found.has(c)) };
      });
    },
  }),

  def({
    name: "run_cypher",
    title: "Read-only Cypher",
    description:
      "Run one read-only Cypher 25 query against the graph for questions the other tools do not cover. It runs inside a transaction that is always rolled back, so it cannot change anything; results are capped at 50 rows. Labels: Aircraft, Flight, Airport, TechLogEntry, Deferral, MelItem, Relief, System, Capability, Asset, Decision, Source.",
    input: {
      query: z.string().min(6),
      params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    },
    writes: false,
    run(conn, input) {
      return rehearse(conn, () => {
        const r = conn.query(input.query, input.params ?? {});
        if (r.queryType !== "r") throw new Error("run_cypher accepts read-only queries only (it was rolled back)");
        return { columns: r.columns, rows: r.rows.slice(0, 50), truncated: r.rows.length > 50 };
      });
    },
  }),
] as const;

export type AnyTool = (typeof TOOLS)[number];

/** Run a tool by name with untrusted input: validate, execute, and shape the output. */
export async function callTool(conn: Connection, name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolOutput> {
  const tool = TOOLS.find((t) => t.name === name) as ToolDef<z.ZodRawShape> | undefined;
  if (!tool) throw new Error(`Unknown tool ${name}`);
  if (tool.writes && ctx.readOnly) throw new ReadOnlyError();
  const input = z.object(tool.input).strict().parse(rawInput ?? {});
  let callCtx = ctx;
  const text = tool.embedText?.(conn, input);
  if (text && ctx.embed) {
    try {
      callCtx = { ...ctx, queryVector: await ctx.embed(text) };
    } catch {
      // Meaning search is an enhancement: fall back to words only.
    }
  }
  const out = (tool.run as (c: Connection, i: unknown, x: ToolContext) => unknown)(conn, input, callCtx);
  if (out && typeof out === "object" && "json" in out) return out as ToolOutput;
  return { json: out };
}

export const defaultContext = (root: string): ToolContext => ({
  root,
  today: () => process.env.DEFERGRAPH_TODAY ?? new Date().toISOString().slice(0, 10),
});
