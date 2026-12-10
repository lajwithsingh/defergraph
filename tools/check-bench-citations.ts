/** Trace frozen benchmark item/page citations to fresh extraction of pinned publisher PDFs. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { loadScenarios } from "../src/bench/methods.js";
import { isFrozen, SCENARIO_DIR } from "../src/bench/run.js";
import { ROOT } from "../src/paths.js";
import { DOCUMENTS } from "./mmel-documents.js";

const extraction = z.object({
  reliefs: z.array(z.object({ item: z.string(), page: z.number().int().positive() })),
});

function audit() {
  if (!isFrozen(SCENARIO_DIR)) throw new Error("The DispatchBench cases differ from the published freeze.");
  const scenarios = loadScenarios(SCENARIO_DIR);
  const directory = mkdtempSync(join(tmpdir(), "defergraph-citations-"));
  try {
    const references = new Set<string>();
    for (const document of DOCUMENTS) {
      const input = join(ROOT, "sources", "pdf", document.file);
      const digest = createHash("sha256").update(readFileSync(input)).digest("hex");
      if (digest !== document.sha256) throw new Error(`${document.file} does not match its publisher PDF checksum.`);
      const output = join(directory, `${document.typeId}.json`);
      execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "tools", "extract-mmel.ts"), input, output, "--type", document.typeId], {
        cwd: ROOT,
        stdio: "inherit",
      });
      const { reliefs } = extraction.parse(JSON.parse(readFileSync(output, "utf8")));
      for (const relief of reliefs) references.add(`${document.typeId}|${document.sourceId}|${relief.item}|${relief.page}`);
      console.log(`${document.typeId}: publisher PDF checksum verified (${digest}).`);
    }

    let count = 0;
    for (const scenario of scenarios) {
      const citations = scenario.basis.mmel;
      for (const cited of citations) {
        if (!references.has(`${scenario.typeId}|${cited.source}|${cited.ata}|${cited.page}`)) {
          throw new Error(`${scenario.id}: ${cited.source} ${cited.ata}, PDF page ${cited.page}, was absent from the fresh extraction.`);
        }
        count++;
      }
      for (const deferral of scenario.deferrals) {
        if (!citations.some(({ ata }) => ata === deferral.melAta)) {
          throw new Error(`${scenario.id}: no item/page citation for ${deferral.melAta}.`);
        }
      }
      console.log(`${scenario.id}: ${citations.map(({ source, ata, page }) => `${source} ${ata} p.${page}`).join(", ")}`);
    }
    console.log(`Verified ${count} item/page citations across ${scenarios.length} frozen cases.`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

try {
  audit();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
