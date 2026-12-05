# DeferGraph

Offline dispatch checks for aircraft with deferred defects, built on the embedded
[Relate by Neo4j](https://relatedb.ai) graph database. No server, no API keys.

> **Not for operational use.** DeferGraph is a hackathon research prototype. Its MEL
> data comes from *draft* MMEL documents, not signed FAA-approved revisions, and real
> operators fly their own (more restrictive) MELs. It is not approved by the FAA,
> EASA or any operator and must never be used to dispatch a real aircraft.

## The problem

Under a Minimum Equipment List (MEL), an aircraft may fly with some equipment
inoperative. The relief for one item often depends on other equipment working.
For example, the 737 engine-driven generator relief requires the APU generator to
work normally and be used throughout the flight. So deferring one thing (the APU)
can quietly break the conditions of another deferral, or remove a capability such
as ETOPS. DeferGraph models those links as a graph and follows them.

## Quick start

```powershell
npm install
npm run mmel           # download both MMELs (~10 MB), verify their hashes, extract every item, render page snapshots
npm run build:graph    # build the working store in build/store (first run downloads the 23 MB embedding model)
npm run check          # typecheck, data validation, tests
npm run dispatch -- --flight DG101-20261130                         # can tomorrow's Honolulu flight go?
npm run dispatch -- --flight DG101-20261130 --what-if 24-01-02:IDG-1 # what if we defer the generator?
npm run release -- --flight DG101-20261130                          # freeze a single-file release with relate clone
```

`--what-if` writes the proposed deferral inside a Relate transaction, runs every
dispatch rule against it, and rolls back, so the store is never changed. It works
for any of the ~1,400 real items: `--what-if 23-02-01-01` defers unit 1,
`--what-if 28-03-01:2` defers unit 2. Add `--json` for machine-readable output.

Without `npm run mmel` everything still builds and runs on the curated layer
alone; the full-MMEL tests are skipped.

## The dispatch board

```powershell
npm run app            # http://localhost:4173
```

One process owns the store and serves the board, its API and an MCP endpoint at
`http://localhost:4173/mcp`. A second process, `relate serve --read-only=live`,
follows the store, and the board's live feed reads through it.

- **Fleet:** every tail and planned flight with a GO / NO-GO badge.
- **Flight:** the verdict and the reasons in plain English, each with its chain, plus
  a cascade diagram that draws the chain from defects to the verdict.
- **What would it take to go?** Tick repairs, fix or defer a write-up, and rehearse.
  It runs in a Relate transaction that is rolled back. For DG101, repairing the APU
  and fixing IDG 1 turns NO-GO into GO.
- **Evidence:** the connected photos, voice notes, video, documents and MMEL pages,
  each with the path that links it to the flight.
- **Decisions, live:** record a decision on the board, or have an agent record one
  over MCP. It appears in the feed within moments, read through the follower.

While the app runs it is the store's only writer, so connect agents to its MCP URL.
The root `.mcp.json` lists both: `defergraph` (stdio, when the app is not running)
and `defergraph-app` (HTTP, when it is). `npx tsx tools/mcp-http-smoke.ts` plays an
agent against the running app.

## How DeferGraph uses Relate

| Relate feature | What it does here |
|---|---|
| Embedded library, no server | The graph runs inside the CLI, the MCP server and the tests |
| Directory store (`build/store`) | The working store: one writer (the build or the MCP server) |
| `relate serve --read-only=live` | A second process follows the writer's commits live, so a dispatch board sees each decision the moment the agent records it (measured: about 65 ms) |
| `relate clone` | `npm run release` freezes the store into one `.rl` file per flight decision (about 1 MB), with a SHA-256 and the verdict |
| Transactions as what-ifs | Every rehearsal writes deferrals, repairs and fixes, runs every rule, and rolls back |
| Cypher 25 | Cascade fixpoint rounds, quantified path patterns for explanations, `EXISTS` / `COUNT` / `COLLECT` / `CALL` subqueries |
| Schema | Uniqueness, not-null and type constraints; range indexes |
| Hybrid search | Full-text indexes plus 384-dimension vector indexes over 3,399 MMEL rows, files and write-ups; results fused by rank. The embedding model runs locally, no API key |
| MCP | 11 domain tools over the same store for any agent |

### Look inside with Relate's own CLI

Install the CLI from [relatedb.ai](https://relatedb.ai/docs/get-started/install/), then:

```powershell
relate -d build/releases/DG101-20261130.rl --read-only "MATCH (d:Decision)-[:DECIDES]->(f:Flight) RETURN d.id, d.verdict, f.id, d.summary"
```
```powershell
relate -d build/store --read-only "MATCH p = (:Deferral {id: 'DEF-0001'})-[:INOP_UNIT]->(:System)<-[:DEPENDS_ON]-(s:System) RETURN [n IN nodes(p) | n.id] AS chain"
```
```powershell
relate serve -d build/store --read-only=live --http 7474 --auth none
```

The last command serves the live store over Relate's HTTP Query API.
`npm run live:check` proves the live follow: it commits from one process and times
how long the follower takes to see it.

## Sources

| Type | Document | Pages |
|---|---|---|
| Boeing 737NG (-600 to -900ER) | B-737 MMEL, Revision 63 draft (02/10/2026), from boeing.com | 332 |
| Airbus A320ceo (A318 to A321) | FAA A-320 MMEL, Revision 31 draft (pages stamped Rev 30), from faa.gov | 452 |

`npm run mmel` downloads both, checks them against pinned SHA-256 hashes, and
extracts every item into `sources/extracted/`. The PDFs and the extracted text are
**not committed**; they are rebuilt on each machine.

The extractor (`tools/extract-mmel.ts`) reads words by their position on the page,
using each page's own table header for the column positions, and drops the
diagonal DRAFT watermark. Rows that apply only to the 737 Classic or the A320neo
are excluded.

## Coverage

| | 737NG | A320ceo |
|---|---|---|
| MEL items (real MMEL) | 851 | 586 |
| Relief rows | 1,116 | 1,561 |
| Curated items (deep cascade model) | 15, all verified | 14, all verified |
| Curated systems (dependency model) | 42 | 47 |

Totals for the built store: 1,437 MEL items, 2,677 relief rows, about 2,350 systems and
units, about 7,600 nodes and 15,200 relationships, 11 MB, built in about 3 seconds.

## Two layers

**Full MMEL (generated).** Every item becomes a `MelItem` with its relief rows as
`Relief` nodes. Each relief keeps its category, counts, variant, page and remarks,
and the remarks are read into structure:

- "Except for ETOPS" / "Except for ETOPS beyond 120 minutes" become `PROHIBITS` edges
- "not operated in known or forecast icing" becomes a `KNOWN_ICING` prohibition
- "approach minimums do not require its use" removes CAT IIIA
- "at or below FL 250" becomes `maxFlightLevel: 250`
- "repairs are made within 4 flights" becomes `repairLimit`
- the lettered conditions a), b), c) become a `conditions` list
- (M) and (O) flags become procedure steps

Items the curated layer does not model get one generated unit per installed unit,
so they can be deferred and counted against the minimum.

**Cross-item links (generated).** Remarks name other equipment: "provided APU
generator operates normally", "associated pack is considered inoperative".
`src/links.ts` pulls the equipment phrase out of each condition and resolves it to
another item in the same MMEL. It weights rare words (APU, BSCU) above common ones,
treats a title's acronym as an alternative name, refuses to match a light or
indication when the phrase names the equipment itself, and needs stronger
evidence to link across ATA chapters. About 540 links result, each keeping its
phrase and a confidence score:

| | High confidence (>= 0.85): a rule | Lower: a check to make |
|---|---|---|
| `REQUIRES_ITEM` ("operates normally") | 220 | 244 |
| `CONSIDERS_INOP_ITEM` | 54 | 20 |

High-confidence `CONSIDERS_INOP_ITEM` links join the cascade. On the A320,
deferring 36-11-08 takes down 36-22-17 (APU leak detection), and that in turn
takes down 36-12-01 (APU air supply). Generated items also feed the curated
model: 36-11-06 takes down an engine bleed, which removes known icing. The
linker rediscovers the hand-built generator rule in both documents.

**Curated (hand-built, committed).** A system dependency model for the parts where
the cascade matters: electrical, pneumatic, air conditioning, hydraulics,
autoflight, anti-ice, reversers, fuel and navigation. Each curated item uses the
real MMEL number. The build checks its category and counts against the extracted
document and links it to the matching relief row (`SELECTED_RELIEF`). Its
`REQUIRES_OPERATIVE` conditions are only those the real remarks state.
`docs/mmel-mapping.md` records how every curated item was mapped and what changed.

## Evidence layer: files connected into the graph

Agents need the data around a decision, not just the rules. DeferGraph links every
file about an aircraft into the graph: voice notes, flight-deck photos, a caution
video, work orders (PDF and Word), maintenance notes (markdown), and the MMEL
page behind every relief. An `Asset` node never holds the bytes. It holds the
file's path, MIME type, size, SHA-256 and searchable text (transcript, caption or
document body), linked to what it concerns:

```
(:Asset)-[:ATTACHED_TO]->(:TechLogEntry)-[:RESULTED_IN]->(:Deferral)
(:Asset)-[:EVIDENCES {step}]->(:Deferral)       placard photo, work order, handover note
(:Asset)-[:SHOWS]->(:System)                     what the file is about
(:Asset)-[:RECORDED_ON]->(:Flight)-[:FLOWN_BY]->(:Aircraft)
(:Relief)-[:ON_PAGE]->(:Asset {kind: 'page'})-[:PAGE_OF]->(:Source)
```

```powershell
npm run evidence -- DEF-0001                  # every file behind a deferral, with the path that connects it
npm run evidence -- --search "drive light high temperature"
npm run dispatch -- --flight DG101-20261130   # can this flight go?
```

`npm run evidence -- DEF-0001` returns the captain's voice note and the flight-deck
photo (through the write-up that led to the deferral), the INOP placard, the work
order, and the MMEL page snapshot for relief 49-01.

**Where the files come from.** All 14 demo files are generated by `npm run assets`
from `data/assets.json`. Audio comes from Windows text-to-speech, images are drawn
in code, the video is built from drawn frames with ffmpeg, and documents are
written with pdf-lib, docx or as markdown. Each one is marked as synthetic, and
the generated files are committed. MMEL page snapshots are rendered locally by
`npm run mmel` and are not committed.

**Tech log and flights.** A write-up that is neither rectified nor deferred grounds
the aircraft (`OPEN_WRITE_UP`). That is the demo story: TL-0003 reports a GEN 1
DRIVE light the night before DG101 to Honolulu. Deferring it under 24-01-02 clears
the write-up, but the generator relief still fails because the APU is already
deferred. A what-if can resolve a write-up with `techLogId`.

## The agent

DeferGraph exposes the graph to agents through an MCP server that opens the Relate
store in-process: no database server, and the data never leaves the machine.

| Tool | What it does |
|---|---|
| `fleet_overview` | Every tail's verdict, open deferrals, open write-ups, upcoming flights |
| `check_flight` / `check_aircraft` | All dispatch rules, with the graph path behind each finding; `check_flight` can test a tail swap |
| `rehearse_changes` | What-if in a transaction that is always rolled back: any mix of new deferrals, repairs and write-up fixes |
| `find_mel_items` | The MEL items that could cover a write-up or system, exact matches first, with unit codes |
| `mel_item` | The real MMEL item: relief rows, conditions, limits, linked items, page snapshot |
| `get_evidence` / `search` / `open_asset` | Find the connected files, then look at them (images come back as images) |
| `record_decision` | Write the verdict back as a `Decision` node citing what it relied on |
| `run_cypher` | Read-only Cypher, always rolled back, capped at 50 rows |

Only `record_decision` changes the store, and its MCP annotations say so.

**Use it from Claude with no API key.** Claude Code and Claude Desktop connect to the
server directly and use your Claude subscription. Claude becomes the agent.

- **Claude Code:** `.mcp.json` registers the server for this folder. Start Claude
  Code here and approve the `defergraph` server when asked.
- **Claude Desktop:** add this to `%APPDATA%\Claude\claude_desktop_config.json`, with
  your own absolute path, then restart Claude Desktop:

```json
{
  "mcpServers": {
    "defergraph": {
      "command": "node",
      "args": ["F:/neo4j-relatedb/Ideas/defergraph/bin/defergraph-mcp.mjs"],
      "env": { "DEFERGRAPH_TODAY": "2026-11-29" }
    }
  }
}
```

`bin/defergraph-mcp.mjs` works from any working directory. `npx tsx tools/mcp-smoke.ts`
checks it by starting the server from a temp folder and calling a tool. Any other MCP
client can use the same command.

**Or run DeferGraph's own agent**, which starts the server and connects to it as an
MCP client. It runs Claude Opus 5.5 with adaptive thinking at high effort, passes
images from `open_asset` to the model, and has the server-side fallback for
declined requests turned on:

```powershell
$env:ANTHROPIC_API_KEY = "<your key>"
npm run agent -- --today 2026-11-29 "Can DG101 to Honolulu go tomorrow? Decide and record it."
npm run agent                                     # interactive
npm run agent -- --replay build/agent-transcripts/<file>.jsonl   # no key needed
```

Each run is saved as a JSONL transcript in `build/agent-transcripts/`, so a session
can be replayed without credentials. The agent loop runs on this machine. Only the
conversation goes to the Claude API, and each run is billed to your account.

The MCP server is the store's single writer. While it is running, stop it before
running `build:graph` or opening the `.rl` file from another process.

## Graph model

```
(:Aircraft)-[:OF_TYPE]->(:AircraftType)-[:DOCUMENTED_IN]->(:Source)
(:Aircraft)-[:CERTIFIED_FOR]->(:Capability)
(:Aircraft)-[:HAS_DEFERRAL]->(:Deferral)-[:AGAINST]->(:MelItem)
                             (:Deferral)-[:INOP_UNIT]->(:System)

(:System)-[:DEPENDS_ON {group}]->(:System)   // OR inside a group, AND across groups
(:System)-[:REQUIRED_FOR]->(:Capability)

(:MelItem)-[:GOVERNS]->(:System)              // one edge per installed unit
(:MelItem)-[:REQUIRES_OPERATIVE]->(:System)   // relief holds only while these work
(:MelItem)-[:CONSIDERS_INOP]->(:System)
(:MelItem)-[:PROHIBITS]->(:Capability)
(:MelItem)-[:HAS_RELIEF {order}]->(:Relief)-[:PROHIBITS]->(:Capability)
(:MelItem)-[:SELECTED_RELIEF]->(:Relief)      // curated items: the matching row
(:MelItem)-[:REQUIRES_PROCEDURE {order}]->(:Procedure {kind: 'M'|'O'})
(:MelItem)-[:HAS_CATEGORY]->(:RepairCategory)
(:MelItem)-[:CITES {page}]->(:Source)
```

`schema/schema.cypher` defines uniqueness, not-null and type constraints, lookup
indexes, and full-text indexes over MEL items, systems and relief remarks.

## Dispatch rules

1. **Cascade.** Deferred units seed a fixpoint. Each round is one Cypher query
   that marks systems whose dependency group is entirely inoperative.
2. **Expired deferral.** Category B, C and D intervals are 3, 10 and 120 days,
   not counting the day of discovery.
3. **Relief condition broken.** An item in effect requires a system that is
   inoperative, from the curated rules or from a high-confidence MMEL link. A
   lower-confidence link produces a `CHECK_CONDITION` action instead of a NO-GO.
4. **Below minimum.** Fewer operative units than required, counting units that are
   only inoperative through the cascade.
5. **No relief.** An essential system is inoperative and no MEL item covers it.
6. **Capability.** A planned capability is lost or the tail is not certified for it.
   An ETOPS flight beyond 120 minutes is also an ETOPS flight.
7. **Procedures.** All (M) maintenance steps come before (O) operations steps.

Every finding carries the graph path that produced it, for example
`24-01-02 -> DEF-0001 -> APU -> APU-GEN`.

## Layout

```
schema/schema.cypher   constraints and indexes
data/                  curated layer: reference data, aircraft types, demo fleet
src/model.ts           input contracts (zod)
src/dataset.ts         loading, validation, graph building
src/mmel.ts            full-MMEL layer: applicability, remark parsing, verification
src/db.ts              Relate store, schema, bulk load, transactions
src/engine.ts          cascade, dispatch rules, what-if rehearsal
src/report.ts          text output
src/agent/             agent tools (shared), system prompt, Claude agent runner
src/mcp/               MCP server (stdio) over the same tools
src/app/               dispatch board: server (API, MCP over HTTP, live feed) and public/ UI
src/live.ts            relate CLI helpers: live follower queries
src/embeddings.ts      local embeddings and the vector cache
src/cli/               build-graph, validate, dispatch
tools/                 fetch-mmel, extract-mmel, PDF inspection helpers
docs/mmel-mapping.md   curated-to-MMEL mapping notes
tests/                 vitest suites (in-memory store)
```

## License

MIT, see `LICENSE`. The MMEL documents are downloaded from their publishers by
`npm run mmel` and are not redistributed here. All evidence files in `assets/` are
synthetic and generated by this project.
