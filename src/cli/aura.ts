import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { flights, sliceQuery, type FleetType } from "../aura.js";
import { relateBin, relateEnv } from "../live.js";
import { DEFAULT_STORE, ROOT } from "../paths.js";

const actions = ["seed", "pull", "push-decision"];
function run(exe: string, args: string[]) {
  const p = spawnSync(exe, args, { stdio: "inherit", env: relateEnv() });
  if (p.error) throw p.error;
  if (p.status !== 0) throw new Error("Transfer or staging command failed.");
}
function stage(...args: string[]) {
  run(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./aura-stage.ts", import.meta.url)), ...args]);
}
function main() {
  const [action, ...args] = process.argv.slice(2);
  if (!action || !actions.includes(action)) throw new Error("Choose seed, pull or push-decision.");
  const { values } = parseArgs({ args, options: { type: { type: "string" }, store: { type: "string" }, approve: { type: "string" } } });
  const envFile = join(ROOT, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const uri = process.env.NEO4J_URI;
  if (!uri || !process.env.NEO4J_USERNAME || !process.env.NEO4J_PASSWORD) {
    console.log("Aura skipped. Set NEO4J_URI, NEO4J_USERNAME and NEO4J_PASSWORD in .env to enable transfers. The offline judge replay is available.");
    return;
  }
  const url = new URL(uri);
  if (url.username || url.password) throw new Error("Supply credentials through the separate environment fields.");
  const store = resolve(values.store ?? DEFAULT_STORE);
  const type = values.type ?? "B737NG";
  if (!Object.hasOwn(flights, type)) throw new Error("Choose B737NG or A320CEO.");
  if (action === "pull" && existsSync(store)) throw new Error("The target already exists. Select a new --store path to preserve the current writer and decisions.");
  if (action === "push-decision" && (!values.approve || !existsSync(store))) throw new Error("Supply a saved decision ID with --approve DEC-0001 and its existing --store.");
  const parent = action === "pull" ? dirname(store) : join(ROOT, "build");
  mkdirSync(parent, { recursive: true });
  const work = mkdtempSync(join(parent, ".aura-"));
  const temp = join(work, "store");
  try {
    if (action === "pull") {
      run(relateBin(), ["pull", "--database", temp, "--query", sliceQuery(type as FleetType)]);
      stage("hydrate", temp, type);
      renameSync(temp, store);
      console.log("Offline slice ready at " + store);
    } else {
      const push = ["push", "--to", uri, "--database", temp, "--json"];
      if (action === "seed") {
        stage("reference", temp);
      } else {
        stage("decision", temp, values.approve!, store);
        push.push("--labels", "DispatchDecision", "--merge-key", "DispatchDecision:id");
      }
      run(relateBin(), push);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
try { main(); } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
