// List real MMEL items whose title matches a pattern: node tools/find-items.mjs <b737|a320> <regex> [chapter]
import { readFileSync } from "node:fs";
const [, , f, pat, chap] = process.argv;
const d = JSON.parse(readFileSync(`sources/extracted/${f}.json`, "utf8"));
const re = new RegExp(pat, "i");
const seen = new Map();
for (const r of d.reliefs) {
  if (chap && r.chapter !== chap) continue;
  if (!re.test(r.title)) continue;
  if (f === "b737" && /\((-[1-5]00\/?\s?)+\)/.test(r.title)) continue;
  const k = r.item;
  const v = seen.get(k) ?? { title: r.title, rows: new Set() };
  v.rows.add(`${r.category} ${r.installed}/${r.required}`);
  seen.set(k, v);
}
for (const [k, v] of seen) console.log(`${k.padEnd(10)} ${v.title.slice(0, 70).padEnd(70)} ${[...v.rows].join(", ")}`);
