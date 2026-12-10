# Gold set: MMEL condition links

`links-gold.json` holds 100 equipment mentions read from MMEL relief conditions
("provided X operates normally", "associated X is considered inoperative"), drawn by
`npm run gold:sample` with a fixed seed (42): per aircraft type, 20 that the linker links
with high confidence (hard), 15 it links with low confidence (soft), and 15 it leaves
unlinked. Items alternate between the `dev` split (used while tuning the linker) and the
`test` split (scored once, at the end).

## How to label

Fill in `label`, `labeledBy` and, if useful, `note` for every item. Change no other field.

| `label` | When |
|---|---|
| an ATA, for example `"24-02"` | the phrase names equipment that has its own MEL item **of the same aircraft type** |
| `"NOT_EQUIPMENT"` | the phrase is an indication, a limit or a condition, not a part ("TAT indication", "OAT below 38 °C") |
| `"NOT_IN_MMEL"` | the phrase names equipment, but no MEL item covers it |
| `"UNVERIFIED"` | the source leaves the target ambiguous, names multiple separate items, or does not establish a unique match. Record the reason and report the count outside precision and recall. |

- Decide from the **MMEL page text only**: open the source PDF at `page` (printed page
  label `pageLabel`) and read the `fromItem` relief and the items it could refer to.
- Do not look at the `linker` field while deciding. It is there for the evaluation only.
- The December 10 labels were assigned by OpenAI Codex (AI) from the two checksum-verified draft PDFs. The review used remark text from the cited PDF pages and item headings from the same manual. The review view omitted the stored predictions and split. Every label records its origin or the reason a unique target could not be established. Independent human review is pending.
- A component with an explicit equipment entry can link to that entry even if an indicator is involved. A displayed value required to remain readable is a non-equipment condition. Distinct components sharing a single extracted phrase can be unresolved. Printed sequence numbers take precedence when the sampled extractor metadata disagrees with the PDF.

## Freezing

When every item has a label and an attributed reviewer or tool, run `npm run gold:freeze`. It writes the SHA-256
of `links-gold.json` to `FROZEN.sha256`. After that nobody edits `links-gold.json`;
`npm run eval:links` refuses to run if the file no longer matches the hash.
