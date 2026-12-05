/**
 * The hand-labelled gold set for MMEL condition links.
 *
 *   npm run gold:sample            write data/gold/links-gold.json (refuses if it exists; --force to overwrite)
 *   npm run gold:freeze            write data/gold/FROZEN.sha256 (refuses while any label is null)
 *
 * The sample is drawn with a seeded shuffle, so it is the same on every machine:
 * per aircraft type, 20 hard-linked, 15 soft-linked and 15 unlinked mentions.
 * Labels come from people reading the MMEL page, never from the linker.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { explainMentions, HARD_CONFIDENCE, type MentionRecord } from "../src/links.js";
import { loadMmel } from "../src/mmel.js";
import { MMEL_DIR, ROOT } from "../src/paths.js";

export const GOLD_DIR = join(ROOT, "data", "gold");
export const GOLD_FILE = join(GOLD_DIR, "links-gold.json");
export const FROZEN_FILE = join(GOLD_DIR, "FROZEN.sha256");

export const SEED = 42;
export const TYPES = ["B737NG", "A320CEO"] as const;
/** Per type: how many mentions of each kind to draw. */
const STRATA = { hard: 20, soft: 15, unlinked: 15 } as const;

/** "NOT_EQUIPMENT": an indication, limit or condition. "NOT_IN_MMEL": equipment with no MEL item. Otherwise an ATA. */
export type GoldLabel = string | null;

export interface GoldItem {
  id: string;
  split: "dev" | "test";
  typeId: string;
  fromItem: string;
  relief: number;
  page: number;
  pageLabel: string;
  phrase: string;
  context: string;
  linker: { toItem: string | null; confidence: number | null; linked: boolean };
  label: GoldLabel;
  labeledBy: string;
  note: string;
}

export interface GoldFile {
  $comment: string;
  seed: number;
  createdOn: string;
  items: GoldItem[];
}

/** mulberry32: a small seeded generator, so the sample never depends on Math.random. */
export function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(list: T[], rand: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function readGold(): GoldFile {
  return JSON.parse(readFileSync(GOLD_FILE, "utf8")) as GoldFile;
}

/** The frozen hash, or null when the set is not frozen. Throws when the file changed after freezing. */
export function checkFrozen(): string {
  if (!existsSync(FROZEN_FILE)) throw new Error(`${FROZEN_FILE} is missing: label the gold set, then run npm run gold:freeze`);
  const want = readFileSync(FROZEN_FILE, "utf8").trim().split(/\s+/)[0];
  const have = sha256(GOLD_FILE);
  if (want !== have) throw new Error(`links-gold.json changed after it was frozen (frozen ${want}, now ${have}). Restore it from git.`);
  return have;
}

const stratum = (r: MentionRecord): keyof typeof STRATA =>
  !r.linked ? "unlinked" : r.best!.confidence >= HARD_CONFIDENCE ? "hard" : "soft";

export function sample(): GoldFile {
  const rand = seeded(SEED);
  const drawn: Omit<GoldItem, "id">[] = [];
  for (const typeId of TYPES) {
    const mmel = loadMmel(MMEL_DIR, typeId);
    if (!mmel) throw new Error(`sources/extracted/${typeId.toLowerCase()}.json is missing: run npm run mmel first`);
    const records = explainMentions(mmel);
    for (const [name, count] of Object.entries(STRATA) as [keyof typeof STRATA, number][]) {
      const pool = records.filter((r) => stratum(r) === name);
      if (pool.length < count) throw new Error(`${typeId}: only ${pool.length} ${name} mentions, need ${count}`);
      // Alternate dev/test inside each stratum, so both splits get the same mix.
      shuffle(pool, rand)
        .slice(0, count)
        .forEach((r, i) => {
          const relief = mmel.byItem.get(r.fromItem)![r.relief - 1]!;
          drawn.push({
            split: i % 2 === 0 ? "dev" : "test",
            typeId,
            fromItem: r.fromItem,
            relief: r.relief,
            page: relief.page,
            pageLabel: relief.pageLabel,
            phrase: r.phrase,
            context: r.context,
            linker: { toItem: r.best?.toItem ?? null, confidence: r.best?.confidence ?? null, linked: r.linked },
            label: null,
            labeledBy: "",
            note: "",
          });
        });
    }
  }
  // Shuffle the reading order so a labeller cannot tell the strata apart.
  const items = shuffle(drawn, rand).map((d, i) => ({ id: `G${String(i + 1).padStart(3, "0")}`, ...d }));
  return {
    $comment: "Hand-labelled MMEL condition links. Do not edit after FROZEN.sha256 exists.",
    seed: SEED,
    // The local calendar date (sv-SE formats as YYYY-MM-DD).
    createdOn: new Date().toLocaleDateString("sv-SE"),
    items,
  };
}

function main(argv: string[]) {
  const [command] = argv;
  if (command === "sample") {
    if (existsSync(GOLD_FILE) && !argv.includes("--force")) {
      console.error(`${GOLD_FILE} already exists; refusing to overwrite labels. Pass --force to start again.`);
      process.exit(1);
    }
    if (existsSync(FROZEN_FILE)) {
      console.error(`${FROZEN_FILE} exists: the gold set is frozen and must not be re-sampled.`);
      process.exit(1);
    }
    const gold = sample();
    mkdirSync(GOLD_DIR, { recursive: true });
    writeFileSync(GOLD_FILE, `${JSON.stringify(gold, null, 2)}\n`);
    const count = (f: (i: GoldItem) => boolean) => gold.items.filter(f).length;
    console.log(`Wrote ${gold.items.length} mentions to ${GOLD_FILE}`);
    for (const t of TYPES) console.log(`  ${t}: ${count((i) => i.typeId === t)} (dev ${count((i) => i.typeId === t && i.split === "dev")})`);
  } else if (command === "freeze") {
    if (!existsSync(GOLD_FILE)) {
      console.error(`${GOLD_FILE} is missing: run npm run gold:sample and label it first.`);
      process.exit(1);
    }
    const gold = readGold();
    const open = gold.items.filter((i) => i.label === null || i.label === "");
    if (open.length) {
      console.error(`${open.length} item(s) have no label yet: ${open.slice(0, 10).map((i) => i.id).join(", ")}${open.length > 10 ? ", ..." : ""}`);
      process.exit(1);
    }
    const unsigned = gold.items.filter((i) => !i.labeledBy.trim());
    if (unsigned.length) {
      console.error(`${unsigned.length} item(s) have no labeledBy initials: ${unsigned.slice(0, 10).map((i) => i.id).join(", ")}`);
      process.exit(1);
    }
    const hash = sha256(GOLD_FILE);
    writeFileSync(FROZEN_FILE, `${hash}  links-gold.json\n`);
    console.log(`Frozen: ${hash}`);
  } else {
    console.error("Usage: tsx tools/gold.ts sample [--force] | freeze");
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
