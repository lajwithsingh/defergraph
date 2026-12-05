import { parseArgs } from "node:util";
import { openStore } from "../db.js";
import { getEvidence, searchEvidence } from "../engine.js";
import { DEFAULT_STORE } from "../paths.js";

const usage = [
  "Usage: npm run evidence -- <DEF-0001 | TL-0003 | flight-id | aircraft-id> [--json]",
  "       npm run evidence -- --search \"apu fault\" [--json]",
].join("\n");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    search: { type: "string" },
    store: { type: "string", default: DEFAULT_STORE },
    json: { type: "boolean", default: false },
  },
});

try {
  const { conn } = openStore(values.store, { readOnly: true });
  if (values.search) {
    const hits = searchEvidence(conn, values.search);
    if (values.json) console.log(JSON.stringify(hits, null, 2));
    else {
      for (const [group, list] of Object.entries(hits)) {
        console.log(group);
        for (const h of list) console.log('  ' + h.score.toFixed(2).padStart(6) + '  ' + h.id.padEnd(22) + ' ' + h.title.slice(0, 70));
      }
    }
  } else if (positionals[0]) {
    const items = getEvidence(conn, positionals[0]);
    if (values.json) console.log(JSON.stringify(items, null, 2));
    else {
      console.log(`${items.length} files connected to ${positionals[0]}\n`);
      for (const e of items) {
        console.log(`${e.kind.padEnd(9)} ${e.title}`);
        console.log(`          ${e.path}`);
        console.log(`          via ${e.via.join(" -> ")}`);
      }
    }
  } else {
    console.error(usage);
    process.exit(2);
  }
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
