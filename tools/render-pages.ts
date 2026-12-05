/**
 * Render the MMEL pages that carry relief rows to images, so every relief in
 * the graph can point at a picture of its source page.
 *
 *   npx tsx tools/render-pages.ts <pdf> <extracted.json> <outDir>
 *
 * Called by `npm run mmel`. Output lives under sources/pages/ and is never
 * committed, like the PDFs themselves.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const [pdfPath, extractedPath, outDir] = process.argv.slice(2);
if (!pdfPath || !extractedPath || !outDir) {
  console.error("Usage: tsx tools/render-pages.ts <pdf> <extracted.json> <outDir>");
  process.exit(2);
}

const SCALE = 1.25;
const extracted = JSON.parse(readFileSync(extractedPath, "utf8")) as { reliefs: { page: number }[] };
const pages = [...new Set(extracted.reliefs.map((r) => r.page))].sort((a, b) => a - b);
mkdirSync(outDir, { recursive: true });

const doc = await getDocument({ url: pdfPath, verbosity: 0 }).promise;
let rendered = 0;
for (const n of pages) {
  const out = join(outDir, `p${String(n).padStart(3, "0")}.webp`);
  if (existsSync(out)) continue;
  const page = await doc.getPage(n);
  const viewport = page.getViewport({ scale: SCALE });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport, canvas: canvas as unknown as HTMLCanvasElement }).promise;
  writeFileSync(out, canvas.toBuffer("image/webp", 70));
  rendered++;
  page.cleanup();
}
console.log(`${pages.length} relief pages, ${rendered} newly rendered -> ${outDir}`);
