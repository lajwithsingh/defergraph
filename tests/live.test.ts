import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openStore, type Connection } from "../src/db.js";
import { evaluateFlight } from "../src/engine.js";
import { followerQuery, relateBin, relateEnv } from "../src/live.js";

import { hasRelate, startLiveFixture } from "./fixtures/relate.js";

const PORT = 7482;
let writer: Connection;
let fixture: ReturnType<typeof startLiveFixture>;

describe.skipIf(!hasRelate())("Relate directory store, live follower and clone", () => {
  beforeAll(async () => {
    fixture = startLiveFixture("defergraph-live-", PORT);
    writer = fixture.writer;
    await fixture.ready;
  }, 60_000);

  afterAll(() => fixture?.close());

  it("a separate relate process follows the writer's commits live", async () => {
    const query = "MATCH (d:Decision {id: 'DEC-LIVE'}) RETURN count(d) AS n";
    expect(Number((await followerQuery(PORT, query))[0]?.n)).toBe(0);
    writer.query("MATCH (f:Flight {id: 'DG101-20261130'}) CREATE (:Decision {id: 'DEC-LIVE', verdict: 'NO_GO', summary: 'live test', decidedAt: '2026-11-29', decidedBy: 'test'})-[:DECIDES]->(f)");
    let seen = 0;
    for (let i = 0; i < 60 && seen === 0; i++) {
      seen = Number((await followerQuery(PORT, query))[0]?.n);
      if (!seen) await new Promise((r) => setTimeout(r, 50));
    }
    expect(seen).toBe(1);
  });

  it("relate clone freezes the store into a .rl file that gives the same verdict", () => {
    const rl = join(fixture.dir, "release.rl");
    execFileSync(relateBin(), ["clone", join(fixture.dir, "store"), rl], { stdio: "ignore", env: relateEnv() });
    const frozen = openStore(rl, { readOnly: true }).conn;
    expect(evaluateFlight(frozen, "DG101-20261130").verdict).toBe(evaluateFlight(writer, "DG101-20261130").verdict);
    const cli = JSON.parse(
      execFileSync(relateBin(), ["-d", rl, "--read-only", "--json", "MATCH (d:Decision {id: 'DEC-LIVE'}) RETURN d.verdict AS v"], {
        encoding: "utf8",
        env: relateEnv(),
      }),
    ) as { data: { v: string }[] };
    expect(cli.data[0]?.v).toBe("NO_GO");
  });
});
