/**
 * Freeze the working store into a single-file dispatch release with
 * `relate clone`: one .rl file per flight decision, with a SHA-256 and a
 * summary, that anyone can open read-only with the relate CLI or the MCP
 * server (DEFERGRAPH_STORE=<file>).
 *
 *   npm run release -- --flight DG101-20261130
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openStore } from "../db.js";
import { evaluateFlight } from "../engine.js";
import { relateBin, relateEnv } from "../live.js";
import { DEFAULT_STORE, RELEASE_DIR } from "../paths.js";
import { verdictLabel } from "../report.js";

const { values } = parseArgs({
  options: { flight: { type: "string" }, store: { type: "string", default: DEFAULT_STORE } },
});
if (!values.flight) {
  console.error("Usage: npm run release -- --flight <flight-id> [--store <dir>]");
  process.exit(2);
}

try {
  mkdirSync(RELEASE_DIR, { recursive: true });
  const out = join(RELEASE_DIR, `${values.flight}.rl`);
  rmSync(out, { force: true });

  // relate clone reads the store at the latest committed LSN and never writes it,
  // so it is safe while the MCP server is writing.
  execFileSync(relateBin(), ["clone", values.store, out], { stdio: "inherit", env: relateEnv() });

  // Verify the frozen file with the relate CLI itself, read-only.
  const check = execFileSync(
    relateBin(),
    [
      "-d", out, "--read-only", "--json",
      "--param", `flight=${values.flight}`,
      "MATCH (f:Flight {id: $flight}) OPTIONAL MATCH (d:Decision)-[:DECIDES]->(f) RETURN f.id AS flight, f.date AS date, collect(d.id + ' ' + d.verdict) AS decisions",
    ],
    { encoding: "utf8", env: relateEnv() },
  );

  // The same dispatch check, run against the frozen file.
  const { conn } = openStore(out, { readOnly: true });
  const report = evaluateFlight(conn, values.flight);
  const sha256 = createHash("sha256").update(readFileSync(out)).digest("hex");
  const manifest = {
    file: out,
    sha256,
    flight: values.flight,
    frozenAt: new Date().toISOString(),
    verdict: report.verdict,
    noGoReasons: report.findings.filter((f) => f.level === "NO_GO").map((f) => f.code),
    holdReasons: report.findings.filter((f) => f.level === "HOLD").map((f) => f.code),
    relateCheck: JSON.parse(check),
  };
  writeFileSync(`${out}.json`, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Release ${out}`);
  console.log(`  sha256  ${sha256}`);
  console.log(`  verdict ${verdictLabel(report.verdict)} (${[...manifest.noGoReasons, ...manifest.holdReasons].join(", ") || "no blocking findings"})`);
  console.log(`  open it: relate -d "${out}" --read-only "MATCH (d:Decision) RETURN d.id, d.verdict, d.summary"`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
