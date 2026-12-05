/**
 * Extract MEL items from an FAA MMEL PDF into structured JSON.
 *
 *   npx tsx tools/extract-mmel.ts <pdf> <out.json> --type B737NG|A320CEO
 *
 * FAA MMELs share one table layout: Sequence No. | Item | 1 category |
 * 2 installed | 3 required | 4 remarks. Each page's own header row gives the
 * column positions, so the extractor reads words by position instead of
 * relying on text order. Rotated text (the DRAFT watermark) and change bars
 * are dropped.
 *
 * Output is a list of reliefs. One MEL item can carry several reliefs: options
 * (01A, 01B), variants by model or modification ("1)", "2)"), and alternative
 * relief rows with a different category.
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

interface Token {
  x: number;
  y: number;
  str: string;
}

interface Columns {
  seq: number;
  item: number;
  cat: number;
  inst: number;
  req: number;
  remarks: number;
  bar: number;
}

export interface Relief {
  /** Full item number, for example 49-10-01 or 21-01-06. */
  item: string;
  /** Option letter for items printed as 01A, 01B (737 style). */
  option: string | null;
  /** Variant label such as "1)" (A320 style). */
  variant: string | null;
  chapter: string;
  chapterTitle: string;
  title: string;
  variantTitle: string;
  category: string;
  installed: string;
  required: string;
  remarks: string;
  page: number;
  pageLabel: string;
}

export interface ItemNote {
  item: string;
  title: string;
  note: string;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { type: { type: "string" } },
});
const [pdfPath, outPath] = positionals;
if (!pdfPath || !outPath || !values.type) {
  console.error("Usage: tsx tools/extract-mmel.ts <pdf> <out.json> --type B737NG|A320CEO");
  process.exit(2);
}
const style = values.type === "B737NG" ? "boeing" : "airbus";

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function groupLines(tokens: Token[]): Token[][] {
  const sorted = [...tokens].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Token[][] = [];
  for (const t of sorted) {
    const line = lines.at(-1);
    if (line && near(line[0]!.y, t.y, 2.5)) line.push(t);
    else lines.push([t]);
  }
  for (const l of lines) l.sort((a, b) => a.x - b.x);
  return lines;
}

function findColumns(lines: Token[][]): { cols: Columns; headerY: number } | null {
  for (const line of lines) {
    const seq = line.find((t) => t.str.startsWith("Sequence No"));
    if (!seq) continue;
    const at = (s: string) => line.find((t) => t.str.trim() === s)?.x;
    const item = at("Item");
    const [c1, c2, c3, c4] = [at("1"), at("2"), at("3"), at("4")];
    if (item === undefined || c1 === undefined || c2 === undefined || c3 === undefined || c4 === undefined) return null;
    const bar = line.find((t) => t.str.includes("Change"))?.x ?? 520;
    return { cols: { seq: seq.x, item, cat: c1, inst: c2, req: c3, remarks: c4, bar }, headerY: seq.y };
  }
  return null;
}

const ITEM_AIRBUS = /^\d{2}-\d{2}-\d{2}$/;
const SEQ_BOEING = /^(\d{2}(?:-\d{2}){0,2})([A-Z])?$/;
const VARIANT = /^\d{1,2}\)$/;

async function main() {
  const doc = await getDocument({ url: pdfPath!, verbosity: 0 }).promise;
  const reliefs: Relief[] = [];
  const notes: ItemNote[] = [];

  let chapter = "";
  let chapterTitle = "";
  let item = "";
  let option: string | null = null;
  let variant: string | null = null;
  let current: Relief | null = null;
  let noteBuf: string[] = [];
  let tablePages = 0;
  const titleParts = new Map<string, string[]>();
  const variantParts = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, k: string, v: string) => {
    const list = m.get(k);
    if (list) list.push(v);
    else m.set(k, [v]);
  };

  const flushNote = () => {
    if (noteBuf.length && item) notes.push({ item, title: clean((titleParts.get(item) ?? []).join(" ")), note: clean(noteBuf.join(" ")) });
    noteBuf = [];
  };

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const { items } = await page.getTextContent();
    const tokens: Token[] = [];
    for (const it of items as { str: string; transform: number[] }[]) {
      const [a, b, , , x, y] = it.transform as [number, number, number, number, number, number];
      if (!it.str.trim() || Math.abs(b) > 0.01 || a <= 0) continue; // rotated watermark
      tokens.push({ x, y, str: it.str });
    }
    const lines = groupLines(tokens);
    const header = findColumns(lines);
    if (!header) continue;
    tablePages++;
    const { cols, headerY } = header;
    const pageLabel = clean(lines.flat().find((t) => t.str.startsWith("PAGE NO."))?.str.replace("PAGE NO.", "") ?? "");

    for (const line of lines) {
      const y = line[0]!.y;
      const chap = line.map((t) => t.str).join(" ").match(/^(\d{2})\. (.+)$/);
      if (y > headerY && chap) {
        if (chap[1] !== chapter) {
          chapter = chap[1]!;
          chapterTitle = clean(chap[2]!);
        }
        continue;
      }
      if (y >= headerY - 4) continue; // page header block

      const seqT: string[] = [];
      const itemT: string[] = [];
      const remT: string[] = [];
      let cat: string | null = null;
      let inst: string | null = null;
      let req: string | null = null;
      for (const t of line) {
        const s = t.str.trim();
        if (t.x >= cols.bar - 15 && s === "|") continue; // change bar
        if (t.x < cols.item - 6) seqT.push(s);
        else if (t.x < cols.cat - 6) itemT.push(s);
        else if (near(t.x, cols.cat, 8) && /^[A-D-]$/.test(s)) cat = s;
        else if (near(t.x, cols.inst, 8) && t.x < cols.req - 6) inst = s;
        else if (near(t.x, cols.req, 8) && t.x < cols.remarks - 4) req = s;
        else if (t.x >= cols.remarks - 6) remT.push(s);
        else itemT.push(s);
      }
      const seq = clean(seqT.join(" "));
      const itemText = clean(itemT.join(" "));
      const remText = clean(remT.join(" "));

      if (itemText === "(Continued)" || remText === "(Continued)") continue;

      if (seq) {
        let newItem: string | null = null;
        let newOption: string | null = null;
        if (style === "airbus" && ITEM_AIRBUS.test(seq)) newItem = seq;
        const m = style === "boeing" ? seq.match(SEQ_BOEING) : null;
        if (m && chapter) {
          newItem = `${chapter}-${m[1]}`;
          newOption = m[2] ?? null;
        }
        if (newItem) {
          const sameItem = newItem === item;
          if (!sameItem) {
            flushNote();
            item = newItem;
            variant = null;
          }
          if (newOption !== option || !sameItem) {
            option = newOption;
          }
          current = null;
        } else if (VARIANT.test(seq)) {
          flushNote();
          variant = seq;
          current = null;
        }
      }

      // Item-column text before the first relief row is the item title; text
      // after a variant marker, or beside an option's relief, describes that variant.
      const cont = /\(Cont['’]?d\)/i;
      if (itemText && item && !cont.test(itemText)) {
        if (variant) push(variantParts, `${item}|${variant}`, itemText);
        else if (option && current) push(variantParts, `${item}|${option}`, itemText);
        // Continuation pages repeat the title; only the first appearance counts.
        else if (!reliefs.some((r) => r.item === item)) push(titleParts, item, itemText);
      }

      if (cat && inst !== null && req !== null && item) {
        current = {
          item,
          option,
          variant,
          chapter,
          chapterTitle,
          title: "",
          variantTitle: "",
          category: cat,
          installed: inst,
          required: req,
          remarks: remText,
          page: p,
          pageLabel,
        };
        reliefs.push(current);
        continue;
      }
      if (remText) {
        if (current) current.remarks = clean(`${current.remarks} ${remText}`);
        else noteBuf.push(remText);
      }
    }
  }
  flushNote();
  // A Boeing sub-item such as 36-01-01 "(-100/-200)" inherits its parent's title (36-01).
  const titleOf = (id: string): string => {
    const own = clean((titleParts.get(id) ?? []).join(" "));
    const parent = id.split("-").slice(0, -1).join("-");
    // A model list on its own ("-600/-700/-800/") is a variant label, not a name: inherit the parent's name.
    const modelListOnly = /^\(?\s*-?\d00(?:ER)?(?:\s*\/\s*-?\d00(?:ER)?)*\s*\/?\s*\)?$/.test(own);
    if (parent.includes("-") && (!own || own.startsWith("(") || modelListOnly)) {
      const p = titleOf(parent);
      if (p) return clean(`${p} ${own}`);
    }
    return own;
  };
  for (const r of reliefs) {
    r.title = titleOf(r.item);
    const key = r.variant ? `${r.item}|${r.variant}` : r.option ? `${r.item}|${r.option}` : "";
    r.variantTitle = key ? clean((variantParts.get(key) ?? []).join(" ")) : "";
  }

  const itemsCount = new Set(reliefs.map((r) => r.item)).size;
  mkdirSync(dirname(outPath!), { recursive: true });
  writeFileSync(
    outPath!,
    JSON.stringify({ source: pdfPath, typeId: values.type, tablePages, items: itemsCount, reliefs, notes }, null, 2),
  );
  console.log(`${values.type}: ${tablePages} table pages, ${itemsCount} items, ${reliefs.length} reliefs, ${notes.length} notes -> ${outPath}`);
}

await main();
