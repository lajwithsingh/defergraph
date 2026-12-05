import { existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { buildInto } from "../src/build.js";
import { openStore, type Connection } from "../src/db.js";
import { addEmbeddings, embedQuery, modelAvailable } from "../src/embeddings.js";
import { findMelItems, searchEvidence } from "../src/engine.js";
import { createServer } from "../src/mcp/server.js";
import { DATA_DIR, MMEL_DIR, ROOT } from "../src/paths.js";

/** Needs the local model (downloaded by the first `npm run build:graph`) and the MMEL data. */
const READY = modelAvailable() && existsSync(join(MMEL_DIR, "b737ng.json"));
let conn: Connection;

describe.skipIf(!READY)("hybrid search (words + meaning)", () => {
  beforeAll(async () => {
    conn = openStore(":memory:").conn;
    buildInto(conn, DATA_DIR, MMEL_DIR);
    await addEmbeddings(conn);
  }, 300_000);

  it("finds the APU item for a paraphrase that never says APU", async () => {
    const v = await embedQuery("auxiliary engine in the tail will not start");
    const hybrid = searchEvidence(conn, "auxiliary engine in the tail will not start", 3, "B737NG", v);
    expect(hybrid.mmelReliefs[0]?.id).toMatch(/^B737NG\/49-01\//);
    expect(hybrid.mmelReliefs[0]?.matched).toEqual(expect.arrayContaining(["meaning"]));
  });

  it("finds an item word search misses entirely", async () => {
    const q = "cabin cooling unit keeps tripping off";
    const v = await embedQuery(q);
    const wordsOnly = searchEvidence(conn, q, 3, "A320CEO").mmelReliefs.map((h) => h.title);
    const hybrid = searchEvidence(conn, q, 3, "A320CEO", v).mmelReliefs.map((h) => h.title);
    expect(wordsOnly.join(" ")).not.toContain("Cabin Fans");
    expect(hybrid.join(" ")).toContain("Cabin Fans");
  });

  it("maps the GEN 1 DRIVE write-up to generator items, exact match first", async () => {
    const text = String(conn.query("MATCH (t:TechLogEntry {id: 'TL-0003'}) RETURN t.text AS t").rows[0]?.t);
    const candidates = findMelItems(conn, { aircraftId: "DG-B738-01", techLogId: "TL-0003" }, 6, await embedQuery(text));
    expect(candidates[0]).toMatchObject({ ata: "24-01-02", match: "exact" });
    const related = candidates.filter((c) => c.match === "text");
    expect(related.slice(0, 3).every((c) => /Generator/i.test(c.title))).toBe(true);
    expect(candidates.map((c) => c.title).join(" ")).not.toMatch(/Engine Start Lever Fire/);
  });

  it("the MCP search tool reports how each hit matched", async () => {
    const server = createServer(conn, { root: ROOT, today: () => "2026-11-29", embed: (t) => embedQuery(t) });
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(c);
    const res = (await client.callTool({ name: "search", arguments: { query: "voice note about the generator", aircraftType: "B737NG" } })) as {
      content: { text: string }[];
    };
    const hits = JSON.parse(res.content[0]!.text) as { files: { id: string; matched: string[] }[] };
    expect(hits.files.find((h) => h.id === "AST-0007")?.matched).toContain("meaning");
    await client.close();
  });
});
