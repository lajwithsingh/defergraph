import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ROOT } from "../src/paths.js";
import { auraGraphs, decisionPacket, sliceQuery } from "../src/aura.js";
import { openStore } from "../src/db.js";

describe("Aura transfer boundaries", () => {
  it.each(["seed", "pull", "push-decision"])("skips %s without credentials before touching a store", (action) => {
    const proc = spawnSync(process.execPath, ["--import", "tsx", "src/cli/aura.ts", action], {
      cwd: ROOT, encoding: "utf8", env: { ...process.env, NEO4J_URI: "", NEO4J_USERNAME: "", NEO4J_PASSWORD: "", RELATE_BIN: "missing-relate-test" },
    });
    expect(proc.status, proc.stderr).toBe(0);
    expect(proc.stdout).toContain("Aura skipped");
  });
  it("keeps maintenance events and other types out of the shared reference", () => {
    const { reference, local } = auraGraphs("B737NG", false);
    expect(reference.nodes.filter(n => n.label === "AircraftType").map(n => n.id)).toEqual(["B737NG"]);
    expect(reference.nodes.some(n => n.label === "Deferral" || n.label === "Flight")).toBe(false);
    expect(local.nodes.some(n => n.id === "DG101-20261130")).toBe(true);
    expect(local.nodes.some(n => n.id === "DG402-20261129")).toBe(false);
    expect(sliceQuery("B737NG")).toContain("r.dgB737");
  });
  it("exports only the selected decision and resolvable citation paths, with a repeatable key", () => {
    const { conn } = openStore(":memory:");
    conn.query("CREATE (d:Decision {id:'DEC-0001', summary:'Example decision', verdict:'NO_GO', decidedAt:'2026-11-29', decidedBy:'demo'})-[:DECIDES]->(:Flight {id:'F'}), (d)-[:CITES]->(:Relief {id:'R'}), (:Deferral {id:'private'})");
    const data = decisionPacket(conn, "DEC-0001");
    expect(data.citedPaths).toEqual([JSON.stringify(["DEC-0001", "CITES", "R"])]);
    expect(JSON.stringify(data)).not.toContain("private");
    expect(decisionPacket(conn, "DEC-0001").id).toBe(data.id);
    expect(() => decisionPacket(conn, "DEC-0002")).toThrow();
  });
});
