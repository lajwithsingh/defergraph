// Print page numbers containing a string: node tools/find-page.mjs <pdf> <text>
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
const [, , file, needle] = process.argv;
const doc = await getDocument({ url: file, verbosity: 0 }).promise;
const hits = [];
for (let p = 1; p <= doc.numPages; p++) {
  const { items } = await (await doc.getPage(p)).getTextContent();
  if (items.map((i) => i.str).join(" ").includes(needle)) hits.push(p);
}
console.log(doc.numPages, "pages; hits:", hits.join(","));
