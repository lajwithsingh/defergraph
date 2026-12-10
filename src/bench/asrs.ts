import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../paths.js";
import { buildBenchStore, runEngine, runPerItem, type DispatchCase } from "./methods.js";
import type { ScenarioResult } from "./types.js";

const dir = join(ROOT, "bench", "holdout-asrs");
const input = readFileSync(join(dir, "cases.json"), "utf8").replace(/\r\n/g, "\n");
const hash = createHash("sha256").update(input).digest("hex");
if (readFileSync(join(dir, "FROZEN.sha256"), "utf8").split(/\s+/)[0] !== hash) {
  throw new Error("ASRS cases differ from the frozen labels");
}

interface Case {
  acn: number;
  aircraft: string;
  outcome: string;
  expected: "NO_GO";
  unsupported?: string;
  replay?: Pick<DispatchCase, "capabilities" | "deferrals">;
}
const corpus: { cases: Case[]; skipped: unknown[] } = JSON.parse(input);
const conn = buildBenchStore();
function outcome(r: ScenarioResult) {
  const classification = r.answer === "ERROR" ? "error" : r.answer === "GO" ? "miss" : "flag";
  return { verdict: r.answer, classification, reason: r.reason };
}
const results = corpus.cases.map(c => {
  if (!c.replay) return { acn: c.acn, unsupported: c.unsupported };
  const scenario: DispatchCase = {
    ...c.replay, id: String(c.acn), typeId: c.aircraft.startsWith("B737") ? "B737NG" : "A320CEO",
    asOf: "2000-01-01", expected: { verdict: c.expected, why: c.outcome },
  };
  return { acn: c.acn, engine: outcome(runEngine(conn, scenario)), perItem: outcome(runPerItem(conn, scenario)) };
});
function count(method: "engine" | "perItem") {
  const values = results.map(r => r[method]?.classification);
  return { flags: values.filter(v => v === "flag").length, misses: values.filter(v => v === "miss").length,
    errors: values.filter(v => v === "error").length };
}
const summary = { reviewed: results.length + corpus.skipped.length, skipped: corpus.skipped.length,
  labelled: results.length, unsupported: results.filter(r => r.unsupported).length,
  replayed: results.filter(r => r.engine).length, engine: count("engine"), perItem: count("perItem") };
writeFileSync(join(dir, "results.json"), JSON.stringify({ hash, summary, results }, null, 2) + "\n");
console.log(summary);
