/**
 * The story view: a dispatch verdict told in plain English, for people who
 * have never seen a rulebook. Every sentence is built from the same findings
 * and graph paths as the engineer view, so the two never disagree.
 */
import type { Connection } from "../db.js";
import type { DispatchReport, EvidenceItem, FlightInfo } from "../engine.js";
import { AIRPORTS, plainCapability, plainSystem } from "./plain.js";

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const KEYWORDS = new Set(["REQUIRED_FOR", "GOVERNED_BY", "PROHIBITS", "REQUIRED_BY"]);

export interface StoryStep {
  text: string;
  /** broken: something not working; rule: what the rulebook says; result: the consequence. */
  tone: "broken" | "rule" | "result" | "fact";
}

export interface StoryReason {
  headline: string;
  steps: StoryStep[];
  /** Engine finding codes behind this reason, for the engineer view. */
  codes: string[];
}

export interface BrokenItem {
  id: string;
  kind: "deferral" | "writeup";
  /** Graph id of the system it is about. */
  system: string;
  /** Last day the permission covers (deferrals only). */
  until?: string;
  part: string;
  detail: string;
  since: string;
  /** allowed: deferred under the rules; expiring: permission ends on the flight day; expired; open: not dealt with. */
  status: "allowed" | "expiring" | "expired" | "open";
}

export interface Switch {
  key: string;
  label: string;
  hint: string;
}

export interface ProofItem {
  assetId: string;
  kind: string;
  caption: string;
  title: string;
}

/** Plain names for every graph id a report mentions. */
function plainNames(conn: Connection, ids: string[]): Map<string, { plain: string; kind: string }> {
  const out = new Map<string, { plain: string; kind: string }>();
  if (!ids.length) return out;
  const rows = conn.query(
    `MATCH (n) WHERE n.id IN $ids
     OPTIONAL MATCH (n)-[:INOP_UNIT]->(u:System)
     RETURN n.id AS id, labels(n)[0] AS label, n.name AS name, n.title AS title, n.ata AS ata, u.id AS unit, u.name AS unitName`,
    { ids },
  ).rows;
  for (const r of rows) {
    const id = str(r.id);
    const label = str(r.label);
    if (label === "System") out.set(id, { plain: plainSystem(id, str(r.name)), kind: "system" });
    else if (label === "Deferral") out.set(id, { plain: plainSystem(str(r.unit), str(r.unitName)), kind: "deferral" });
    else if (label === "MelItem") out.set(id, { plain: `the rule for the ${str(r.title).replace(/\s*\(.*$/, "").toLowerCase()}`, kind: "melitem" });
    else if (label === "Capability") out.set(id, { plain: plainCapability(id), kind: "capability" });
    else if (label === "TechLogEntry") out.set(id, { plain: "the new fault report", kind: "writeup" });
    else out.set(id, { plain: id, kind: label.toLowerCase() });
  }
  return out;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One readable chain: "X is broken" -> "so Y is off too" -> "the rules need Y for Z". */
function chainSteps(path: string[], names: Map<string, { plain: string; kind: string }>, capability: string): StoryStep[] {
  const steps: StoryStep[] = [];
  let relation = "";
  let lastPart = "";
  for (const token of path) {
    if (KEYWORDS.has(token)) {
      relation = token;
      continue;
    }
    const n = names.get(token);
    if (!n) continue;
    if (n.kind === "deferral") {
      lastPart = n.plain;
      steps.push({ text: `The ${n.plain} is broken. The rules allow that, with conditions.`, tone: "broken" });
    } else if (n.kind === "system") {
      if (n.plain === lastPart) continue;
      steps.push({ text: `So the ${n.plain} doesn't work either.`, tone: "broken" });
      lastPart = n.plain;
    } else if (n.kind === "melitem") {
      // Shown through the relation that follows.
      continue;
    } else if (n.kind === "capability") {
      steps.push({
        text:
          relation === "REQUIRED_FOR"
            ? `The rules need the ${lastPart} for ${capability}.`
            : `The rulebook says: with the ${lastPart} broken, no ${capability}.`,
        tone: "rule",
      });
    }
    relation = "";
  }
  return steps;
}

/** Ids behind the NO-GO reasons, most important first: open write-ups, then the chains. */
export function focusIds(report: DispatchReport): string[] {
  const ids: string[] = [];
  const order = ["OPEN_WRITE_UP", "CAPABILITY_LOST", "PREREQUISITE_INOPERATIVE", "WRITE_UP_NOT_ADDRESSED"];
  for (const code of order) {
    for (const f of report.findings.filter((x) => x.code === code && x.level === "NO_GO")) {
      for (const p of f.paths ?? [f.evidence]) for (const t of p) if (!KEYWORDS.has(t) && !ids.includes(t)) ids.push(t);
    }
  }
  return ids;
}

export function buildReasons(conn: Connection, report: DispatchReport, flightNeedsWord: string): { reasons: StoryReason[]; watch: string[] } {
  const ids = new Set<string>();
  for (const f of report.findings) for (const p of f.paths ?? [f.evidence]) for (const t of p) if (!KEYWORDS.has(t)) ids.add(t);
  const names = plainNames(conn, [...ids]);
  const reasons: StoryReason[] = [];
  const watch: string[] = [];

  // All lost capabilities this flight needs become one reason, told through the clearest chain.
  const lost = report.findings.filter((f) => f.code === "CAPABILITY_LOST" && f.level === "NO_GO");
  if (lost.length) {
    const caps = [...new Set(lost.map((f) => (f.paths ?? [f.evidence])[0]?.at(-1) ?? ""))].filter(Boolean);
    const main = caps.includes("ETOPS") ? "ETOPS" : caps[0]!;
    const finding = lost.find((f) => (f.paths ?? [f.evidence])[0]?.at(-1) === main) ?? lost[0]!;
    const paths = finding.paths ?? [finding.evidence];
    const best = paths.find((p) => p.includes("REQUIRED_FOR")) ?? paths[0] ?? [];
    reasons.push({
      headline: `This aircraft can't do ${plainCapability(main)} right now`,
      steps: [
        ...chainSteps(best, names, plainCapability(main)),
        { text: `${flightNeedsWord}, so it can't fly this one.`, tone: "result" },
      ],
      codes: lost.map((f) => f.code),
    });
  }

  for (const f of report.findings) {
    if (f.code === "CAPABILITY_LOST") continue;
    const path = (f.paths ?? [f.evidence])[0] ?? [];
    if (f.code === "OPEN_WRITE_UP") {
      const said = /: "(.*)"$/.exec(f.message)?.[1] ?? "";
      const firstSentence = said.split(/(?<=\.)\s/)[0] ?? said;
      reasons.push({
        headline: "A new fault hasn't been dealt with",
        steps: [
          { text: `The crew reported: "${firstSentence}"`, tone: "fact" },
          { text: "Nobody has fixed it or signed off that it's safe to fly with.", tone: "broken" },
          { text: "Until someone does, the aircraft can't fly at all.", tone: "result" },
        ],
        codes: [f.code],
      });
    } else if (f.code === "PREREQUISITE_INOPERATIVE") {
      const item = names.get(path[0] ?? "")?.plain ?? "a rule";
      const need = names.get(path.at(-1) ?? "")?.plain ?? "another part";
      reasons.push({
        headline: "A permission depends on something that's broken",
        steps: [
          { text: `${cap(item)} only allows it if the ${need} works.`, tone: "rule" },
          { text: `But the ${need} is broken too.`, tone: "broken" },
          { text: "So that permission doesn't hold.", tone: "result" },
        ],
        codes: [f.code],
      });
    } else if (f.code === "WRITE_UP_NOT_ADDRESSED") {
      reasons.push({
        headline: "The fault was deferred under the wrong rule",
        steps: [
          { text: "The fault report names a part that rule doesn't cover.", tone: "rule" },
          { text: "So the real fault is still untreated.", tone: "result" },
        ],
        codes: [f.code],
      });
    } else if (f.code === "DEFERRAL_EXPIRED") {
      reasons.push({
        headline: "A permission to fly with something broken has run out",
        steps: (() => {
          const defId = f.message.match(/DEF-\d+/)?.[0];
          const d = report.openDeferrals.find((x) => x.id === defId);
          if (!d) return [{ text: f.message, tone: "result" as const }];
          return [
            { text: `The ${plainSystem(d.unit, d.title)} is broken. The rules allowed that until ${d.dueOn}.`, tone: "broken" as const },
            { text: "That date has passed and nobody repaired it.", tone: "rule" as const },
            { text: "Until it is repaired, the aircraft can't fly at all.", tone: "result" as const },
          ];
        })(),
        codes: [f.code],
      });
    } else if (f.code === "CAPABILITY_NOT_CERTIFIED") {
      reasons.push({
        headline: "This aircraft isn't approved for this kind of flight",
        steps: [{ text: `${flightNeedsWord}, and this aircraft was never certified for it.`, tone: "result" }],
        codes: [f.code],
      });
    } else if (f.code === "BELOW_MINIMUM_EQUIPMENT") {
      reasons.push({ headline: "Too many of the same part are broken", steps: [{ text: f.message, tone: "result" }], codes: [f.code] });
    } else if (f.code === "NO_MEL_RELIEF") {
      reasons.push({ headline: "Something essential is broken", steps: [{ text: f.message, tone: "result" }], codes: [f.code] });
    } else if (f.code === "CHECK_CONDITION" && f.level === "HOLD") {
      const item = names.get(path[0] ?? "")?.plain ?? "a rule";
      const maybe = names.get(path[1] ?? "")?.plain ?? "another part";
      reasons.push({
        headline: "A condition must be checked before release",
        steps: [
          { text: `${cap(item)} has a condition that may refer to the ${maybe}.`, tone: "rule" },
          { text: `The ${maybe} is broken, but the link is not certain.`, tone: "broken" },
          { text: "A person must confirm the condition before the flight is released.", tone: "result" },
        ],
        codes: [f.code],
      });
    } else if (f.code === "DEFERRAL_DUE_TODAY") {
      const part = names.get(path[0] ?? "")?.plain ?? "one part";
      watch.push(`The permission to fly with the broken ${part} runs out at the end of the flight day.`);
    }
  }
  return { reasons, watch };
}

export function brokenList(conn: Connection, report: DispatchReport, asOf: string): BrokenItem[] {
  const items: BrokenItem[] = report.openDeferrals.map((d) => ({
    id: d.id,
    kind: "deferral",
    system: d.unit,
    until: d.dueOn,
    part: plainSystem(d.unit, d.title),
    detail: `Allowed under rule ${d.ata} (${d.title}) until ${d.dueOn}.`,
    since: d.discoveredOn,
    status: d.dueOn < asOf ? "expired" : d.dueOn === asOf ? "expiring" : "allowed",
  }));
  const writeUps = conn.query(
    `MATCH (t:TechLogEntry {status: 'OPEN'})-[:WRITTEN_UP_ON]->(:Aircraft {id: $a})
     WHERE t.reportedOn <= $asOf
     RETURN t.id AS id, t.text AS text, t.reportedOn AS on, t.reportedBy AS by,
            COLLECT { MATCH (t)-[:ABOUT]->(s:System) RETURN s.id + '|' + s.name } AS systems`,
    { a: report.aircraftId, asOf },
  ).rows;
  for (const w of writeUps) {
    const parts = (w.systems as string[]).map((s) => {
      const [id, name] = s.split("|");
      return plainSystem(id ?? "", name ?? "");
    });
    items.push({
      id: str(w.id),
      kind: "writeup",
      system: ((w.systems as string[])[0] ?? "").split("|")[0] ?? "",
      part: parts.join(", ") || "a reported fault",
      detail: `${str(w.by)} reported: "${str(w.text).split(/(?<=\.)\s/)[0]}"`,
      since: str(w.on),
      status: "open",
    });
  }
  return items;
}

export function switchesFor(broken: BrokenItem[]): Switch[] {
  return broken.map((b) =>
    b.kind === "deferral"
      ? { key: `repair:${b.id}`, label: `Fix the ${b.part}`, hint: "As if the repair were done." }
      : { key: `rectify:${b.id}`, label: `Fix the ${b.part}`, hint: "Troubleshoot and repair the reported fault." },
  );
}

/**
 * The three files that make the case: the fault, the people, and the rulebook.
 * Files linked to the ids behind the NO-GO reasons come first, so the proof
 * always matches the story being told.
 */
/** Each asset's direct neighbours in the graph (the write-up, deferral or system it is about). */
export function assetNeighbours(conn: Connection, assetIds: string[]): Map<string, string[]> {
  const rows = conn.query(
    "MATCH (a:Asset)-->(n) WHERE a.id IN $ids AND n.id IS NOT NULL RETURN a.id AS id, collect(n.id) AS links",
    { ids: assetIds },
  ).rows as { id: string; links: string[] }[];
  return new Map(rows.map((r) => [r.id, r.links]));
}

const bare = (id: string) => id.replace(/^[A-Z0-9]+\//, "");

export function featuredProof(evidence: EvidenceItem[], focus: string[] = [], neighbours = new Map<string, string[]>()): ProofItem[] {
  const focused = (e: EvidenceItem) => {
    const near = new Set([...e.via, ...(neighbours.get(e.assetId) ?? [])].map(bare));
    return focus.findIndex((id) => near.has(bare(id)));
  };
  const pick = (kind: string) => {
    const list = evidence.filter((e) => e.kind === kind);
    const ranked = list.map((e) => ({ e, rank: focused(e) })).filter((x) => x.rank >= 0).sort((a, b) => a.rank - b.rank);
    return ranked[0]?.e ?? list[0];
  };
  const chosen = [pick("image"), pick("audio"), pick("page")].filter(
    (e): e is EvidenceItem => !!e,
  );
  const caption = (e: EvidenceItem) =>
    e.kind === "image"
      ? "Photo from the cockpit"
      : e.kind === "audio"
        ? "The captain's voice note"
        : e.kind === "page"
          ? "The page of the official rulebook this rests on"
          : e.kind === "video"
            ? "Video from the cockpit"
            : "Maintenance record";
  return chosen.map((e) => ({ assetId: e.assetId, kind: e.kind, caption: caption(e), title: e.title }));
}

export function flightHeadline(flight: FlightInfo, today: string) {
  const days = Math.round((Date.parse(flight.date) - Date.parse(today)) / 86_400_000);
  const when = days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday" : flight.date;
  const needs = flight.plannedCapabilities.filter((c) => c !== "RVSM" && c !== "ETOPS_BEYOND_120");
  const longOverWater = flight.plannedCapabilities.includes("ETOPS");
  return {
    number: flight.number,
    from: AIRPORTS[flight.from] ?? flight.from,
    to: AIRPORTS[flight.to] ?? flight.to,
    when,
    date: flight.date,
    aircraftId: flight.aircraftId,
    kind: longOverWater ? "a long flight over open ocean, hours from the nearest airport" : "a regular flight",
    needsWord: longOverWater
      ? "This flight is far from any airport for hours"
      : needs.length
        ? `This flight needs ${needs.map(plainCapability).join(" and ")}`
        : "This flight needs it",
  };
}
