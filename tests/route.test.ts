import { describe, expect, it } from "vitest";
import { parseCsv } from "../src/csv.js";
import { buildGraph, loadDataset, routeChecks, validateDataset, type Dataset } from "../src/dataset.js";
import { applySchema, loadGraph, openStore } from "../src/db.js";
import { evaluateFlight, getRouteView } from "../src/engine.js";
import { DATA_DIR } from "../src/paths.js";
import { checkRoute, distanceNm, pointAlong, type Airport, type EtopsRules } from "../src/route.js";

const fresh = (): Dataset => structuredClone(loadDataset(DATA_DIR));
const airport = (ds: Dataset, icao: string) => ds.airports!.airports.find((a) => a.icao === icao)! as Airport;
const AS_OF = "2026-11-28";

describe("great-circle geometry", () => {
  it("measures San Francisco to Honolulu at about 2,084 nm", () => {
    const ds = fresh();
    const nm = distanceNm(airport(ds, "KSFO"), airport(ds, "PHNL"));
    expect(nm).toBeGreaterThan(2070);
    expect(nm).toBeLessThan(2095);
  });

  it("puts the midpoint the same distance from both ends", () => {
    const a = { lat: 37.6, lon: -122.4 };
    const b = { lat: 21.3, lon: -157.9 };
    const m = pointAlong(a, b, 0.5);
    expect(Math.abs(distanceNm(a, m) - distanceNm(m, b))).toBeLessThan(0.01);
    expect(pointAlong(a, b, 0)).toMatchObject({ lat: expect.closeTo(a.lat, 6), lon: expect.closeTo(a.lon, 6) });
  });

  it("is zero for the same point and handles the antimeridian", () => {
    expect(distanceNm({ lat: 10, lon: 20 }, { lat: 10, lon: 20 })).toBe(0);
    expect(distanceNm({ lat: 0, lon: 179.5 }, { lat: 0, lon: -179.5 })).toBeCloseTo(60.04, 1);
  });
});

describe("ETOPS from real airport data", () => {
  const rules: EtopsRules = {
    thresholdMinutes: 60,
    beyondMinutes: 120,
    maxMinutes: 180,
    oneEngineInopSpeedKt: { B737NG: 400 },
    sampleStepNm: 10,
  };

  it("ships OurAirports data with its source hashes", () => {
    const ds = fresh();
    expect(ds.airports!.airports.length).toBeGreaterThan(2000);
    expect(ds.airports!.source.id).toBe("OURAIRPORTS");
    for (const f of Object.values(ds.airports!.source.files)) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("San Francisco to Honolulu needs ETOPS beyond 120 minutes", () => {
    const ds = fresh();
    const c = checkRoute(airport(ds, "KSFO"), airport(ds, "PHNL"), ds.airports!.airports, "B737NG", rules);
    expect(c.requires).toEqual(["ETOPS", "ETOPS_BEYOND_120"]);
    expect(c.farthest.minutes).toBeGreaterThan(120);
    expect(c.farthest.minutes).toBeLessThan(180);
    expect(c.beyondMax).toBe(false);
    // The farthest point is out over the Pacific, roughly half way.
    expect(c.farthest.alongNm).toBeGreaterThan(c.distanceNm * 0.35);
    expect(c.farthest.alongNm).toBeLessThan(c.distanceNm * 0.65);
  });

  it("San Francisco to Los Angeles stays within 60 minutes", () => {
    const ds = fresh();
    const c = checkRoute(airport(ds, "KSFO"), airport(ds, "KLAX"), ds.airports!.airports, "B737NG", rules);
    expect(c.requires).toEqual([]);
    expect(c.farthest.minutes).toBeLessThan(60);
  });

  it("refuses an aircraft type with no one-engine speed", () => {
    const ds = fresh();
    expect(() => checkRoute(airport(ds, "KSFO"), airport(ds, "KLAX"), ds.airports!.airports, "B777", rules)).toThrow(/B777/);
  });

  it("agrees with every shipped flight plan, so nothing is added silently", () => {
    const ds = fresh();
    const added = validateDataset(ds).filter((i) => i.message.includes("planned without it"));
    expect(added).toEqual([]);
    const dg101 = routeChecks(ds).get("DG101-20261130")!;
    expect(dg101.ok && dg101.check.requires).toEqual(["ETOPS", "ETOPS_BEYOND_120"]);
  });
});

describe("the route in the graph", () => {
  it("links flights to real airports and marks one critical alternate", () => {
    const graph = buildGraph(fresh());
    const departs = graph.edges.find((e) => e.type === "DEPARTS" && e.from.id === "DG101-20261130");
    expect(departs?.to).toEqual({ label: "Airport", id: "KSFO" });
    const alts = graph.edges.filter((e) => e.type === "ENROUTE_ALTERNATE" && e.from.id === "DG101-20261130");
    expect(alts.length).toBeGreaterThan(1);
    expect(alts.filter((e) => e.props.critical === true)).toHaveLength(1);
    const listed = graph.edges.filter((e) => e.type === "LISTED_IN");
    expect(listed.every((e) => e.to.id === "OURAIRPORTS")).toBe(true);
  });

  it("catches a plan that forgot ETOPS, and the dispatch check still applies it", () => {
    const ds = fresh();
    const f = ds.fleet.flights.find((x) => x.id === "DG101-20261130")!;
    f.plannedCapabilities = ["RVSM"];
    const warnings = validateDataset(ds).filter((i) => i.where === "fleet/DG101-20261130").map((i) => i.message);
    expect(warnings.some((m) => m.startsWith("route needs ETOPS_BEYOND_120"))).toBe(true);

    const graph = buildGraph(ds);
    const plans = graph.edges.filter((e) => e.type === "PLANS" && e.from.id === "DG101-20261130");
    expect(plans.find((e) => e.to.id === "ETOPS_BEYOND_120")?.props.source).toBe("route");

    const { conn } = openStore(":memory:");
    applySchema(conn);
    loadGraph(conn, graph);
    const r = evaluateFlight(conn, "DG101-20261130", { asOf: AS_OF });
    expect(r.flight.plannedCapabilities).toContain("ETOPS_BEYOND_120");
    // The ETOPS findings survive the missing flag; without airport data they would vanish.
    const lost = (x: typeof r) => x.findings.filter((f) => f.level === "NO_GO" && f.code === "CAPABILITY_LOST").length;
    expect(lost(r)).toBe(2);
    const blind = structuredClone(ds);
    blind.airports = null;
    const other = openStore(":memory:").conn;
    applySchema(other);
    loadGraph(other, buildGraph(blind));
    expect(lost(evaluateFlight(other, "DG101-20261130", { asOf: AS_OF }))).toBe(0);
    const view = getRouteView(conn, "DG101-20261130")!;
    expect(view.addedByRoute).toEqual(["ETOPS", "ETOPS_BEYOND_120"]);
    expect(view.plain).toMatch(/beyond 120 minutes/);
    expect(view.source?.id).toBe("OURAIRPORTS");
  });

  it("skips a route it cannot check with a warning, and keeps the declared plan", () => {
    const ds = fresh();
    ds.fleet.flights.find((x) => x.id === "DG102-20261130")!.to = "ZZZZ";
    const issues = validateDataset(ds).filter((i) => i.where === "fleet/DG102-20261130");
    expect(issues.some((i) => i.severity === "warning" && i.message.includes("ZZZZ"))).toBe(true);
    const node = buildGraph(ds).nodes.find((n) => n.label === "Flight" && n.id === "DG102-20261130")!;
    expect(node.props.plannedCapabilities).toEqual(["RVSM"]);
    expect(node.props.routeNm).toBeUndefined();
  });

  it("still builds without airport data", () => {
    const ds = fresh();
    ds.airports = null;
    const graph = buildGraph(ds);
    expect(graph.nodes.some((n) => n.label === "Airport")).toBe(false);
    expect(validateDataset(ds).filter((i) => i.severity === "error")).toEqual([]);
  });
});

describe("CSV reader", () => {
  it("handles quotes, doubled quotes, commas and newlines inside a field", () => {
    const rows = parseCsv('id,name,note\r\n1,"Big, ""Main"" Field","line one\nline two"\n2,Plain,\n');
    expect(rows).toEqual([
      { id: "1", name: 'Big, "Main" Field', note: "line one\nline two" },
      { id: "2", name: "Plain", note: "" },
    ]);
  });
});
