/**
 * Freeze the working store into a single-file dispatch release with
 * `relate clone`: one .rl file per flight decision, with a SHA-256 and a
 * summary, that anyone can open read-only with the relate CLI or the MCP
 * server (DEFERGRAPH_STORE=<file>).
 *
 *   npm run release -- --flight DG101-20261130 --as-of 2026-11-29
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { openStore } from "../db.js";
import { evaluateFlight } from "../engine.js";
import { relateBin, relateEnv } from "../live.js";
import { DEFAULT_STORE, RELEASE_DIR } from "../paths.js";
import { verdictLabel } from "../report.js";

const { values } = parseArgs({
  options: { flight: { type: "string" }, store: { type: "string", default: DEFAULT_STORE }, "as-of": { type: "string" } },
});
if (!values.flight || !/^[\w-]+$/.test(values.flight)) {
  console.error("Usage: npm run release -- --flight <flight-id> [--store <dir>] [--as-of YYYY-MM-DD]");
  process.exit(2);
}
const asOf = values["as-of"];
if (asOf !== undefined && !z.iso.date().safeParse(asOf).success) {
  console.error("--as-of must be a valid YYYY-MM-DD date");
  process.exit(2);
}

let staging: string | undefined;
try {
  mkdirSync(RELEASE_DIR, { recursive: true });
  const out = join(RELEASE_DIR, `${values.flight}.rl`);
  staging = mkdtempSync(join(RELEASE_DIR, ".release-"));
  const snapshot = join(staging, basename(out));

  // relate clone reads the store at the latest committed LSN and never writes it,
  // so it is safe while the MCP server is writing.
  execFileSync(relateBin(), ["clone", values.store, snapshot], { stdio: "inherit", env: relateEnv() });

  // Verify the frozen file with the relate CLI itself, read-only.
  const check = execFileSync(
    relateBin(),
    [
      "-d", snapshot, "--read-only", "--json",
      "--param", `flight=${values.flight}`,
      "MATCH (f:Flight {id: $flight}) OPTIONAL MATCH (d:Decision)-[:DECIDES]->(f) RETURN f.id AS flight, f.date AS date, collect(d.id + ' ' + d.verdict) AS decisions",
    ],
    { encoding: "utf8", env: relateEnv() },
  );

  // The same dispatch check, run against the frozen file.
  const { conn } = openStore(snapshot, { readOnly: true });
  const report = evaluateFlight(conn, values.flight, asOf ? { asOf } : {});
  const sha256 = createHash("sha256").update(readFileSync(snapshot)).digest("hex");
  const manifest = {
    file: basename(out),
    sha256,
    flight: values.flight,
    asOf: asOf ?? report.asOf,
    evaluatedOn: report.asOf,
    frozenAt: new Date().toISOString(),
    verdict: report.verdict,
    noGoReasons: report.findings.filter((f) => f.level === "NO_GO").map((f) => f.code),
    holdReasons: report.findings.filter((f) => f.level === "HOLD").map((f) => f.code),
    relateCheck: JSON.parse(check),
  };
  writeFileSync(`${snapshot}.json`, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(snapshot, out);
  renameSync(`${snapshot}.json`, `${out}.json`);
  console.log(`Release ${out}`);
  console.log(`  sha256  ${sha256}`);
  console.log(`  verdict ${verdictLabel(report.verdict)} (${[...manifest.noGoReasons, ...manifest.holdReasons].join(", ") || "no blocking findings"})`);
  console.log(`  open it: relate -d "${out}" --read-only "MATCH (f:Flight {id: '${values.flight}'}) RETURN f.id, f.from, f.to"`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  if (staging) rmSync(staging, { recursive: true, force: true });
}
