/**
 * The agent's tools over the DeferGraph store.
 *
 * Every tool is a plain function of (connection, validated input) returning a
 * JSON-friendly result, so the MCP server, the tests and any other host call
 * exactly the same code. Results are trimmed to what an agent needs to reason
 * and cite: verdicts, findings with their graph paths, ids and file paths.
 */
import { readFileSync, existsSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { z } from "zod";
import { waysToGo } from "../ways.js";
import { forecast } from "../forecast.js";
import { inTransaction, rehearse, type Connection } from "../db.js";
import {
  evaluateDispatch,
  evaluateFlight,
  flightCheckDate,
  getFlight,
  getEvidence,
  findMelItems,
  rehearseChanges,
  searchEvidence,
  type DispatchReport,
} from "../engine.js";

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Evaluation date, YYYY-MM-DD");
const Capability = z.enum(["ETOPS", "ETOPS_BEYOND_120", "RVSM", "CAT_IIIA", "KNOWN_ICING"]);

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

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
      const aircraft = conn.query("MATCH (a:Aircraft) RETURN a.id AS id ORDER BY id").rows.map((r) => str(r.id));
      return aircraft.map((id) => {
        const r = evaluateDispatch(conn, id, { asOf });
        const flights = conn.query(
          `MATCH (f:Flight {status: 'PLANNED'})-[:FLOWN_BY]->(:Aircraft {id: $id})
           RETURN f.id AS id, f.from AS from, f.to AS to, f.date AS date, f.plannedCapabilities AS caps ORDER BY date, id`,
          { id },
        ).rows;
        const writeUps = conn.query(
          `MATCH (t:TechLogEntry {status: 'OPEN'})-[:WRITTEN_UP_ON]->(:Aircraft {id: $id}) RETURN t.id AS id, t.text AS text`,
          { id },
        ).rows;
        return {
          aircraftId: id,
          type: r.typeId,
          verdictForStandardFlight: r.verdict,
          noGoReasons: r.findings.filter((f) => f.level === "NO_GO").map((f) => f.code),
          holdReasons: r.findings.filter((f) => f.level === "HOLD").map((f) => f.code),
          openDeferrals: r.openDeferrals.map((d) => `${d.id} ${d.ata} ${d.title} (cat ${d.category}, due ${d.dueOn})`),
          openWriteUps: writeUps.map((w) => `${str(w.id)}: ${str(w.text)}`),
          lostCapabilities: r.lostCapabilities.map((c) => c.id),
          plannedFlights: flights.map((f) => `${str(f.id)} ${str(f.from)}-${str(f.to)} ${str(f.date)} needs [${(f.caps as string[]).join(", ")}]`),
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
        {
          defer: (input.defer ?? []).map((d) => ({
            melAta: d.melItem,
            ...(d.unit ? { unit: d.unit } : {}),
            ...(d.techLogId ? { techLogId: d.techLogId } : {}),
            discoveredOn: asOf,
          })),
          close: input.repair ?? [],
          rectify: input.rectify ?? [],
        },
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
      "The real MMEL item for an aircraft type: every relief row with its category, installed and required counts, remarks, parsed conditions, altitude limit, prohibited capabilities, the items its conditions point at, and the page snapshot asset for each row.",
    input: {
      aircraftType: z.enum(["B737NG", "A320CEO"]),
      item: z.string().describe("MEL item number, for example 24-01-02"),
    },
    writes: false,
    run(conn, input) {
      const id = `${input.aircraftType}/${input.item}`;
      const item = conn.query(
        `MATCH (m:MelItem {id: $id})
         RETURN m.ata AS ata, m.title AS title, m.category AS category, m.installed AS installed, m.required AS required,
                m.origin AS origin, m.verification AS verification,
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
                          RETURN {kind: type(q), item: t.ata, title: t.title, phrase: q.phrase, confidence: q.confidence} } AS links
         ORDER BY h.order`,
        { id },
      ).rows;
      return { ...item, reliefs };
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
      const row = conn.query(
        `MATCH (a:Asset {id: $id})
         RETURN a.kind AS kind, a.title AS title, a.path AS path, a.mime AS mime, a.text AS text, a.sha256 AS sha256`,
        { id: input.assetId },
      ).rows[0];
      if (!row) throw new Error(`No asset ${input.assetId}`);
      const rel = str(row.path);
      const abs = resolve(ctx.root, rel);
      // The path comes from the graph, but never read outside the project.
      if (!abs.startsWith(resolve(ctx.root) + sep)) throw new Error(`Refusing to open ${rel} outside the project`);
      const meta = { assetId: input.assetId, kind: str(row.kind), title: str(row.title), path: rel, mime: str(row.mime) };
      if (!existsSync(abs)) return { json: { ...meta, error: "file not found on this machine" } };
      const kind = str(row.kind);
      if (kind === "image" || kind === "page") {
        return {
          json: { ...meta, caption: str(row.text) },
          images: [{ kind: "image", mimeType: str(row.mime), base64: readFileSync(abs).toString("base64") }],
        };
      }
      if (kind === "document" && extname(abs) === ".md") return { json: { ...meta, content: readFileSync(abs, "utf8") } };
      return { json: { ...meta, content: str(row.text), note: kind === "audio" ? "transcript of the recording" : undefined } };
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
           CREATE (d:Decision {id: $id, verdict: $verdict, summary: $summary, decidedAt: $at, decidedBy: 'agent'})
           CREATE (d)-[:DECIDES]->(s)`,
          { subject: input.subjectId, id, verdict: input.verdict, summary: input.summary, at: `${ctx.today()}` },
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
      "Run one read-only Cypher 25 query against the graph for questions the other tools do not cover. It runs inside a transaction that is always rolled back, so it cannot change anything; results are capped at 50 rows. Labels: Aircraft, Flight, TechLogEntry, Deferral, MelItem, Relief, System, Capability, Asset, Decision, Source.",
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
