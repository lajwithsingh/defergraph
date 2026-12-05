import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildLinks, explainMentions, extractMentions, tokens } from "../src/links.js";
import { loadMmel } from "../src/mmel.js";
import { MMEL_DIR } from "../src/paths.js";

describe("phrase extraction", () => {
  it("pulls the equipment out of a lettered condition", () => {
    const m = extractMentions("(M) May be inoperative provided: a) Valve is secured closed, and b) Standby pump operates normally.");
    expect(m).toEqual([{ kind: "REQUIRES", phrase: "Standby pump", scope: "some" }]);
  });

  it("records both/all as scope all and strips leading words", () => {
    const m = extractMentions("May be inoperative provided both cooling fans operate normally.");
    expect(m[0]).toMatchObject({ phrase: "cooling fans", scope: "all" });
  });

  it("recognises considered-inoperative references", () => {
    const m = extractMentions("May be inoperative provided associated heater is considered inoperative.");
    expect(m).toEqual([{ kind: "CONSIDERS_INOP", phrase: "heater", scope: "some" }]);
  });

  it("drops fragments that name nothing", () => {
    expect(extractMentions("May be inoperative provided position controls that operate normally.")).toEqual([]);
  });

  it("normalises plurals and ignores filler words", () => {
    expect(tokens("Both Engine Driven Generators")).toEqual(["engine", "driven", "generator"]);
  });
});

const HAS_MMEL = existsSync(join(MMEL_DIR, "b737ng.json")) && existsSync(join(MMEL_DIR, "a320ceo.json"));

describe.skipIf(!HAS_MMEL)("linking the real MMELs", () => {
  const linksFor = (type: string) => buildLinks(loadMmel(MMEL_DIR, type)!).links;

  it("rediscovers the curated generator rule in both documents", () => {
    const b737 = linksFor("B737NG").find((l) => l.fromItem === "24-01-02" && l.kind === "REQUIRES");
    expect(b737).toMatchObject({ toItem: "24-02" });
    expect(b737!.confidence).toBeGreaterThanOrEqual(0.85);
    const a320 = linksFor("A320CEO").find((l) => l.fromItem === "24-20-01" && l.toItem === "24-20-02");
    expect(a320!.confidence).toBeGreaterThanOrEqual(0.85);
  });

  it("resolves an acronym to the equipment, not to a similarly named item", () => {
    const apu = linksFor("B737NG").find((l) => l.fromItem === "49-13" && l.phrase === "APU");
    expect(apu?.toItem).toBe("49-01");
  });

  it("does not link a pump phrase to the pump LOW light", () => {
    const wrong = linksFor("B737NG").filter((l) => /pumps?$/i.test(l.phrase) && l.toItem === "29-05");
    expect(wrong).toEqual([]);
  });

  it("never links an item to itself", () => {
    for (const t of ["B737NG", "A320CEO"]) expect(linksFor(t).filter((l) => l.fromItem === l.toItem)).toEqual([]);
  });
});

describe.skipIf(!HAS_MMEL)("explaining every mention", () => {
  const types = ["B737NG", "A320CEO"];

  it("agrees with buildLinks for both types", () => {
    for (const t of types) {
      const m = loadMmel(MMEL_DIR, t)!;
      const records = explainMentions(m);
      const { links, mentions, unresolved } = buildLinks(m);
      expect(records.filter((r) => r.linked).length).toBe(links.length);
      expect(records.length).toBe(mentions);
      expect(records.filter((r) => !r.best).length).toBe(unresolved);
    }
  });

  it("reads 1,055 equipment mentions and links 536", () => {
    const all = types.flatMap((t) => explainMentions(loadMmel(MMEL_DIR, t)!));
    expect(all.length).toBe(1055);
    expect(all.filter((r) => r.linked).length).toBe(536);
  });

  it("keeps the condition sentence each phrase came from", () => {
    for (const r of explainMentions(loadMmel(MMEL_DIR, "B737NG")!)) {
      expect(r.context.length).toBeGreaterThan(0);
      expect(r.context.length).toBeLessThanOrEqual(300);
      expect(r.typeId).toBe("B737NG");
      if (r.linked) expect(r.best).not.toBeNull();
    }
  });
});
