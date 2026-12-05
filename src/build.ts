import { buildGraph, loadDataset, validateDataset, type Issue } from "./dataset.js";
import { applySchema, loadGraph, type Connection } from "./db.js";

export class DataValidationError extends Error {
  constructor(public readonly issues: Issue[]) {
    super(`Data validation failed:\n${issues.map((i) => `  ${i.where}: ${i.message}`).join("\n")}`);
  }
}

/** Validate the data, apply the schema and load everything into `conn`. */
export function buildInto(conn: Connection, dataDir: string, mmelDir: string | null = null) {
  const dataset = loadDataset(dataDir, mmelDir);
  const issues = validateDataset(dataset);
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length) throw new DataValidationError(errors);
  const statements = applySchema(conn);
  const stats = loadGraph(conn, buildGraph(dataset));
  return { statements, stats, dataset, warnings: issues.filter((i) => i.severity === "warning") };
}
