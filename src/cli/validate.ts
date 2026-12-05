import { buildGraph, loadDataset, validateDataset } from "../dataset.js";
import { DATA_DIR, MMEL_DIR } from "../paths.js";

try {
  const ds = loadDataset(DATA_DIR, MMEL_DIR);
  const issues = validateDataset(ds);
  for (const i of issues) console.log(`${i.severity.toUpperCase().padEnd(7)} ${i.where}: ${i.message}`);
  const errors = issues.filter((i) => i.severity === "error").length;
  const graph = buildGraph(ds);
  console.log(
    `${ds.types.length} aircraft types, ${graph.nodes.length} nodes, ${graph.edges.length} relationships, ${errors} errors`,
  );
  process.exit(errors ? 1 : 0);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
