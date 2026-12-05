import { describe, expect, it } from "vitest";
import { buildGraph, dueOn, loadDataset, validateDataset, type Dataset } from "../src/dataset.js";
import { MelItemInput } from "../src/model.js";
import { DATA_DIR } from "../src/paths.js";

const fresh = (): Dataset => structuredClone(loadDataset(DATA_DIR));
const errors = (ds: Dataset) => validateDataset(ds).filter((i) => i.severity === "error").map((i) => i.message);

describe("shipped data", () => {
  it("has no validation errors", () => {
    expect(errors(fresh())).toEqual([]);
  });

  it("covers two aircraft types with every MEL item citing a source", () => {
    const ds = fresh();
    expect(ds.types.map((t) => t.aircraftType.id).sort()).toEqual(["A320CEO", "B737NG"]);
    const graph = buildGraph(ds);
    const items = graph.nodes.filter((n) => n.label === "MelItem").map((n) => n.id);
    const cited = new Set(graph.edges.filter((e) => e.type === "CITES").map((e) => e.from.id));
    expect(items.length).toBeGreaterThanOrEqual(25);
    expect(items.every((id) => cited.has(id))).toBe(true);
  });

  it("gives every node a unique id within its label", () => {
    const graph = buildGraph(fresh());
    const keys = graph.nodes.map((n) => `${n.label}:${n.id}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("validation catches bad data", () => {
  it("a dependency cycle", () => {
    const ds = fresh();
    const sys = ds.types[0]!.systems;
    sys.find((s) => s.id === "APU")!.dependsOn = [["APU-GEN"]];
    expect(errors(ds).some((m) => m.startsWith("dependency cycle"))).toBe(true);
  });

  it("a reference to an unknown system", () => {
    const ds = fresh();
    ds.types[0]!.melItems[0]!.requiresOperative = ["NOT-A-SYSTEM"];
    expect(errors(ds)).toContain("requiresOperative references unknown system NOT-A-SYSTEM");
  });

  it("a MEL item governing a function instead of a physical unit", () => {
    const ds = fresh();
    const item = ds.types[0]!.melItems[0]!;
    item.governs = [item.governs[0]!, "PRESSURIZATION"];
    expect(errors(ds).some((m) => m.includes("which is a function"))).toBe(true);
  });

  it("a deferral against a unit its MEL item does not govern", () => {
    const ds = fresh();
    ds.fleet.deferrals[0]!.unit = "IDG-1";
    expect(errors(ds).some((m) => m.includes("is not governed by MEL item"))).toBe(true);
  });

  it("installed counts that do not match the governed units", () => {
    const parsed = MelItemInput.safeParse({
      ata: "21-51-01", title: "x", category: "C", installed: 3, required: 1, governs: ["A", "B"], remarks: "x",
    });
    expect(parsed.success).toBe(false);
  });

  it("a category A item without an interval", () => {
    const parsed = MelItemInput.safeParse({
      ata: "34-45-01", title: "x", category: "A", installed: 1, required: 0, governs: ["A"], remarks: "x",
    });
    expect(parsed.success).toBe(false);
  });
});

describe("repair intervals", () => {
  it("exclude the day of discovery", () => {
    expect(dueOn("2026-11-01", 10)).toBe("2026-11-11");
    expect(dueOn("2026-12-30", 3)).toBe("2027-01-02");
  });
});
