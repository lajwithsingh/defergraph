/**
 * Prove the live follower: start `relate serve --read-only=live` on the
 * working directory store, commit a decision from a separate Node writer,
 * and time how long the follower takes to see it. Cleans up after itself.
 *
 *   npx tsx tools/live-check.ts
 */
import { spawn } from "node:child_process";
import { openStore } from "../src/db.js";
import { DEFAULT_STORE } from "../src/paths.js";
import { relateBin, relateEnv, waitForFollower, followerQuery } from "../src/live.js";

const PORT = 7481;
const follower = spawn(relateBin(), ["serve", "-d", DEFAULT_STORE, "--read-only=live", "--http", String(PORT), "--auth", "none"], {
  stdio: ["ignore", "pipe", "pipe"],
  env: relateEnv(),
});
let log = "";
follower.stdout.on("data", (d) => (log += d));
follower.stderr.on("data", (d) => (log += d));

try {
  await waitForFollower(PORT);
  const before = await followerQuery(PORT, "MATCH (d:Decision {id: 'DEC-LIVE-CHECK'}) RETURN count(d) AS n");
  console.log("follower sees before commit:", before[0]?.n);

  const { conn } = openStore(DEFAULT_STORE);
  const t0 = performance.now();
  conn.query("CREATE (:Decision {id: 'DEC-LIVE-CHECK', verdict: 'GO', summary: 'live follower check', decidedAt: '2026-11-30', decidedBy: 'check'})");

  let seenAfter = -1;
  for (let i = 0; i < 100; i++) {
    const rows = await followerQuery(PORT, "MATCH (d:Decision {id: 'DEC-LIVE-CHECK'}) RETURN count(d) AS n");
    if (Number(rows[0]?.n) === 1) {
      seenAfter = performance.now() - t0;
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  console.log(seenAfter >= 0 ? `follower saw the writer's commit after ${seenAfter.toFixed(0)} ms` : "follower never saw the commit");
  conn.query("MATCH (d:Decision {id: 'DEC-LIVE-CHECK'}) DETACH DELETE d");
} catch (err) {
  console.error((err as Error).message);
  console.error(log);
  process.exitCode = 1;
} finally {
  follower.kill();
}
