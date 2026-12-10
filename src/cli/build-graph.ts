import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { buildInto } from "../build.js";
import { openStore } from "../db.js";
import { addEmbeddings } from "../embeddings.js";
import { DATA_DIR, DEFAULT_STORE, MMEL_DIR } from "../paths.js";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: DEFAULT_STORE },
    "no-embeddings": { type: "boolean", default: false },
    "no-mmel": { type: "boolean", default: false },
  },
});
const out = values.out;

try {
  // Start from an empty store on every build so deleted data never lingers.
  rmSync(out, { recursive: true, force: true });
  mkdirSync(dirname(out), { recursive: true });
  const { db, conn } = openStore(out);
  const started = performance.now();
  const { statements, stats, warnings } = buildInto(conn, DATA_DIR, values["no-mmel"] ? null : MMEL_DIR);
  for (const w of warnings) console.log(`WARNING ${w.where}: ${w.message}`);
  console.log(`Schema: ${statements} statements applied`);
  console.log(
    `Loaded ${stats.nodes} nodes and ${stats.relationships} relationships in ${(performance.now() - started).toFixed(0)} ms`,
  );
  if (!values["no-embeddings"]) {
    // The first build downloads the 23 MB embedding model into build/models; later builds are offline.
    try {
      const e = await addEmbeddings(conn);
      console.log(`Embeddings: ${e.embedded} vectors (${e.fromCache} cached, ${e.newlyComputed} computed) in ${e.ms} ms`);
    } catch (err) {
      // Meaning search is an extra: without the model (offline, first run) the graph and keyword search still work.
      console.log(`WARNING embeddings skipped (${(err as Error).message.split("\n")[0]}); search uses keywords only. Re-run when online to add them.`);
    }
  }
  db.checkpoint();
  console.log(`Store: ${out}`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
