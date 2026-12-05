/**
 * Cross-item links read from MMEL remarks.
 *
 * Relief conditions name other equipment: "provided APU generator operates
 * normally", "associated pack is considered inoperative". This module pulls
 * the equipment phrase out of each condition and resolves it to another MEL
 * item of the same aircraft type by weighted word overlap with item titles.
 *
 * Every link keeps the exact phrase and a confidence score, so a reviewer can
 * see why it exists, and the engine can treat weak links as advisory.
 */
import type { ExtractedRelief, Mmel } from "./mmel.js";

export type LinkKind = "REQUIRES" | "CONSIDERS_INOP";

export interface MentionLink {
  kind: LinkKind;
  fromItem: string;
  /** 1-based relief order within the item. */
  relief: number;
  phrase: string;
  toItem: string;
  confidence: number;
  /** "all" when the phrase says both/all/each, otherwise "some". */
  scope: "all" | "some";
}

// ---------- phrase extraction ----------

const LEAD = [
  "may be inoperative provided",
  "provided that",
  "provided",
  "at least one",
  "one or more",
  "both",
  "all",
  "each",
  "either",
  "any",
  "the",
  "associated",
  "remaining",
  "affected",
  "alternate",
  "normal",
  "one",
  "two",
  "and",
  "or",
];

const STOP = new Set([
  "a", "an", "and", "or", "of", "the", "to", "for", "on", "in", "with", "is", "are", "be", "by", "at",
  "system", "systems", "function", "functions", "indication", "indications", "unit", "units",
  "operate", "operates", "normally", "operative", "provided", "may", "inoperative", "associated",
  "remaining", "both", "all", "each", "one", "two", "its", "their", "that", "this", "verified",
]);

/** What every linking decision is based on, kept so it can be reviewed and measured. */
export interface MentionRecord {
  typeId: string;
  /** ATA of the item whose relief has the condition. */
  fromItem: string;
  /** 1-based relief order. */
  relief: number;
  kind: LinkKind;
  /** The equipment phrase as extracted. */
  phrase: string;
  scope: "all" | "some";
  /** The full condition sentence it came from (trimmed, at most 300 characters). */
  context: string;
  /** What buildLinks would link, or null. */
  best: { toItem: string; confidence: number } | null;
  /** True when buildLinks keeps it as a link. */
  linked: boolean;
}

interface RawMention {
  kind: LinkKind;
  phrase: string;
  scope: "all" | "some";
  context: string;
}

const MAX_CONTEXT = 300;

/** The sentence around a match: from the previous full stop to the next one, at most 300 characters. */
function sentenceAround(text: string, start: number, end: number): string {
  const before = text.slice(0, start);
  const stop = Math.max(before.lastIndexOf(". "), before.lastIndexOf("; "));
  const from = stop >= 0 ? stop + 2 : 0;
  const next = text.slice(end).search(/[.;](\s|$)/);
  const to = next >= 0 ? end + next + 1 : text.length;
  let sentence = text.slice(from, to).trim();
  if (sentence.length > MAX_CONTEXT) {
    // Keep the match in view: centre a window on it.
    const mid = Math.floor((start + end) / 2) - from;
    const lo = Math.max(0, Math.min(sentence.length - MAX_CONTEXT, mid - MAX_CONTEXT / 2));
    let window = sentence.slice(lo, lo + MAX_CONTEXT);
    // Do not start or end mid-word.
    if (lo > 0) window = window.replace(/^\S*\s/, "");
    if (lo + MAX_CONTEXT < sentence.length) window = window.replace(/\s\S*$/, "");
    sentence = window.trim();
  }
  return sentence;
}

/** Equipment phrases in a relief's remarks, with the kind of reference each makes. */
export function extractMentions(remarks: string): { kind: LinkKind; phrase: string; scope: "all" | "some" }[] {
  return scanMentions(remarks).map(({ kind, phrase, scope }) => ({ kind, phrase, scope }));
}

function scanMentions(remarks: string): RawMention[] {
  const text = remarks.replace(/\s+/g, " ");
  const out: RawMention[] = [];
  const patterns: [LinkKind, RegExp][] = [
    ["REQUIRES", /([^,;:()]{3,90}?) (?:operates?|operate) normally/gi],
    ["REQUIRES", /([^,;:()]{3,90}?) (?:is|are|remains?) operative/gi],
    ["CONSIDERS_INOP", /([^,;:()]{3,90}?) (?:is|are) considered inoperative/gi],
  ];
  for (const [kind, re] of patterns) {
    for (const m of text.matchAll(re)) {
      let phrase = m[1]!.trim();
      // Keep only the last clause: "... provided: a) Valve is closed, and b) APU generator" -> "APU generator".
      phrase = phrase.split(/\b[a-h]\)\s|\bprovided:?\s|\band\s(?=[A-Z])/).at(-1)!.trim();
      const scope: "all" | "some" = /^(both|all|each)\b/i.test(phrase) ? "all" : "some";
      let changed = true;
      while (changed) {
        changed = false;
        for (const lead of LEAD) {
          const re2 = new RegExp(`^${lead}\\b\\s*`, "i");
          if (re2.test(phrase)) {
            phrase = phrase.replace(re2, "");
            changed = true;
          }
        }
      }
      phrase = phrase
        .replace(/\s+(?:is|are|must be)\s+(?:verified|checked)\s+to$/i, "")
        .replace(/^(?:that|to|it is verified that|verified that)\s+(?:the\s+)?/i, "")
        .replace(/\s+(?:is installed|installed)(?:\s+and)?$/i, "")
        .trim();
      // Fragments like "position controls that" or "visual or audio" name nothing.
      if (/\b(that|which|if|when|is|are)$/i.test(phrase) || !/[a-z]{3}/i.test(phrase)) continue;
      if (phrase.length >= 3) out.push({ kind, phrase, scope, context: sentenceAround(text, m.index, m.index + m[0].length) });
    }
  }
  return out;
}

// ---------- resolution ----------

export function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .map((t) => (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t))
    .filter((t) => t && !STOP.has(t));
}

interface Candidate {
  item: string;
  chapter: string;
  /** Alternative spellings of the title: full words, and any (ACRONYM) on its own. */
  variants: Set<string>[];
  indicator: boolean;
}

/** Titles naming a light or readout, not the equipment itself. */
const INDICATOR =
  /\b(lights?|indicators?|indications?|annunciators?|messages?|displays?|caution|warning|readouts?|gauges?)\b|\b(low|off|fault|open)\s*$/i;

export interface Resolver {
  resolve(phrase: string, fromItem: string): { item: string; confidence: number } | null;
}

/** Below this confidence a phrase is not linked at all. */
export const MIN_CONFIDENCE = 0.6;
/** Links into another ATA chapter need stronger evidence. */
export const MIN_CROSS_CHAPTER = 0.72;
/** At or above this, the engine treats a link as a hard rule; below it, as a check to make. */
export const HARD_CONFIDENCE = 0.85;

export function buildResolver(mmel: Mmel): Resolver {
  const candidates: Candidate[] = [];
  for (const [item, reliefs] of mmel.byItem) {
    const first = reliefs[0] as ExtractedRelief;
    const variants = [new Set(tokens(first.title.replace(/\([^)]*\)/g, " ")))];
    const full = new Set(tokens(first.title));
    if (full.size !== variants[0]!.size) variants.push(full);
    for (const acr of first.title.matchAll(/\(([A-Z][A-Z0-9/ -]{1,12})\)/g)) variants.push(new Set(tokens(acr[1]!)));
    candidates.push({
      item,
      chapter: first.chapter,
      variants: variants.filter((v) => v.size > 0),
      indicator: INDICATOR.test(first.title),
    });
  }
  // Rare words (APU, PTU, ADIRU) identify an item; common ones (light, valve) barely do.
  const df = new Map<string, number>();
  for (const c of candidates) for (const w of new Set(c.variants.flatMap((v) => [...v]))) df.set(w, (df.get(w) ?? 0) + 1);
  const n = candidates.length;
  const idf = (w: string) => Math.log((n + 1) / ((df.get(w) ?? 0) + 1)) + 1;
  const weight = (ws: Iterable<string>) => [...ws].reduce((s, w) => s + idf(w), 0);

  return {
    resolve(phrase, fromItem) {
      const p = new Set(tokens(phrase));
      if (p.size === 0) return null;
      const pw = weight(p);
      const fromChapter = fromItem.slice(0, 2);
      const phraseIsIndicator = INDICATOR.test(phrase);
      let best: { item: string; confidence: number; chapter: string } | null = null;
      for (const c of candidates) {
        if (c.item === fromItem) continue;
        for (const words of c.variants) {
          const shared = [...p].filter((w) => words.has(w));
          if (shared.length === 0) continue;
          const sw = weight(shared);
          const phraseCoverage = sw / pw;
          const titleCoverage = sw / weight(words);
          let confidence = (2 * phraseCoverage * titleCoverage) / (phraseCoverage + titleCoverage);
          if (c.chapter === fromChapter) confidence += 0.1;
          // "System B pumps" means the pumps, not the System B pump LOW light.
          if (c.indicator && !phraseIsIndicator) confidence -= 0.3;
          confidence = Math.max(0, Math.min(1, confidence));
          const better =
            !best ||
            confidence > best.confidence ||
            (confidence === best.confidence && c.item.length < best.item.length);
          if (better) best = { item: c.item, confidence, chapter: c.chapter };
        }
      }
      if (!best) return null;
      const floor = best.chapter === fromChapter ? MIN_CONFIDENCE : MIN_CROSS_CHAPTER;
      return best.confidence >= floor ? { item: best.item, confidence: Number(best.confidence.toFixed(3)) } : null;
    },
  };
}

/**
 * Every equipment mention in one MMEL with what the linker decided about it.
 * buildLinks is this list filtered to linked records, so the two never disagree.
 */
export function explainMentions(mmel: Mmel): MentionRecord[] {
  const resolver = buildResolver(mmel);
  const out: MentionRecord[] = [];
  for (const [item, reliefs] of mmel.byItem) {
    reliefs.forEach((r, i) => {
      // One link per kind and target within a relief: a second mention of the same item adds nothing.
      const seen = new Set<string>();
      for (const m of scanMentions(r.remarks)) {
        const hit = resolver.resolve(m.phrase, item);
        let linked = false;
        if (hit) {
          const key = `${m.kind}|${hit.item}`;
          if (!seen.has(key)) {
            seen.add(key);
            linked = true;
          }
        }
        out.push({
          typeId: mmel.typeId,
          fromItem: item,
          relief: i + 1,
          kind: m.kind,
          phrase: m.phrase,
          scope: m.scope,
          context: m.context,
          best: hit ? { toItem: hit.item, confidence: hit.confidence } : null,
          linked,
        });
      }
    });
  }
  return out;
}

/** Every resolvable cross-item reference in one MMEL. */
export function buildLinks(mmel: Mmel): { links: MentionLink[]; unresolved: number; mentions: number } {
  const records = explainMentions(mmel);
  const links: MentionLink[] = [];
  for (const r of records) {
    if (!r.linked || !r.best) continue;
    links.push({ kind: r.kind, fromItem: r.fromItem, relief: r.relief, phrase: r.phrase, toItem: r.best.toItem, confidence: r.best.confidence, scope: r.scope });
  }
  return { links, unresolved: records.filter((r) => !r.best).length, mentions: records.length };
}
