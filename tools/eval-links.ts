/**
 * Score the MMEL linker against the frozen, hand-labelled gold set.
 *
 *   npm run eval:links                 dev split (default), appends to docs/linker-eval.md
 *   npm run eval:links -- --split test the held-out split: run it once, at the end of tuning
 *   npm run eval:links -- --no-write   print only
 *
 * The linker is run fresh (explainMentions), so the score is for the code as it
 * stands, not for what the linker said when the sample was drawn.
 *
 * Metrics, per type and in total, over the chosen split:
 *   precisionHard    hard links whose target equals the label / all hard links
 *   precisionAll     links (any confidence) whose target equals the label / all links
 *   recallEquipment  mentions labelled with an ATA that the linker linked to that ATA / mentions labelled with an ATA
 *   falseLinks       links made on mentions labelled NOT_EQUIPMENT or NOT_IN_MMEL
 *   missedEquipment  mentions labelled with an ATA that the linker left unlinked
 * A mention counts as linked when the linker resolves it to an item (a repeat of a
 * link already made from the same relief is the same link).
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { explainMentions, HARD_CONFIDENCE, type MentionRecord } from "../src/links.js";
import { loadMmel } from "../src/mmel.js";
import { MMEL_DIR, ROOT } from "../src/paths.js";
import { checkFrozen, readGold, TYPES, type GoldItem } from "./gold.js";

const OUT = join(ROOT, "docs", "linker-eval.md");
const NON_EQUIPMENT = new Set(["NOT_EQUIPMENT", "NOT_IN_MMEL"]);

const { values } = parseArgs({
  options: {
    split: { type: "string", default: "dev" },
    "no-write": { type: "boolean", default: false },
  },
});
const split = values.split;
if (split !== "dev" && split !== "test") {
  console.error("--split must be dev or test");
  process.exit(1);
}

let frozen: string;
try {
  frozen = checkFrozen();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

interface Scored {
  gold: GoldItem;
  /** The linker's answer for this mention now: the item it resolves to, or null. */
  toItem: string | null;
  confidence: number | null;
  /** The phrase the current linker extracted for it, or null when it no longer extracts one. */
  phrase: string | null;
}

/** Find the current linker record for a gold mention: same relief, same phrase, or the closest phrase. */
function match(gold: GoldItem, records: MentionRecord[]): MentionRecord | null {
  const same = records.filter((r) => r.fromItem === gold.fromItem && r.relief === gold.relief);
  const g = gold.phrase.toLowerCase();
  return (
    same.find((r) => r.phrase.toLowerCase() === g) ??
    same.find((r) => r.phrase.toLowerCase().includes(g) || g.includes(r.phrase.toLowerCase())) ??
    null
  );
}

const records = new Map<string, MentionRecord[]>();
for (const t of TYPES) {
  const mmel = loadMmel(MMEL_DIR, t);
  if (!mmel) {
    console.error(`sources/extracted/${t.toLowerCase()}.json is missing: run npm run mmel first`);
    process.exit(1);
  }
  records.set(t, explainMentions(mmel));
}

const gold = readGold().items.filter((i) => i.split === split);
const unresolved = gold.filter((g) => g.label === "UNVERIFIED");
const scored: Scored[] = gold.filter((g) => g.label !== "UNVERIFIED").map((g) => {
  const r = match(g, records.get(g.typeId) ?? []);
  return { gold: g, toItem: r?.best?.toItem ?? null, confidence: r?.best?.confidence ?? null, phrase: r?.phrase ?? null };
});

const isAta = (label: string | null) => !!label && !NON_EQUIPMENT.has(label);
const ratio = (n: number, d: number) => (d === 0 ? "n/a" : (n / d).toFixed(3));

function metrics(list: Scored[]) {
  const links = list.filter((s) => s.toItem);
  const hard = links.filter((s) => (s.confidence ?? 0) >= HARD_CONFIDENCE);
  const right = (s: Scored) => s.toItem === s.gold.label;
  const equipment = list.filter((s) => isAta(s.gold.label));
  return {
    mentions: list.length,
    hardLinks: hard.length,
    links: links.length,
    precisionHard: ratio(hard.filter(right).length, hard.length),
    precisionAll: ratio(links.filter(right).length, links.length),
    recallEquipment: ratio(equipment.filter(right).length, equipment.length),
    falseLinks: links.filter((s) => NON_EQUIPMENT.has(s.gold.label ?? "")).length,
    missedEquipment: equipment.filter((s) => !s.toItem).length,
  };
}

const rows = [...TYPES.map((t) => [t, metrics(scored.filter((s) => s.gold.typeId === t))] as const), ["Total", metrics(scored)] as const];

const sha = (() => {
  try {
    const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "src", "data"], { cwd: ROOT, encoding: "utf8" }).trim();
    return dirty ? `${head}+uncommitted` : head;
  } catch {
    return "no-commit";
  }
})();

const table = [
  "| Type | Mentions | Links | Hard links | precisionHard | precisionAll | recallEquipment | falseLinks | missedEquipment |",
  "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
  ...rows.map(
    ([t, m]) =>
      `| ${t} | ${m.mentions} | ${m.links} | ${m.hardLinks} | ${m.precisionHard} | ${m.precisionAll} | ${m.recallEquipment} | ${m.falseLinks} | ${m.missedEquipment} |`,
  ),
];

const describe = (s: Scored) =>
  `${s.gold.id} ${s.gold.typeId} ${s.gold.fromItem} r${s.gold.relief} (p. ${s.gold.pageLabel || s.gold.page}) "${s.gold.phrase}": label ${s.gold.label}, linker ${s.toItem ?? "none"}${s.confidence !== null ? ` (${s.confidence})` : ""}`;
const wrong = scored.filter((s) => s.toItem && isAta(s.gold.label) && s.toItem !== s.gold.label);
const falseLinks = scored.filter((s) => s.toItem && NON_EQUIPMENT.has(s.gold.label ?? ""));
const missed = scored.filter((s) => isAta(s.gold.label) && !s.toItem);
const list = (title: string, items: Scored[]) => [`**${title} (${items.length})**`, "", ...(items.length ? items.map((s) => `- ${describe(s)}`) : ["- none"]), ""];

const block = [
  `## ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC · ${split} split · ${sha}`,
  "",
  `Gold set sha256 \`${frozen.slice(0, 16)}\`. Scored ${scored.length} of ${gold.length} mentions. Hard link: confidence ≥ ${HARD_CONFIDENCE}.`,
  `Unresolved source labels excluded from metrics (${unresolved.length}): ${unresolved.map((g) => g.id).join(", ") || "none"}.`,
  "",
  ...table,
  "",
  ...list("Wrong target", wrong),
  ...list("False links (not equipment, or not in the MMEL)", falseLinks),
  ...list("Missed equipment", missed),
].join("\n");

console.log(block);
if (!values["no-write"]) {
  if (!existsSync(OUT)) {
    writeFileSync(
      OUT,
      "# Linker evaluation\n\nGenerated by `npm run eval:links`; do not edit by hand. Each run appends a block. Definitions are in `tools/eval-links.ts`.\n\n",
    );
  }
  appendFileSync(OUT, `${block}\n`);
  console.log(`\nAppended to ${OUT}`);
}
