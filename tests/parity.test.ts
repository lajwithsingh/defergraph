/**
 * The live follower (`relate serve --read-only=live`) must see exactly what
 * the writer sees: the same node counts per label and the same status for
 * every deferral, including after a new commit.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection } from "../src/db.js";
import { commitDeferral } from "../src/engine.js";
import { followerQuery } from "../src/live.js";

import { hasRelate, startLiveFixture } from "./fixtures/relate.js";

const PORT = 7484;
const COUNTS = "MATCH (n) UNWIND labels(n) AS label RETURN label, count(*) AS n ORDER BY label";
const DEFERRALS = "MATCH (d:Deferral) RETURN d.id AS id, d.status AS status ORDER BY id";
let writer: Connection;
let fixture: ReturnType<typeof startLiveFixture>;

/** Numbers come back as bigint from the writer and as JSON numbers from the follower: compare them as numbers. */
const normal = (rows: Record<string, unknown>[]) =>
  rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "string" || v === null ? v : Number(v)])));

/** Poll the follower until it matches the writer (it tails the WAL, so a commit takes a moment). */
async function followerMatches(statement: string) {
  const want = normal(writer.query(statement).rows);
  let got: Record<string, unknown>[] = [];
  for (let i = 0; i < 60; i++) {
    got = normal(await followerQuery(PORT, statement));
    if (JSON.stringify(got) === JSON.stringify(want)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return { want, got };
}

describe.skipIf(!hasRelate())("writer and live follower parity", () => {
  beforeAll(async () => {
    fixture = startLiveFixture("defergraph-parity-", PORT);
    writer = fixture.writer;
    await fixture.ready;
  }, 60_000);

  afterAll(() => fixture?.close());

  it("sees the same node count for every label", async () => {
    const { want, got } = await followerMatches(COUNTS);
    expect(want.length).toBeGreaterThan(5);
    expect(got).toEqual(want);
  });

  it("sees the same status for every deferral", async () => {
    const { want, got } = await followerMatches(DEFERRALS);
    expect(want.length).toBeGreaterThanOrEqual(4);
    expect(got).toEqual(want);
  });

  it("stays in step after a new deferral is committed", async () => {
    const id = commitDeferral(writer, "DG-B738-02", { melAta: "49-01", unit: "APU", discoveredOn: "2026-11-29" });
    const deferrals = await followerMatches(DEFERRALS);
    expect(deferrals.got.some((r) => r.id === id && r.status === "OPEN")).toBe(true);
    expect(deferrals.got).toEqual(deferrals.want);
    const counts = await followerMatches(COUNTS);
    expect(counts.got).toEqual(counts.want);
  });
});
