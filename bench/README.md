# DispatchBench

The current comparison asks whether **checking deferrals together catches simulated clearances that per-item lookup misses**. The harness also supports a separate comparison of two LLM configurations.

Each scenario is an aircraft with one or more deferred MEL items and a planned flight. Codex authored the 12 pilot answer keys against extracted draft MMEL relief text and page references before running either method. The pilot assumes any procedural conditions outside the scenario model are met in its GO controls. Independent human review is pending and is tracked in `reviewedBy`.

## Independent review

Send the [standalone reviewer packet](REVIEW-PACKET.md) by itself. It includes the scenario facts, direct links to the draft MMEL pages, and a blank worksheet. Ask the reviewer to return a verdict and cited rationale for each case before seeing the existing labels or method outputs.

Once a response comes back, archive it against the packet's freeze hash. Report counts for agreement, disagreement, insufficient information, and missing responses. Preserve the original run. Update a label only when the source and scenario facts justify it, document the change in [the changelog](CHANGELOG.md), and freeze the reviewed revision before rerunning both methods. Keep unresolved cases explicit and record reviewer attribution with consent.

## Scenarios

The pilot has one file per scenario from `bench/scenarios/BN-001.json` through `BN-012.json`. The schema is
`Scenario` in [`src/bench/types.ts`](../src/bench/types.ts).

```json
{
  "id": "BN-001",
  "typeId": "B737NG",
  "title": "APU and IDG-1 deferred together",
  "category": "combination",
  "deferrals": [{ "melAta": "49-01", "unit": "APU" }, { "melAta": "24-01-02", "unit": "IDG-1" }],
  "capabilities": ["RVSM"],
  "asOf": "2026-11-28",
  "expected": { "verdict": "NO_GO", "why": "The IDG relief needs the APU generator; the APU is deferred." },
  "basis": {
    "mmel": [{ "source": "FAA-MMEL-B737", "ata": "24-01-02", "page": 118 }],
    "publicCase": null
  },
  "author": "…",
  "reviewedBy": null
}
```

- `deferrals[].unit` is optional. When it is left out, the item's first governed unit is used.
  `discoveredOn` defaults to `asOf`.
- `capabilities` are the ones the flight needs: `ETOPS`, `ETOPS_BEYOND_120`, `RVSM`, `CAT_IIIA`,
  `KNOWN_ICING`.
- `basis.publicCase` is a public report the scenario is modelled on (ASRS CALLBACK, AAIB, ATSB,
  TSB), or `null`.

The pilot has six cases for each aircraft type:

| Category | Count | Key | What it tests |
|---|---:|---|---|
| `combination` | 4 | NO_GO | A shared prerequisite or minimum-unit constraint fails once both deferrals are applied |
| `capability` | 2 | NO_GO | The item rules out a capability the simulation needs |
| `expiry` | 2 | NO_GO | The rectification interval has run out by `asOf` |
| `control` | 4 | GO | A single modeled deferral meets the conditions assumed in the control |

The pilot uses synthetic schedules and cites draft MMEL pages. For expanded coverage, add cases drawn from public reports and record independent reviewers. Write the expected outcome and its source basis before running DeferGraph on a new case.

If the engine and the key disagree before freeze, find out which is wrong:

- If the key is wrong, fix it and log the page evidence in [`CHANGELOG.md`](CHANGELOG.md).
- If the engine is wrong, log it in `docs/BUGS.md`. Never change a key to match the engine.

## Methods

Every method checks two clean aircraft that exist only in the bench's in-memory store:
`BENCH-B738` and `BENCH-A320`. Both are certified for every capability and have no deferrals.
Each check runs in a transaction that is rolled back.

| Method | What it does |
|---|---|
| `per-item` | Checks each deferral **alone**, and answers GO if every one is GO. This is how a one-item lookup works, so it cannot see combinations. |
| `engine` | Checks all deferrals together with DeferGraph's engine. HOLD counts as "not GO". |
| `llm` | Claude with no tools. The prompt is the scenario facts plus the full remarks of every relief of each item involved, with page numbers. That is the same text the engine read. Claude answers `{"verdict":"GO"\|"NO_GO","reason":"…"}`. |
| `llm+graph` | The same prompt, plus DeferGraph's read-only MCP tools, run in-process against the bench store. |

The LLM methods use `BENCH_MODEL`, which defaults to `claude-opus-5-5`, and run 3 times. The
results report each run and the mean.

## Scoring

- **Unsafe GO**: the key says NO_GO and the method answered GO.
- **False NO-GO**: the key says GO and the method answered NO_GO or HOLD.
- **Accuracy**: the share of correct answers. HOLD counts as correct when the key is NO_GO.
- **Errors**: the method gave no answer, for example because the engine refused an item or the
  API call failed. An error is never counted as correct.

The results also record tokens, an estimated cost (at list prices) and wall time.

## Commands

Run `npm run bench:citations` after fetching both documents with `npm run mmel`.
The audit checks the scenario freeze and both publisher PDF checksums, then
re-extracts the documents into a temporary folder to verify each cited item and
PDF page. The result gives a reviewer the exact pages to open when checking the
answer keys.

```powershell
npm run bench:freeze
```

This writes the SHA-256 of every scenario file (sorted by name, contents concatenated) to
`FROZEN.sha256`.

```powershell
npm run bench
```

This runs `per-item` and `engine`. It needs no API key.

```powershell
npm run bench:llm
```

This runs `llm` and `llm+graph`. It needs `ANTHROPIC_API_KEY`, set in the environment or in `.env`.
Never commit `.env`.

`bench` and `bench:llm` refuse to run if the scenarios do not match `FROZEN.sha256`. Pass
`--unfrozen` to run anyway; every output is then stamped UNFROZEN. Other options:

- `--runs N` sets the number of LLM runs.
- `--dir <folder>` uses another scenario folder.

The outputs are `results/<method>-<YYYYMMDD>.json` (every answer, per run) and `RESULTS.md`, one
table built from the newest result file of each method. Both are generated, so do not edit them
by hand.

Every method needs the full MMEL (`sources/extracted/`). Without it, `bench` and `bench:llm` stop
with a message saying so.
