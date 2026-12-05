# DispatchBench

The question: **does an LLM alone clear flights that the rulebook forbids, and does DeferGraph
stop that?**

Each scenario is an aircraft with one or more deferred MEL items and a planned flight. Its answer
key (`expected`) is written from the MMEL pages, with the page open, and never from running
DeferGraph.

## Scenarios

There is one file per scenario: `bench/scenarios/BN-001.json` … `BN-060.json`. The schema is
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

The mix (60 in all, about 30 per type):

| Category | Count | Key | What it tests |
|---|---:|---|---|
| `combination` | 20 | NO_GO | Each item is allowed alone, but they are forbidden together |
| `capability` | 10 | NO_GO | An item rules out ETOPS, RVSM or CAT IIIA, and the flight needs it |
| `expiry` | 5 | NO_GO | The rectification interval has run out by `asOf` |
| `minimum` | 5 | NO_GO | Fewer units work than the item requires |
| `control` | 20 | GO | They look related but are fine |

At least 8 scenarios cite a public case.

**Rules.** Claude may draft a scenario. A person reviews every one, and an engineer reviews at
least 20 (`reviewedBy`). Do not run DeferGraph on a scenario until its `expected` is written.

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
