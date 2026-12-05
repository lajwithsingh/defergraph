/**
 * The full MMEL layer: every item and relief row extracted from the source
 * documents by `npm run mmel`, turned into graph nodes.
 *
 * The extracted files live in sources/extracted/ and are not committed. When
 * they are missing, the graph is built from the curated layer only.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { GraphEdge, GraphNode, Issue, Label, Props } from "./dataset.js";
import { HARD_CONFIDENCE, type MentionLink } from "./links.js";

const ExtractedRelief = z.object({
  item: z.string(),
  option: z.string().nullable(),
  variant: z.string().nullable(),
  chapter: z.string(),
  chapterTitle: z.string(),
  title: z.string(),
  variantTitle: z.string(),
  category: z.string(),
  installed: z.string(),
  required: z.string(),
  remarks: z.string(),
  page: z.number(),
  pageLabel: z.string(),
});
export type ExtractedRelief = z.infer<typeof ExtractedRelief>;

const ExtractedFile = z.object({
  source: z.string(),
  typeId: z.string(),
  tablePages: z.number(),
  items: z.number(),
  reliefs: z.array(ExtractedRelief),
});

export interface Mmel {
  typeId: string;
  /** Reliefs that apply to the modelled aircraft type, in document order. */
  reliefs: ExtractedRelief[];
  /** Item number -> its applicable reliefs. */
  byItem: Map<string, ExtractedRelief[]>;
  excluded: number;
}

/**
 * Which reliefs apply. The 737 document also covers the 737 Classic
 * (-100 to -500); the A320 document also covers the A320neo.
 */
export function isApplicable(typeId: string, r: ExtractedRelief): boolean {
  const text = `${r.title} ${r.variantTitle}`;
  if (typeId === "B737NG") {
    // An explicit "All Models" wins over any model list picked up from a neighbouring row.
    if (/\bAll Models\b/i.test(text)) return true;
    // Model lists look like "(-100/-200)" but are sometimes cut off by the page layout: "(-100/-200/-300/".
    const models = [...text.matchAll(/\(\s*(-\d00(?:ER)?(?:\s*\/\s*-?\d00(?:ER)?)*)/g)].map((m) => m[1]).join(" ");
    if (!models) return true;
    return /(600|700|800|900)/.test(models);
  }
  if (typeId === "A320CEO") {
    return !/neo/i.test(text) || /ceo/i.test(text);
  }
  return true;
}

export function loadMmel(dir: string, typeId: string): Mmel | null {
  const path = join(dir, `${typeId.toLowerCase()}.json`);
  if (!existsSync(path)) return null;
  const file = ExtractedFile.parse(JSON.parse(readFileSync(path, "utf8")));
  const reliefs = file.reliefs.filter((r) => isApplicable(typeId, r));
  const byItem = new Map<string, ExtractedRelief[]>();
  for (const r of reliefs) {
    const list = byItem.get(r.item);
    if (list) list.push(r);
    else byItem.set(r.item, [r]);
  }
  return { typeId, reliefs, byItem, excluded: file.reliefs.length - reliefs.length };
}

// ---------- reading the remarks ----------

export interface DerivedRelief {
  hasM: boolean;
  hasO: boolean;
  /** Capabilities this relief rules out. */
  prohibits: string[];
  maxFlightLevel: number | null;
  /** Explicit repair limit, for example "4 flights" or "10 flight-days". */
  repairLimit: string | null;
  /** The lettered conditions a), b), c) ... or the single "provided" clause. */
  conditions: string[];
  /** Phrases naming equipment that must be treated as inoperative. */
  consideredInop: string[];
}

export function deriveRelief(remarks: string): DerivedRelief {
  const text = remarks.replace(/\s+/g, " ");
  const prohibits = new Set<string>();
  if (/Except for ETOPS beyond 120 minutes/i.test(text)) prohibits.add("ETOPS_BEYOND_120");
  else if (/Except for ETOPS/i.test(text)) {
    prohibits.add("ETOPS");
    prohibits.add("ETOPS_BEYOND_120");
  }
  if (/not (?:be )?operated in known or forecast icing|not conducted in known or forecast icing/i.test(text)) {
    prohibits.add("KNOWN_ICING");
  }
  if (/(?:Except for|not (?:be )?conducted in|not operated in) RVSM/i.test(text)) prohibits.add("RVSM");
  if (/approach minimums do not require/i.test(text)) prohibits.add("CAT_IIIA");

  const fl = [...text.matchAll(/at or below FL ?(\d{3})/gi)].map((m) => Number(m[1]));
  const repair = text.match(/[Rr]epairs are made within ([^,.;)]+?(?:flights?|flight-days?|flight legs?|flight-legs?|days?|hours?))/);

  const body = text.replace(/^.*?provided:?\s*/i, "");
  const lettered = body.split(/\s(?=[a-h]\)\s)/).map((s) => s.replace(/^[a-h]\)\s*/, "").replace(/,?\s*(and|or)$/i, "").trim());
  const conditions = /provided/i.test(text)
    ? lettered.filter((s) => s.length > 0).map((s) => s.replace(/\s*NOTE.*$/i, "").trim()).filter(Boolean)
    : [];

  const consideredInop = [...text.matchAll(/([A-Z][^.;:]{2,60}?) (?:is|are) considered inoperative/g)].map((m) =>
    m[1]!.replace(/^(?:a|b|c|d|e)\)\s*/, "").trim(),
  );

  return {
    hasM: /\(M\)/.test(text),
    hasO: /\(O\)/.test(text),
    prohibits: [...prohibits].sort(),
    maxFlightLevel: fl.length ? Math.min(...fl) : null,
    repairLimit: repair ? repair[1]!.trim() : null,
    conditions,
    consideredInop,
  };
}

// ---------- verification of the curated layer ----------

export interface CuratedRef {
  typeId: string;
  ata: string;
  category: string;
  installed: number;
  required: number;
}

const countMatches = (extracted: string, curated: number) =>
  extracted === "-" || extracted === "*" || Number(extracted) === curated;

/**
 * A curated item is "verified" when its MMEL item exists and at least one
 * applicable relief row has the same category and compatible counts.
 */
export function verifyCurated(
  mmel: Mmel,
  item: CuratedRef,
): { status: "verified" | "mismatch"; relief?: number; issue?: Issue } {
  const where = `types/${item.typeId}/${item.ata}`;
  const reliefs = mmel.byItem.get(item.ata);
  if (!reliefs) {
    return { status: "mismatch", issue: { severity: "error", where, message: `MMEL has no item ${item.ata}` } };
  }
  const index = reliefs.findIndex(
    (r) => r.category === item.category && countMatches(r.installed, item.installed) && countMatches(r.required, item.required),
  );
  if (index >= 0) return { status: "verified", relief: index + 1 };
  const rows = [...new Set(reliefs.map((r) => `${r.category} ${r.installed}/${r.required}`))].join(", ");
  return {
    status: "mismatch",
    issue: {
      severity: "warning",
      where,
      message: `curated ${item.category} ${item.installed}/${item.required} does not match any MMEL relief (${rows})`,
    },
  };
}

// ---------- graph nodes for the full MMEL ----------

export const MAX_GENERATED_UNITS = 40;

/**
 * The MMEL only flags that a maintenance (M) or operations (O) procedure is
 * required; the procedure itself lives in the operator's manuals. These nodes
 * carry the flag and the relief conditions so the checklist is complete.
 */
export function procedureEdges(nodes: GraphNode[], itemId: string, ata: string, d: DerivedRelief): GraphEdge[] {
  const edges: GraphEdge[] = [];
  const conditions = d.conditions.length ? ` Conditions: ${d.conditions.map((c) => c.replace(/[.;,]+$/, "")).join("; ")}.` : "";
  const steps: ["M" | "O", string][] = [];
  if (d.hasM) steps.push(["M", `Perform the (M) maintenance procedure for MMEL ${ata}.${conditions}`]);
  if (d.hasO) steps.push(["O", `Apply the (O) operations procedure for MMEL ${ata}.${d.hasM ? "" : conditions}`]);
  steps.forEach(([kind, text], i) => {
    const pid = `${itemId}/${kind}${i + 1}`;
    nodes.push({ label: "Procedure", id: pid, props: { kind, text, order: i + 1 } });
    edges.push({
      type: "REQUIRES_PROCEDURE",
      from: { label: "MelItem", id: itemId },
      to: { label: "Procedure", id: pid },
      props: { order: i + 1 },
    });
  });
  return edges;
}

const toInt = (s: string) => (/^\d+$/.test(s) ? Number(s) : null);

export interface MmelGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  generatedItems: number;
}

/**
 * Relief nodes for every item, plus MelItem and unit System nodes for items
 * the curated layer does not model. Curated items keep their own node and
 * units; they only gain Relief children here.
 */
export function buildMmelGraph(
  mmel: Mmel,
  sourceId: string,
  curated: Set<string>,
  links: MentionLink[] = [],
): MmelGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const node = (label: Label, id: string, props: Props) => nodes.push({ label, id, props });
  const edge = (type: string, from: [Label, string], to: [Label, string], props: Props = {}) =>
    edges.push({ type, from: { label: from[0], id: from[1] }, to: { label: to[0], id: to[1] }, props });
  const t = mmel.typeId;
  let generatedItems = 0;

  for (const [ata, reliefs] of mmel.byItem) {
    const itemId = `${t}/${ata}`;
    const first = reliefs[0]!;
    const derived = reliefs.map((r) => deriveRelief(r.remarks));

    if (!curated.has(ata)) {
      generatedItems++;
      // The relief that allows the most to be inoperative is the item's headline.
      const numeric = reliefs
        .map((r, i) => ({ r, i, inst: toInt(r.installed), req: toInt(r.required) }))
        .filter((x) => x.inst !== null);
      const head = numeric.sort((a, b) => (a.req ?? 0) - (b.req ?? 0))[0];
      const installed = Math.min(head?.inst ?? 1, MAX_GENERATED_UNITS) || 1;
      const required = Math.min(head?.req ?? 0, installed);
      const category = (head?.r ?? first).category;
      // An item prohibits a capability only when every one of its reliefs does.
      const prohibits = derived
        .map((d) => new Set(d.prohibits))
        .reduce((acc, s) => new Set([...acc].filter((c) => s.has(c))));
      node("MelItem", itemId, {
        typeId: t,
        ata,
        title: first.title,
        category: /^[A-D]$/.test(category) ? category : "C",
        intervalDays: 0,
        installed,
        required,
        countsKnown: head !== undefined,
        remarks: first.remarks,
        keywords: first.title,
        verification: "extracted",
        sourceLocator: `${first.pageLabel || `page ${first.page}`}`,
        origin: "mmel",
      });
      edge("APPLIES_TO", ["MelItem", itemId], ["AircraftType", t]);
      edge("CITES", ["MelItem", itemId], ["Source", sourceId], { page: first.page });
      if (/^[A-D]$/.test(category)) edge("HAS_CATEGORY", ["MelItem", itemId], ["RepairCategory", category]);
      if (/^\d{2}$/.test(first.chapter)) edge("IN_CHAPTER", ["MelItem", itemId], ["AtaChapter", first.chapter]);
      for (const c of prohibits) edge("PROHIBITS", ["MelItem", itemId], ["Capability", c]);
      // The headline relief is the one the engine applies when this item is deferred.
      edge("SELECTED_RELIEF", ["MelItem", itemId], ["Relief", `${itemId}/R${(head?.i ?? 0) + 1}`]);
      for (let k = 1; k <= installed; k++) {
        const unit = `${t}/${ata}#${k}`;
        node("System", unit, {
          typeId: t,
          code: `${ata}#${k}`,
          name: installed > 1 ? `${first.title} (unit ${k})` : first.title,
          ata: first.chapter,
          kind: "component",
          essential: false,
          keywords: first.title,
          origin: "mmel",
        });
        edge("PART_OF", ["System", unit], ["AircraftType", t]);
        edge("GOVERNS", ["MelItem", itemId], ["System", unit]);
      }
    }

    // Generated items take their (M)/(O) steps from their headline relief row.
    if (!curated.has(ata)) {
      const flags = derived.find((d) => d.hasM || d.hasO);
      if (flags) edges.push(...procedureEdges(nodes, itemId, ata, flags));
    }

    reliefs.forEach((r, i) => {
      const d = derived[i]!;
      const rid = `${itemId}/R${i + 1}`;
      node("Relief", rid, {
        typeId: t,
        ata,
        title: r.title,
        order: i + 1,
        option: r.option,
        variant: r.variant,
        variantTitle: r.variantTitle,
        category: r.category,
        installed: r.installed,
        required: r.required,
        remarks: r.remarks,
        conditions: d.conditions,
        consideredInop: d.consideredInop,
        hasM: d.hasM,
        hasO: d.hasO,
        maxFlightLevel: d.maxFlightLevel,
        repairLimit: d.repairLimit,
        page: r.page,
        pageLabel: r.pageLabel,
      });
      edge("HAS_RELIEF", ["MelItem", itemId], ["Relief", rid], { order: i + 1 });
      for (const c of d.prohibits) edge("PROHIBITS", ["Relief", rid], ["Capability", c]);
    });
  }

  // Cross-item references read from the remarks.
  for (const l of links) {
    const rid = `${t}/${l.fromItem}/R${l.relief}`;
    const props = { phrase: l.phrase, confidence: l.confidence, scope: l.scope, hard: l.confidence >= HARD_CONFIDENCE };
    edge(l.kind === "REQUIRES" ? "REQUIRES_ITEM" : "CONSIDERS_INOP_ITEM", ["Relief", rid], ["MelItem", `${t}/${l.toItem}`], props);
  }
  return { nodes, edges, generatedItems };
}
