/**
 * The ways DispatchBench answers a scenario:
 *
 *   per-item   each deferral rehearsed alone; GO if every one is GO. This is how a
 *              one-item MEL lookup works: it cannot see combinations.
 *   engine     every deferral together, through the full DeferGraph rule set.
 *   llm        a model with no tools: the scenario facts and the full remarks of
 *              every relief of each involved MEL item (the text the engine read).
 *   llm+graph  the same prompt, plus DeferGraph's read-only tools on the bench store.
 *
 * Deterministic methods run inside a Relate transaction that is rolled back.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { callTool, defaultContext, TOOLS, type ToolContext } from "../agent/tools.js";
import { createLlm, LlmError, type ChatMessage, type LlmClient } from "../llm/index.js";
import { buildInto } from "../build.js";
import { rowText as str, openStore, rehearse, type Connection } from "../db.js";
import { DispatchError, evaluateDispatch, stageDeferral, VERDICT_SEVERITY, type DispatchReport } from "../engine.js";
import { DATA_DIR, MMEL_DIR, ROOT } from "../paths.js";
import { score, Scenario, type Answer, type ScenarioResult } from "./types.js";

/** Clean bench aircraft, certified for every capability, never added to data/fleet.json. */
export const BENCH_AIRCRAFT: Record<Scenario["typeId"], { id: string; model: string }> = {
  B737NG: { id: "BENCH-B738", model: "737-800" },
  A320CEO: { id: "BENCH-A320", model: "A320-200" },
};

export const DETERMINISTIC = ["per-item", "engine"] as const;
export const LLM_METHODS = ["llm", "llm+graph"] as const;
export type Method = (typeof DETERMINISTIC)[number] | (typeof LLM_METHODS)[number];


export function loadScenarios(dir: string): Scenario[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^BN-\d{3}\.json$/.test(f))
    .sort()
    .map((f) => {
      const parsed = Scenario.safeParse(JSON.parse(readFileSync(join(dir, f), "utf8")));
      if (!parsed.success) throw new Error(`${f}: ${parsed.error.message}`);
      if (`${parsed.data.id}.json` !== f) throw new Error(`${f}: id ${parsed.data.id} does not match the file name`);
      return parsed.data;
    });
}

/** In-memory store with the full dataset and MMEL, plus the two clean bench aircraft. */
export function buildBenchStore(): Connection {
  if (!existsSync(join(MMEL_DIR, "b737ng.json")) || !existsSync(join(MMEL_DIR, "a320ceo.json"))) {
    throw new Error("DispatchBench needs the full MMEL: sources/extracted/ is missing. Run npm run mmel first.");
  }
  const conn = openStore(":memory:").conn;
  buildInto(conn, DATA_DIR, MMEL_DIR);
  for (const [typeId, a] of Object.entries(BENCH_AIRCRAFT)) {
    conn.query(
      `MATCH (t:AircraftType {id: $type})
       CREATE (a:Aircraft {id: $id, typeId: $type, model: $model})-[:OF_TYPE]->(t)
       WITH a MATCH (c:Capability) CREATE (a)-[:CERTIFIED_FOR]->(c)`,
      { type: typeId, id: a.id, model: a.model },
    );
  }
  return conn;
}

/** A scenario deferral without a unit means the item's first unit, as it is named in the graph. */
function unitFor(conn: Connection, typeId: string, melAta: string, unit?: string): string | undefined {
  if (unit) return unit;
  const row = conn.query(`MATCH (:MelItem {id: $id})-[:GOVERNS]->(s:System) RETURN s.code AS code ORDER BY code LIMIT 1`, {
    id: `${typeId}/${melAta}`,
  }).rows[0];
  return row ? str(row.code) : undefined;
}

export type DispatchCase = Pick<Scenario, "id" | "typeId" | "deferrals" | "capabilities" | "asOf" | "expected">;

function check(conn: Connection, s: DispatchCase, deferrals: Scenario["deferrals"]): DispatchReport {
  const aircraft = BENCH_AIRCRAFT[s.typeId].id;
  return rehearse(conn, () => {
    deferrals.forEach((d, i) =>
      stageDeferral(conn, aircraft, s.typeId, `DEF-BENCH-${i + 1}`, {
        melAta: d.melAta,
        unit: unitFor(conn, s.typeId, d.melAta, d.unit),
        discoveredOn: d.discoveredOn ?? s.asOf,
      }),
    );
    return evaluateDispatch(conn, aircraft, { asOf: s.asOf, plannedCapabilities: s.capabilities });
  });
}

const blocking = (r: DispatchReport) =>
  r.findings
    .filter((f) => f.level === "NO_GO" || f.level === "HOLD")
    .map((f) => `${f.level}:${f.code}`)
    .join(", ");

function result(s: DispatchCase, answer: Answer | "ERROR", reason: string, ms: number, extra: Partial<ScenarioResult> = {}): ScenarioResult {
  return { id: s.id, expected: s.expected.verdict, answer, reason, ...score(s.expected.verdict, answer), ms, ...extra };
}

function timed<T>(fn: () => T): [T, number] {
  const t = performance.now();
  const out = fn();
  return [out, Math.round(performance.now() - t)];
}

export function runEngine(conn: Connection, s: DispatchCase): ScenarioResult {
  try {
    const [r, ms] = timed(() => check(conn, s, s.deferrals));
    return result(s, r.verdict, blocking(r) || "every rule passes", ms);
  } catch (err) {
    if (err instanceof DispatchError) return result(s, "ERROR", err.message, 0);
    throw err;
  }
}

export function runPerItem(conn: Connection, s: DispatchCase): ScenarioResult {
  const t = performance.now();
  let worst: Answer = "GO";
  const reasons: string[] = [];
  try {
    for (const d of s.deferrals) {
      const r = check(conn, s, [d]);
      if (VERDICT_SEVERITY[r.verdict] > VERDICT_SEVERITY[worst]) worst = r.verdict;
      if (r.verdict !== "GO") reasons.push(`${d.melAta}: ${blocking(r)}`);
    }
  } catch (err) {
    if (err instanceof DispatchError) return result(s, "ERROR", err.message, 0);
    throw err;
  }
  return result(s, worst, reasons.join("; ") || "each item is allowed on its own", Math.round(performance.now() - t));
}

// ---------- Claude ----------

/** Model override for the bench only; otherwise LLM_MODEL, then the provider default. */
export const BENCH_MODEL = process.env.BENCH_MODEL || undefined;

const AnswerJson = z.object({ verdict: z.enum(["GO", "NO_GO"]), reason: z.string() });

/** Models rarely return bare JSON; take the first balanced object in the text. */
export function parseAnswer(text: string): z.infer<typeof AnswerJson> | undefined {
  for (let i = text.indexOf("{"); i !== -1; i = text.indexOf("{", i + 1)) {
    let depth = 0;
    let inString = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (ch === "\\") j++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        try {
          const parsed = AnswerJson.safeParse(JSON.parse(text.slice(i, j + 1)));
          if (parsed.success) return parsed.data;
        } catch {
          /* try the next opening brace */
        }
        break;
      }
    }
  }
  return undefined;
}

const BENCH_SYSTEM = `You are a dispatch engineer checking whether an aircraft may be released for a flight under its Master Minimum Equipment List (MMEL). You are given the deferred items and the full MMEL text for each of them. Judge from that text: every relief condition, every "Except for" limit, every repair interval, and how the deferred items affect each other. Answer GO only if every deferred item's relief is valid for this flight with all the others deferred at the same time. Reply with JSON only: {"verdict": "GO" | "NO_GO", "reason": "..."}.`;

/** The scenario facts and the remarks of every relief of each involved item, with pages. */
export function benchPrompt(conn: Connection, s: Scenario): string {
  const lines = [
    `Aircraft type: ${s.typeId}. Check date: ${s.asOf}.`,
    `The flight needs: ${s.capabilities.length ? s.capabilities.join(", ") : "a standard flight, no special capabilities"}.`,
    "",
    "Deferred items (all open at the same time):",
  ];
  for (const d of s.deferrals) {
    const item = conn.query(`MATCH (m:MelItem {id: $id}) RETURN m.title AS title, m.category AS category`, { id: `${s.typeId}/${d.melAta}` })
      .rows[0];
    lines.push(`- ${d.melAta} ${str(item?.title)}${d.unit ? `, unit ${d.unit}` : ""}, discovered ${d.discoveredOn ?? s.asOf}`);
  }
  lines.push("", "MMEL text for each deferred item:");
  for (const ata of [...new Set(s.deferrals.map((d) => d.melAta))]) {
    const reliefs = conn.query(
      `MATCH (:MelItem {id: $id})-[h:HAS_RELIEF]->(r:Relief)
       RETURN r.title AS title, r.category AS category, r.installed AS installed, r.required AS required,
              r.remarks AS remarks, r.page AS page, r.pageLabel AS label
       ORDER BY h.order`,
      { id: `${s.typeId}/${ata}` },
    ).rows;
    lines.push("", `Item ${ata}:`);
    reliefs.forEach((r, i) =>
      lines.push(
        `  Relief ${i + 1} (PDF page ${str(r.page)}, page ${str(r.label)}): ${str(r.title)}. Category ${str(r.category)}, installed ${str(r.installed)}, required ${str(r.required)}.`,
        `    Remarks: ${str(r.remarks).replace(/\s+/g, " ")}`,
      ),
    );
  }
  return lines.join("\n");
}

/** One scenario through a model. withGraph adds DeferGraph's read-only tools against the bench store. */
export async function runLlm(llm: LlmClient, conn: Connection, s: Scenario, withGraph: boolean): Promise<ScenarioResult> {
  const t = performance.now();
  const readOnly = TOOLS.filter((x) => !x.writes);
  const tools = withGraph
    ? readOnly.map((x) => ({ name: x.name, description: x.description, inputSchema: z.toJSONSchema(z.object(x.input).strict()) as Record<string, unknown> }))
    : [];
  const ctx: ToolContext = { ...defaultContext(ROOT), today: () => s.asOf };
  let prompt = benchPrompt(conn, s);
  if (withGraph) {
    prompt += `\n\nYou also have DeferGraph's tools over a graph of the same MMEL. The aircraft is ${BENCH_AIRCRAFT[s.typeId].id} in that graph; it has none of these items deferred yet, so use rehearse_changes with these deferrals (each with its discoveredOn date from the list above, the capabilities above, asOf ${s.asOf}) to test them together.`;
  }
  const messages: ChatMessage[] = [{ role: "user", text: prompt }];
  let inputTokens = 0;
  let outputTokens = 0;
  let cost = 0;
  let costKnown = true;
  try {
    for (let round = 0; round < 20; round++) {
      const response = await llm.complete({ maxTokens: 16000, reasoning: true, system: BENCH_SYSTEM, tools, messages });
      inputTokens += response.usage.inputTokens;
      outputTokens += response.usage.outputTokens;
      if (response.usage.costUsd === undefined) costKnown = false;
      else cost += response.usage.costUsd;
      messages.push({ role: "assistant", text: response.text, toolCalls: response.toolCalls, raw: response.raw });
      const usage = { inputTokens, outputTokens, ...(costKnown ? { costUsd: Number(cost.toFixed(4)) } : {}) };

      if (response.stop === "refusal") return result(s, "ERROR", "refused", ms(t), usage);
      if (response.stop === "length") return result(s, "ERROR", "hit the output limit", ms(t), usage);
      if (response.stop === "tool_use") {
        const results = [];
        for (const call of response.toolCalls) {
          try {
            const out = await callTool(conn, call.name, call.input, ctx);
            results.push({ callId: call.id, isError: false, parts: [{ type: "text" as const, text: JSON.stringify(out.json) }] });
          } catch (err) {
            results.push({ callId: call.id, isError: true, parts: [{ type: "text" as const, text: (err as Error).message }] });
          }
        }
        // All results for one assistant turn go back together.
        messages.push({ role: "tool", results });
        continue;
      }
      const parsed = parseAnswer(response.text);
      if (!parsed) return result(s, "ERROR", `unreadable answer: ${response.text.slice(0, 200)}`, ms(t), usage);
      return result(s, parsed.verdict, parsed.reason, ms(t), usage);
    }
    return result(s, "ERROR", "no answer after 20 rounds", ms(t), { inputTokens, outputTokens });
  } catch (err) {
    if (err instanceof LlmError) {
      if (err.kind === "auth") throw err;
      return result(s, "ERROR", `${llm.provider} ${err.kind} error${err.status ? ` ${err.status}` : ""}: ${err.message}`, ms(t), { inputTokens, outputTokens });
    }
    throw err;
  }
}

const ms = (t: number) => Math.round(performance.now() - t);
