import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildInto } from "../../src/build.js";
import { openStore } from "../../src/db.js";
import { relateBin, relateEnv, waitForFollower } from "../../src/live.js";
import { DATA_DIR } from "../../src/paths.js";

export function hasRelate(): boolean {
  try {
    execFileSync(relateBin(), ["--version"], { stdio: "ignore", env: relateEnv() });
    return true;
  } catch {
    return false;
  }
}

export function startLiveFixture(prefix: string, port: number) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const store = join(dir, "store");
  const { conn: writer } = openStore(store);
  buildInto(writer, DATA_DIR, null);
  const follower = spawn(relateBin(), ["serve", "-d", store, "--read-only=live", "--http", String(port), "--auth", "none"], {
    stdio: "ignore",
    env: relateEnv(),
  });
  const ready = Promise.race([
    waitForFollower(port),
    new Promise<never>((_, reject) => follower.once("error", reject)),
  ]);
  return {
    dir, writer, ready,
    close() {
      follower.kill();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows may hold the store files a moment after the follower exits.
      }
    },
  };
}
