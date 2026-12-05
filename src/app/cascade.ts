/**
 * Turn a dispatch report into a diagram: the nodes and edges of the chains
 * that produced the verdict, with readable names. Every edge comes from a path
 * the engine already cites, so the picture and the reasons always agree.
 */
import type { Connection } from "../db.js";
import type { DispatchReport } from "../engine.js";

export type NodeKind =
  | "deferral"
  | "writeup"
  | "system"
  | "function"
  | "melitem"
  | "capability"
  | "verdict"
  | "other";

export interface CascadeNode {
  id: string;
  kind: NodeKind;
  label: string;
  detail: string;
  /** down: inoperative; lost: capability lost; blocking: drives a NO-GO; ok: fine. */
  state: "down" | "lost" | "blocking" | "hold" | "ok";
}

export interface CascadeEdge {
  from: string;
  to: string;
  label: string;
}

export interface Cascade {
  nodes: CascadeNode[];
  edges: CascadeEdge[];
}

const KEYWORDS = new Set(["REQUIRED_FOR", "GOVERNED_BY", "PROHIBITS", "REQUIRED_BY"]);
const RELATION_LABEL: Record<string, string> = {
  REQUIRED_FOR: "needed for",
  GOVERNED_BY: "covered by",
  PROHIBITS: "rules out",
  REQUIRED_BY: "required by",
};

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** Readable names for graph ids, straight from the graph. */
export function describeIds(conn: Connection, ids: string[]): Map<string, { label: string; detail: string; kind: NodeKind }> {
  const out = new Map<string, { label: string; detail: string; kind: NodeKind }>();
  if (ids.length === 0) return out;
  const rows = conn.query(
    `MATCH (n) WHERE n.id IN $ids
     RETURN n.id AS id, labels(n)[0] AS label, n.kind AS kind, n.name AS name, n.title AS title, n.ata AS ata,
            n.text AS text, n.squawk AS squawk, n.melAta AS melAta, n.unit AS unit`,
    { ids },
  ).rows;
  for (const r of rows) {
    const id = str(r.id);
    switch (str(r.label)) {
      case "Deferral":
        out.set(id, { kind: "deferral", label: `${id}: ${str(r.unit)} deferred`, detail: `MEL ${str(r.melAta)}. ${str(r.squawk)}` });
        break;
      case "TechLogEntry":
        out.set(id, { kind: "writeup", label: `${id}: open write-up`, detail: str(r.text) });
        break;
      case "System":
        out.set(id, {
          kind: str(r.kind) === "function" ? "function" : "system",
          label: str(r.name).replace(/ \(function\)$/, ""),
          detail: id.replace(/^[A-Z0-9]+\//, ""),
        });
        break;
      case "MelItem":
        out.set(id, { kind: "melitem", label: `MEL ${str(r.ata)}`, detail: str(r.title) });
        break;
      case "Capability":
        out.set(id, { kind: "capability", label: capabilityLabel(id), detail: str(r.name) });
        break;
      default:
        out.set(id, { kind: "other", label: id, detail: str(r.title) || str(r.name) });
    }
  }
  return out;
}

export function capabilityLabel(id: string): string {
  return (
    {
      ETOPS: "Long over-water flying (ETOPS)",
      ETOPS_BEYOND_120: "ETOPS beyond 120 minutes",
      RVSM: "Reduced vertical separation (RVSM)",
      CAT_IIIA: "Low-visibility autoland (CAT IIIA)",
      KNOWN_ICING: "Flight into icing",
    } as Record<string, string>
  )[id] ?? id;
}

/** The diagram for one report; the verdict node collects every NO-GO chain. */
export function buildCascade(conn: Connection, report: DispatchReport, verdictLabel: string): Cascade {
  const edges = new Map<string, CascadeEdge>();
  const blocking = new Set<string>();
  const ids = new Set<string>();
  const verdictId = "VERDICT";
  const addEdge = (from: string, to: string, label: string) => {
    const key = `${from}|${to}`;
    if (!edges.has(key)) edges.set(key, { from, to, label });
  };

  // Some findings cite the MEL item first and then the chain that reached it
  // ([24-01-02, DEF-0001, APU, APU-GEN]). Drawn as arrows that runs backwards
  // and can loop, so put the item at the end: cause first, rule last.
  const allIds = new Set<string>();
  for (const f of report.findings) for (const p of f.paths ?? [f.evidence]) for (const t of p) if (!KEYWORDS.has(t)) allIds.add(t);
  const kinds = describeIds(conn, [...allIds]);
  const isItem = (id: string) => kinds.get(id)?.kind === "melitem";
  const ordered = (code: string, path: string[]): string[] => {
    if (path.length > 1 && isItem(path[0]!) && !path.some((t) => KEYWORDS.has(t))) {
      const rel = code === "PREREQUISITE_INOPERATIVE" || code === "CHECK_CONDITION" ? "REQUIRED_BY" : "GOVERNED_BY";
      return [...path.slice(1), rel, path[0]!];
    }
    return path;
  };

  for (const f of report.findings) {
    if (f.level === "INFO") continue;
    const paths = (f.paths ?? [f.evidence]).map((p) => ordered(f.code, p));
    for (const path of paths) {
      let prev: string | null = null;
      let relation = "";
      for (const token of path) {
        if (KEYWORDS.has(token)) {
          relation = RELATION_LABEL[token] ?? token;
          continue;
        }
        ids.add(token);
        if (prev && prev !== token) addEdge(prev, token, relation);
        relation = "";
        prev = token;
      }
      if (prev && (f.level === "NO_GO" || f.level === "HOLD")) {
        addEdge(prev, verdictId, f.level === "HOLD" ? "check before release" : "blocks dispatch");
        for (const t of path) if (!KEYWORDS.has(t)) blocking.add(t);
      }
    }
  }

  const inop = new Set(report.inoperative.map((s) => s.id));
  const lost = new Set(report.lostCapabilities.map((c) => c.id));
  const names = kinds;
  const nodes: CascadeNode[] = [...ids].map((id) => {
    const n = names.get(id) ?? { kind: "other" as NodeKind, label: id, detail: "" };
    const state: CascadeNode["state"] = lost.has(id) ? "lost" : inop.has(id) ? "down" : blocking.has(id) ? "blocking" : "ok";
    return { id, kind: n.kind, label: n.label, detail: n.detail, state };
  });
  nodes.push({
    id: verdictId,
    kind: "verdict",
    label: verdictLabel,
    detail: report.verdict === "GO" ? "Every rule passes" : report.verdict === "HOLD" ? "A condition must be confirmed before release" : "One or more rules fail",
    state: report.verdict === "GO" ? "ok" : report.verdict === "HOLD" ? "hold" : "blocking",
  });
  return { nodes, edges: [...edges.values()] };
}
