/**
 * Download the two MMEL source documents (if missing), verify them against
 * pinned SHA-256 hashes, and extract their items into sources/extracted/.
 *
 *   npm run mmel
 *
 * The PDFs and the extracted JSON are never committed; this script recreates
 * them on any machine.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PDF_DIR = join(ROOT, "sources", "pdf");
const OUT_DIR = join(ROOT, "sources", "extracted");

export const DOCUMENTS = [
  {
    typeId: "B737NG",
    file: "B737_MMEL_Rev_63_Draft_02_10_2026.pdf",
    url: "https://www.boeing.com/content/dam/boeing/boeingdotcom/commercial/mmel/B737_MMEL_Rev_63_Draft_02_10_2026.pdf",
    sha256: "48d2fb3b4d5bb9488284b5d07edf3149736155176405325ac044280fba562039",
  },
  {
    typeId: "A320CEO",
    file: "MMEL_A-320_Rev_31_Draft.pdf",
    url: "https://www.faa.gov/aircraft/draft_docs/mmel/MMEL_A-320_Rev_31_Draft.pdf",
    sha256: "a444ab81540f8482ff6c4434dcd8e386ece1de18aa16632717db7d12ef7a8c28",
  },
] as const;

const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url, { headers: { "User-Agent": "defergraph-mmel-fetch" } });
  if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

mkdirSync(PDF_DIR, { recursive: true });
mkdirSync(OUT_DIR, { recursive: true });

for (const doc of DOCUMENTS) {
  const pdf = join(PDF_DIR, doc.file);
  if (!existsSync(pdf)) {
    console.log(`Downloading ${doc.file} ...`);
    writeFileSync(pdf, await download(doc.url));
  }
  const actual = sha256(readFileSync(pdf));
  if (actual !== doc.sha256) {
    throw new Error(
      `${doc.file} does not match the pinned SHA-256.\n  expected ${doc.sha256}\n  actual   ${actual}\n` +
        "The publisher may have replaced the file. Delete it and update the pinned hash only after reviewing the new document.",
    );
  }
  const out = join(OUT_DIR, `${doc.typeId.toLowerCase()}.json`);
  execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "tools", "extract-mmel.ts"), pdf, out, "--type", doc.typeId], {
    stdio: "inherit",
    cwd: ROOT,
  });
  // A picture of every page that carries a relief row, so each citation can be checked by eye.
  const pages = join(ROOT, "sources", "pages", doc.typeId.toLowerCase());
  execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "tools", "render-pages.ts"), pdf, out, pages], {
    stdio: "inherit",
    cwd: ROOT,
  });
}
console.log("MMEL data ready. Next: npm run build:graph");
