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

- Decide from the **MMEL page text only**: open the source PDF at `page` (printed page
  label `pageLabel`) and read the `fromItem` relief and the items it could refer to.
- Do not look at the `linker` field while deciding. It is there for the evaluation only.
- Claude may draft labels; a person reviews every one and puts their initials in `labeledBy`.

## Freezing

When every item has a label and initials, run `npm run gold:freeze`. It writes the SHA-256
of `links-gold.json` to `FROZEN.sha256`. After that nobody edits `links-gold.json`;
`npm run eval:links` refuses to run if the file no longer matches the hash.
