/** Replay the submitted DG101 scenario offline from the shipped Relate graph. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { openStore } from "../src/db.js";
import { evaluateFlight } from "../src/engine.js";
import { RELEASE_DIR } from "../src/paths.js";
import { compareRecovery, previewRecovery, traceRecoverySwap } from "../src/recovery.js";

const flightId = "DG101-20261130";
const asOf = "2026-11-29";
const file = `${flightId}.rl`;
const original = join(RELEASE_DIR, file);
const manifest = z.object({
  file: z.literal(file),
  flight: z.literal(flightId),
  asOf: z.literal(asOf),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  verdict: z.literal("NO_GO"),
});
const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

function replay(path: string) {
  const { conn } = openStore(path);
  const route = conn.query(
    `MATCH (f:Flight {id: $flightId})-[:DEPARTS]->(a:Airport)
     RETURN a.id AS origin, f.to AS destination`, { flightId },
  ).rows[0];
  assert.equal(route?.origin, "KSFO");
  assert.equal(route?.destination, "PHNL");

  const comparison = compareRecovery(conn, flightId, asOf);
  const swap = comparison.plans.find((plan) => plan.id === comparison.recommendations.flight);
  const repairs = comparison.plans.find((plan) => plan.id === comparison.recommendations.schedule);
  assert.equal(comparison.baseline.length, 7);
  assert.equal(swap?.id, "swap:DG-B738-03");
  assert.equal(repairs?.id, "repair:DEF-0001,DEF-0002,TL-0003");
  assert.equal(swap.counts.GO, 3);
  assert.deepEqual(swap.newlyBlocked, ["DG133-20261130", "DG134-20261130", "DG135-20261201", "DG136-20261201"]);
  assert.equal(repairs.counts.GO, 7);
  assert.deepEqual(repairs.newlyBlocked, []);
  const affected = swap.flights.find((flight) => flight.id === swap.newlyBlocked[0]);
  const blocker = affected?.blockers.find((finding) => finding.code === "OPEN_WRITE_UP" && finding.evidence.includes("TL-0003"));
  assert(blocker, "Expected DG133 to inherit the generator write-up after the proposed swap");
  const trace = traceRecoverySwap(conn, flightId, swap.id, asOf, "GEN 1 DRIVE");
  const writeUp = trace.writeUps.find((item) => item.id === "TL-0003");
  assert(writeUp?.matched.includes("words"), "Expected the write-up to match the bundled keyword search");
  assert(writeUp.evidence.some((file) => file.assetId === "AST-0008"), "Expected the write-up to link to the cockpit photo");
  assert.deepEqual(writeUp.impacts.map((item) => item.flightId), swap.newlyBlocked);
  assert(trace.rotations.some((rotation) => rotation.links.some((link) => link.from === "DG133-20261130" && link.to === "DG134-20261130")));

  const noPumpRepair = previewRecovery(conn, flightId, "repair:DEF-0001,TL-0003", asOf);
  const stillBlocked = noPumpRepair.flights.filter((flight) => flight.verdict === "NO_GO").map((flight) => flight.number);
  assert.deepEqual(stillBlocked, ["DG103", "DG106"]);
  for (const scheduled of comparison.baseline) {
    const after = evaluateFlight(conn, scheduled.id, { asOf });
    assert.equal(after.aircraftId, scheduled.aircraftId, `Changed aircraft assignment for ${scheduled.number}`);
    assert.equal(after.verdict, scheduled.verdict, `Changed baseline verdict for ${scheduled.number}`);
  }
  assert.equal(evaluateFlight(conn, flightId, { asOf }).verdict, "NO_GO");

  console.log(`${flightId} · KSFO → PHNL · simulated as of ${asOf}`);
  console.log(`Tail swap: ${swap.counts.GO}/7 can go; ${swap.newlyBlocked.length} newly blocked.`);
  console.log(`Three repairs: ${repairs.counts.GO}/7 can go. Without the fuel-pump repair, ${stillBlocked.join(" and ")} remain blocked.`);
  console.log(`Trace DG133 to ${blocker.evidence.join(", ")} (${blocker.code}).`);
  console.log(`Search found ${writeUp.id}. Its cockpit photo and graph paths explain ${writeUp.impacts.length} newly blocked flights.`);
  console.log("Rollback verified: all seven baseline assignments and verdicts match; DG101 is still NO-GO.");
}

try {
  const release = manifest.parse(JSON.parse(readFileSync(`${original}.json`, "utf8")));
  assert.equal(digest(original), release.sha256, "Download does not match the release SHA-256");
  const directory = mkdtempSync(join(tmpdir(), "defergraph-judge-"));
  try {
    const workingCopy = join(directory, file);
    copyFileSync(original, workingCopy);
    replay(workingCopy);
    assert.equal(digest(original), release.sha256, "Original release changed during replay");
    console.log(`Release SHA-256 verified: ${release.sha256}`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
