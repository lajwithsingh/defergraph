/**
 * The cascade, redrawn for someone who has never seen an aircraft rulebook.
 *
 * Same nodes and edges as cascade.ts (so the picture always matches the
 * engine), but: each broken part is one box (the part, plus its permission or
 * fault report), boxes sit in five lanes that read left to right as a sentence,
 * every label is plain English, and every box carries the evidence files the
 * graph links to it.
 */
import type { EvidenceItem } from "../engine.js";
import type { Cascade, CascadeNode } from "./cascade.js";
import { plainCapability, plainSystem } from "./plain.js";
import type { BrokenItem } from "./story.js";

export type Lane = "broken" | "effect" | "rule" | "need" | "answer";
export type Tone = "bad" | "warn" | "ok" | "fixed";

export interface GraphNode {
  id: string;
  lane: Lane;
  title: string;
  sub: string;
  tone: Tone;
  /** Graph ids folded into this box (used for evidence and for repairs). */
  members: string[];
  /** What-if key for broken parts: "repair:DEF-0001" or "rectify:TL-0003". */
  repair?: string;
  /** A longer plain explanation, shown when the box is selected. */
  explain: string;
  tech: string;
  evidence: { assetId: string; kind: string; title: string }[];
}

export interface GraphEdge {
  from: string;
  to: string;
  label: string;
  tone: "bad" | "warn" | "ok";
}

export interface StoryGraph {
  lanes: { id: Lane; title: string; hint: string }[];
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const LANES: StoryGraph["lanes"] = [
  { id: "broken", title: "What's broken", hint: "on this aircraft today" },
  { id: "effect", title: "Knock-on effect", hint: "what stops working because of it" },
  { id: "rule", title: "The rulebook", hint: "what it allows, and when" },
  { id: "need", title: "This flight needs", hint: "what the trip requires" },
  { id: "answer", title: "Answer", hint: "" },
];

const EDGE_WORDS: Record<string, string> = {
  "covered by": "rule for it",
  "rules out": "forbids",
  "needed for": "needed for",
  "blocks dispatch": "blocks",
};

const bare = (id: string) => id.replace(/^[A-Z0-9]+\//, "");
const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const STATUS_TEXT: Record<BrokenItem["status"], string> = {
  allowed: "Broken, allowed by the rules",
  expiring: "Broken, permission ends on the flight day",
  expired: "Broken, permission has run out",
  open: "New fault, not dealt with yet",
};

export interface StoryGraphInput {
  cascade: Cascade;
  broken: BrokenItem[];
  /** Broken item id -> the system id it is about (deferral unit or write-up system). */
  brokenSystem: Map<string, string>;
  evidence: EvidenceItem[];
  neighbours: Map<string, string[]>;
  verdict: string;
  flightNumber: string;
  /** Broken items switched off in a what-if: shown green, with no edges. */
  repaired?: BrokenItem[];
  /** What the flight needs (capability ids). Ones that are fine still get a green box. */
  needs?: string[];
}

export function buildStoryGraph(input: StoryGraphInput): StoryGraph {
  const { cascade, broken, brokenSystem } = input;
  const byId = new Map(cascade.nodes.map((n) => [n.id, n]));
  const hasEtops = byId.has("ETOPS");
  // One id for each box: deferral and write-up nodes fold into the system they are about.
  const owner = new Map<string, string>();
  for (const b of broken) {
    const sys = brokenSystem.get(b.id);
    const target = sys && byId.has(sys) ? sys : b.id;
    owner.set(b.id, target);
  }
  if (hasEtops) owner.set("ETOPS_BEYOND_120", "ETOPS"); // one box for "long flights far from any airport"
  const boxOf = (id: string) => owner.get(id) ?? id;

  const nodes = new Map<string, GraphNode>();
  const brokenFor = (boxId: string) => broken.filter((b) => boxOf(b.id) === boxId);

  const add = (n: CascadeNode) => {
    const id = boxOf(n.id);
    const existing = nodes.get(id);
    if (existing) {
      if (!existing.members.includes(n.id)) existing.members.push(n.id);
      return;
    }
    const items = brokenFor(id);
    const base = byId.get(id) ?? n;
    nodes.set(id, describe(base, items, input));
    nodes.get(id)!.members.push(...new Set([id, n.id]));
  };
  for (const n of cascade.nodes) add(n);
  // Broken items the cascade never cites (fine on their own) still belong on the picture.
  for (const b of broken) if (!nodes.has(boxOf(b.id))) {
    const sys = brokenSystem.get(b.id) ?? b.id;
    const node = describe({ id: sys, kind: "system", label: b.part, detail: "", state: "down" }, [b], input);
    node.members.push(sys, b.id);
    nodes.set(boxOf(b.id), node);
  }

  const edges = new Map<string, GraphEdge>();
  for (const e of cascade.edges) {
    const from = boxOf(e.from);
    const to = boxOf(e.to);
    if (from === to) continue;
    const key = `${from}|${to}`;
    const target = nodes.get(to);
    const tone = target && target.tone !== "ok" ? "bad" : "ok";
    const fromLane = nodes.get(from)?.lane;
    const toLane = nodes.get(to)?.lane;
    const label =
      to === "VERDICT" && fromLane === "broken"
        ? "not dealt with"
        : EDGE_WORDS[e.label] ?? (toLane === "rule" ? "rule for it" : toLane === "effect" ? "switches off" : e.label);
    if (!edges.has(key)) edges.set(key, { from, to, label, tone });
  }

  // Rule boxes say what they cover and what they forbid, now that edges are known.
  for (const n of nodes.values()) {
    if (n.lane !== "rule") continue;
    const all = [...edges.values()];
    const forbids = all.filter((e) => e.from === n.id && e.label === "forbids").map((e) => nodes.get(e.to)?.title.toLowerCase());
    const covers = all.filter((e) => e.to === n.id).map((e) => nodes.get(e.from)?.title.toLowerCase()).filter(Boolean);
    const timed = broken.filter((b) => all.some((e) => e.to === n.id && e.from === boxOf(b.id)) && (b.status === 'expired' || b.status === 'expiring'));
    const blocksDirectly = all.find((e) => e.from === n.id && e.to === 'VERDICT');
    if (timed.length && timed[0]!.until) {
      const t = timed[0]!;
      n.sub =
        t.status === "expired"
          ? `Let the ${t.part} stay broken only until ${t.until}. That date has passed.`
          : `Lets the ${t.part} stay broken only until ${t.until}, the flight day.`;
      n.tone = t.status === 'expired' ? 'bad' : 'warn';
      if (blocksDirectly) blocksDirectly.label = 'time ran out';
      continue;
    }
    const subject = covers.length ? `the ${covers.join(" and the ")}` : "it";
    n.sub = forbids.length
      ? `Lets ${subject} stay broken, but not on ${forbids.join(" or ")}`
      : `Lets ${subject} stay broken, with conditions`;
    n.tone = forbids.length ? "bad" : "ok";
  }
  // Drop shortcut arrows that repeat a two-step path already drawn (A→B→C makes A→C noise).
  for (const [key, e] of edges) {
    const viaStep = [...edges.values()].some((ab) => ab.from === e.from && ab.to !== e.to && edges.has(`${ab.to}|${e.to}`));
    if (viaStep && e.to !== "VERDICT") edges.delete(key);
  }
  // An arrow is red when it leads into something that is causing trouble.
  for (const e of edges.values()) {
    const t = nodes.get(e.to)?.tone;
    e.tone = t === "bad" ? "bad" : t === "warn" ? "warn" : "ok";
  }

  for (const r of input.repaired ?? []) {
    const sys = brokenSystem.get(r.id) ?? r.id;
    if (nodes.has(sys)) continue;
    nodes.set(sys, {
      id: sys,
      lane: "broken",
      title: capFirst(r.part),
      sub: "Repaired in this what-if",
      tone: "fixed",
      members: [sys, r.id],
      repair: r.kind === "deferral" ? `repair:${r.id}` : `rectify:${r.id}`,
      explain: `In this what-if, the ${r.part} is repaired. Nothing has really changed: the test ran in a database transaction that was rolled back.`,
      tech: `${r.id} · ${bare(sys)}`,
      evidence: evidenceFor([sys, r.id], "broken", input),
    });
  }

  // Answer box always present.
  if (!nodes.has("VERDICT")) nodes.set("VERDICT", describe({ id: "VERDICT", kind: "verdict", label: "", detail: "", state: "ok" }, [], input));
  // Everything the flight needs gets a box; the ones that are fine point at the answer in grey.
  const needs = new Set((input.needs ?? []).map((c) => (c === "ETOPS_BEYOND_120" && (input.needs ?? []).includes("ETOPS") ? "ETOPS" : c)));
  for (const c of needs) {
    if (nodes.has(c)) continue;
    const node = describe({ id: c, kind: "capability", label: c, detail: "", state: "ok" }, [], input);
    node.members.push(c);
    nodes.set(c, node);
    edges.set(`${c}|VERDICT`, { from: c, to: "VERDICT", label: "available", tone: "ok" });
  }
  const order = (n: GraphNode) => (n.tone === "fixed" ? 1 : 0);
  return {
    lanes: LANES,
    nodes: [...nodes.values()].sort((a, b) => order(a) - order(b)),
    edges: [...edges.values()],
  };
}

function describe(n: CascadeNode, items: BrokenItem[], input: StoryGraphInput): GraphNode {
  const go = input.verdict === "GO";
  const hold = input.verdict === "HOLD";
  const common = { id: n.id, members: [] as string[], tech: n.id === "VERDICT" ? "" : `${bare(n.id)}${items.length ? ` · ${items.map((i) => i.id).join(", ")}` : ""}` };
  if (items.length) {
    const worst = items.find((i) => i.status === "open" || i.status === "expired") ?? items.find((i) => i.status === "expiring") ?? items[0]!;
    return {
      ...common,
      lane: "broken",
      title: capFirst(worst.part),
      sub: STATUS_TEXT[worst.status],
      tone: worst.status === "allowed" ? "ok" : worst.status === "expiring" ? "warn" : "bad",
      repair: worst.kind === "deferral" ? `repair:${worst.id}` : `rectify:${worst.id}`,
      explain: items.map((i) => i.detail).join(" "),
      evidence: evidenceFor([n.id, ...items.map((i) => i.id)], "broken", input),
    };
  }
  switch (n.kind) {
    case "verdict":
      return {
        ...common,
        lane: "answer",
        title: go ? `${input.flightNumber} can go` : hold ? `${input.flightNumber}: HOLD, check before release` : `${input.flightNumber} can't go`,
        sub: go ? "Every rule checks out" : hold ? "A person must confirm a condition" : "Blocked by the red chains",
        tone: go ? "ok" : hold ? "warn" : "bad",
        explain: go
          ? "Every rule in the graph checks out for this flight."
          : hold
            ? "A rule may depend on something that is broken. The link is not certain, so a person must confirm the condition before release."
            : "Each red chain leading here is a reason the flight can't go.",
        evidence: [],
      };
    case "melitem": {
      const ata = n.label.replace(/^MEL /, "");
      return {
        ...common,
        lane: "rule",
        title: `Rulebook item ${ata}`,
        sub: "",
        tone: "ok",
        explain: `Rule ${ata} of the official ${n.id.split("/")[0]} rulebook (${n.detail}). The page itself is linked as evidence.`,
        evidence: evidenceFor([n.id], "rule", input),
      };
    }
    case "capability": {
      const plain = plainCapability(n.id).replace(/\s*\([^)]*\)$/, "");
      return {
        ...common,
        lane: "need",
        title: capFirst(plain),
        sub: n.state === "ok" ? "Available" : "Not possible right now",
        tone: n.state === "ok" ? "ok" : "bad",
        explain: `This flight needs ${plainCapability(n.id)}. ${n.state === "ok" ? "The aircraft can provide it." : "With what's broken, the rules say the aircraft can't provide it."}`,
        evidence: [],
      };
    }
    default: {
      const part = plainSystem(n.id, n.label);
      return {
        ...common,
        lane: "effect",
        title: capFirst(part),
        sub: n.state === "ok" ? "Working" : "Stops working as a result",
        tone: n.state === "ok" ? "ok" : "bad",
        explain: `The ${part} depends on something that's broken, so the graph treats it as not working too. ${n.detail}`.trim(),
        evidence: [],
      };
    }
  }
}

function evidenceFor(ids: string[], lane: Lane, input: StoryGraphInput): GraphNode["evidence"] {
  const want = new Set(ids.map(bare));
  const hits = input.evidence.filter((e) => {
    if (lane === "rule") return e.kind === "page" && e.via.some((v) => want.has(bare(v)));
    if (e.kind === "page") return false;
    return (input.neighbours.get(e.assetId) ?? []).some((v) => want.has(bare(v)));
  });
  const rank: Record<string, number> = { image: 0, audio: 1, video: 2, document: 3, page: 0 };
  return hits
    .sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9))
    .slice(0, 4)
    .map((e) => ({ assetId: e.assetId, kind: e.kind, title: e.title }));
}
