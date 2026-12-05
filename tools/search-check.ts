/**
 * Compare word-only and hybrid (words + meaning) search on paraphrased
 * questions that avoid the documents' own vocabulary.
 *
 *   npx tsx tools/search-check.ts
 */
import { openStore } from "../src/db.js";
import { embedQuery } from "../src/embeddings.js";
import { findMelItems, searchEvidence } from "../src/engine.js";
import { DEFAULT_STORE } from "../src/paths.js";

const { conn } = openStore(DEFAULT_STORE, { readOnly: true });
const queries: [string, "B737NG" | "A320CEO"][] = [
  ["auxiliary engine in the tail will not start", "B737NG"],
  ["cabin cooling unit keeps tripping off", "A320CEO"],
  ["cannot reverse thrust on landing for the right engine", "A320CEO"],
  ["captain recorded a message about the generator overheating", "B737NG"],
];
for (const [q, type] of queries) {
  const v = await embedQuery(q);
  const wordsOnly = searchEvidence(conn, q, 3, type);
  const hybrid = searchEvidence(conn, q, 3, type, v);
  console.log(`\n"${q}" (${type})`);
  console.log("  words only :", wordsOnly.mmelReliefs.map((h) => h.title.slice(0, 45)).join(" | ") || "(nothing)");
  console.log("  hybrid     :", hybrid.mmelReliefs.map((h) => `${h.title.slice(0, 45)} [${h.matched.join("+")}]`).join(" | "));
  const files = hybrid.files.slice(0, 2).map((h) => `${h.id} ${h.title.slice(0, 40)} [${h.matched.join("+")}]`);
  if (files.length) console.log("  files      :", files.join(" | "));
}
const v3 = await embedQuery(String(conn.query("MATCH (t:TechLogEntry {id: 'TL-0003'}) RETURN t.text AS t").rows[0]?.t));
console.log("\nfind_mel_items TL-0003 (hybrid):");
for (const c of findMelItems(conn, { aircraftId: "DG-B738-01", techLogId: "TL-0003" }, 6, v3)) {
  console.log(`  ${c.match.padEnd(5)} ${c.score.toFixed(2)}  ${c.ata.padEnd(12)} ${c.title.slice(0, 50)}  (${c.via})`);
}
