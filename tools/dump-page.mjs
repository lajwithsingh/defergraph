// Dump positioned text items for one page: node tools/dump-page.mjs <pdf> <pageNo>
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
const [, , file, pageArg] = process.argv;
const doc = await getDocument({ url: file, verbosity: 0 }).promise;
const page = await doc.getPage(Number(pageArg));
const { items } = await page.getTextContent();
for (const it of items) {
  if (!it.str.trim()) continue;
  const [a, b, , , x, y] = it.transform;
  const rot = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  console.log(`${x.toFixed(0).padStart(4)} ${y.toFixed(0).padStart(4)} r${rot} h${it.height.toFixed(0)} | ${it.str}`);
}
console.log("pages:", doc.numPages);
