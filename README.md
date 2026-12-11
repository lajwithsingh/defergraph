# DeferGraph

DeferGraph is an offline dispatch simulator for aircraft with deferred defects. A dispatcher or maintenance controller can see **why a flight is blocked**, rehearse a repair or tail swap, and inspect **which other flights inherit the consequences**. The browser, CLI, and agents use the same embedded [Relate by Neo4j](https://relatedb.ai/) graph and deterministic dispatch engine.

> **For simulation and research only.** The fleet, schedules, and maintenance records are fictional. The rule sources are draft Master Minimum Equipment Lists (MMELs). Real dispatch requires the operator's approved MEL, current operating conditions, and authorized personnel.

**Live demo:** [defergraph-demo.fly.dev](https://defergraph-demo.fly.dev/) is a read-only hosted copy. Typed Ask is off there, because a judge supplies their own model key by running the app locally. The suggested questions and everything else work.

[Judge walkthrough](#judge-walkthrough) · [What the graph does](#product-features-and-relate-mapping) · [Architecture](#architecture) · [Agents and MCP](#agents-and-mcp) · [Benchmark and evidence](#benchmark-and-evidence) · [Developer reference](#developer-reference)

## What the graph is for

A flight's verdict depends on connections, not on single records. DeferGraph stores them in Relate and walks them with Cypher:

- **Fault to rule to route.** A deferral marks a system inoperative. The cascade follows dependencies (`DEF-0001 → APU → APU generator → MEL 24-02 → PROHIBITS → ETOPS`) and compares the lost capabilities with what the flight's route requires.
- **Aircraft to flights.** `FLOWN_BY` links carry an aircraft's open write-ups to every flight it flies, so a tail swap can move a fault into another rotation.
- **What-ifs.** Repairs and swaps are staged in a Relate transaction, every affected flight is rechecked, and the transaction rolls back.
- **Evidence and decisions.** Photos, audio, work orders and MMEL pages link to the records they support. A `Decision` cites them with `CITES`.

A per-item lookup clears four of the 12 benchmark flights that the answer key marks NO-GO. The graph engine matches all 12. [Why a graph](#why-a-graph) · [Relate features used](#product-features-and-relate-mapping) · [Store modes and why](#relate-store-modes)

## Judge walkthrough

### Replay the submitted case in two commands

Use Node.js 22 or 24 with npm and run both commands from the repository root.

```sh
npm ci
npm run judge:check
```

On December 10, a fresh local clone on Windows with Node.js 24 and an available npm cache took **30.8 seconds** from `npm ci` through the passing replay. After installation, the replay works offline with the shipped DG101 graph. The native Relate CLI, Docker, the embedding model, and API credentials are optional for this path. [Measured run](docs/judge-verification.md) · [DG101 graph](build/releases/DG101-20261130.rl) · [SHA-256 manifest](build/releases/DG101-20261130.rl.json)

DG101 is a simulated Boeing 737NG flight from San Francisco to Honolulu. The board clock is **November 29, 2026**, and the flight is scheduled for November 30. The seven flights below form the comparison window for the affected rotations.

| Scenario | DG101 | Flights that can go | What the graph shows |
|---|---|---:|---|
| Scheduled | NO-GO | 4 of 7 | DG101 has existing blockers. Four flights in the other rotation can go. |
| Swap to `DG-B738-03` | GO | 3 of 7 | DG133, DG134, DG135, and DG136 inherit the original aircraft's open generator write-up `TL-0003`. |
| Repair the APU and fuel pump and rectify the generator write-up | GO | 7 of 7 | The repair plan clears both rotations in the scenario. |
| Omit the center-tank fuel-pump repair | GO | 5 of 7 | DG103 and DG106 remain blocked. |

The replay verifies the release hash, copies the graph to a temporary location, stages each plan in a transaction, and reruns dispatch. It asserts the four newly blocked flights, the search hit and linked cockpit photo, and the two flights affected by removing the pump repair. It checks all seven original assignments and verdicts after rollback, then verifies the shipped hash again. [Replay source](tools/judge-check.ts)

### Open the interactive dispatch board

After `npm ci`, build the curated graph and start the app.

```sh
npm run build:graph -- --no-mmel --no-embeddings
npm run app
```

Open the [judge walkthrough on the home page](http://localhost:4173/#judges) or go directly to [DG101 Recovery](http://localhost:4173/app#/dispatch/DG-B738-01/DG101-20261130/recovery). The curated build ships the scenario and synthetic evidence. Leave the server running while using the board.

| Step | What to do | What to look for |
|---:|---|---|
| 1 | Open **Recovery → Plans**. Compare **Get this flight out** and **Recover the schedule**. | A one-step tail swap saves the selected flight. The three-repair plan saves the whole seven-flight comparison. |
| 2 | Open **Swap trace** for the recommended swap. Search **GEN 1 DRIVE** and open the cockpit photo. Select **DG133**. | Follow `TL-0003` to the swapped tail, through its assignments, and into **Flight outcomes**. The photo and verdict cite the same write-up. |
| 3 | In **Plans → Try repairs**, clear the **center-tank fuel pump**. Open **Flight outcomes** and select DG103 or DG106. | The result drops from seven flights to five. Each blocked flight exposes its own rule paths and evidence. |
| 4 | Back in **Plans**, download the edited repair handoff. Reopen the scheduled verdict. | The Markdown handoff contains the current scenario, assignments, changes, and evidence. DG101 remains NO-GO in the original schedule. |
| 5 | Open [DG101 Why](http://localhost:4173/app#/dispatch/DG-B738-01/DG101-20261130/why) and then **Details**. | The dependency graph, rule paths, deadlines, and procedures explain the verdict in different levels of detail. The full-data build adds actual MMEL relief rows and page images. |

The Recovery tabs share the selected plans and repair edits. **Swap trace** appears when a swap is available. To try semantic retrieval as well as the bundled keyword search, use the [full-data build](#full-data-build) and search **generator running too hot** in **Swap trace**.

### Evidence by judging criterion

| Official criterion | Where to inspect the implementation |
|---|---|
| **Relate and connected context (30)** | Follow an open write-up into four flights through the simulated `FLOWN_BY` assignments. Inspect the evidence, the route capability, or the actual bundled graph. See [the Relate mapping](#product-features-and-relate-mapping). |
| **Functionality and completeness (25)** | Replay the checked scenario. Edit a repair, inspect an affected flight, export the handoff, and confirm rollback. The [test commands](#verification-and-troubleshooting) cover the same engine and public-mode behavior. |
| **Usefulness (20)** | Compare clearing a single departure with recovering the affected schedule. Export the records a dispatcher and maintenance controller would use to explain the rehearsal. See [DispatchBench](#benchmark-and-evidence) for a measured comparison with per-item lookup. |
| **Documentation and reproducibility (15)** | Use the two-command replay, the separate browser setup, and the source-linked build and API references below. |
| **Creativity (10)** | The same graph that explains a fault on an aircraft shows how moving that aircraft can transfer the fault to an otherwise clear rotation. Change the plan and watch the evidence and handoff follow it. |

[Official judging criteria](https://relate.devpost.com/rules)

## Why a graph

A Minimum Equipment List (MEL) describes when an operator can defer a particular defect. A Master Minimum Equipment List (MMEL) is a source for developing that operator-specific list. A relief may require other equipment to remain operative, so checking two deferrals separately can miss an interaction. In the demo, the engine-driven generator relief depends on the APU generator. Deferring the APU can remove that prerequisite as well as a route capability.

The schedule introduces another dependency. A tail brings its equipment state and open write-ups to every assigned flight. The DG101 swap moves those conditions into another rotation, and the graph follows the same write-up and cockpit photo across its four newly blocked legs. The dispatcher and maintenance controller can compare the two plans using the same evidence.

## Product features and Relate mapping

| Surface | What it does | Relate feature or graph data it uses |
|---|---|---|
| **Home and first-run guide** | Introduces DG101, previews its blocker path, links directly to the recovery workflow, and provides MCP client setup and local activity. | Reads app health and client activity. The preview uses the same flight story and underlying graph as the dispatch board. |
| **Flights** | Search by flight, airport, or tail. Filter by status, type and day. Sort and page through scheduled flights, then open their checks. | Traverses `Flight → Aircraft → AircraftType` and evaluates required capabilities and the assigned tail's active defects. [Flights UI](src/app/public/flights.js) |
| **Fleet schedule** | Show flight legs on their aircraft rotations, departure verdicts, write-ups, and upcoming deferral deadlines. | Uses `FLOWN_BY`, `HAS_DEFERRAL`, and `WRITTEN_UP_ON` with date windows and the dispatch engine. [Schedule](src/schedule.ts) |
| **Fleet rotation board and swap finder** | Open Fleet, select a tail or flight, inspect the marked aircraft, and choose **Find swaps**. Preview a candidate to see the original and proposed rotations together. Open **Technical details** for finding codes and rule paths. | Candidates must share aircraft type and departure airport and satisfy the 45-minute minimum turn. Each candidate exchanges the remaining assignments in a transaction. A full swap clears every moved flight. A partial swap leaves at least one flight blocked or on hold. Clear the preview to see the scheduled assignments. [Board](src/app/public/tailboard.js) · [Eligibility and rollback](src/schedule.ts) |
| **Fleet forecast** | Inspect seven days from a selectable date. Pick a tail/day cell for the verdict, affected flights, reasons, and repairs due. The API and MCP support up to 14 days. | Evaluates scheduled flights on their own requirements and uses standard aircraft checks on days without flights. [Forecast](src/forecast.ts) |
| **Dispatch → Summary** | See the verdict, current aircraft and other flights on the tail. Expand **Route coverage** for the farthest diversion point, alternates, and ETOPS requirements. | Compares `ROUTE_REQUIRES` and `PLANS` against `CERTIFIED_FOR` and graph-derived lost capabilities. Follows `DEPARTS`, `ARRIVES`, and `ENROUTE_ALTERNATE` to airport records. |
| **Dispatch → Why** | Switch between the interactive 3D **Simple** view and the technical 2D **Engineer** cascade. Focus a 2D node to highlight its connected paths, or use the graph-item picker to inspect supporting detail. | Cypher cascade rounds compute affected systems. Both views use graph projections from the same dispatch report. [Story graph](src/app/storygraph.ts) · [2D renderer](src/app/public/cascade-view.js) |
| **Dispatch → Evidence** | Browse and preview cockpit photos, audio, video, work orders, notes, and rulebook pages when present. | Traverses asset links from flight, aircraft, write-up, deferral, and relief nodes. Asset bytes remain in local files. [Evidence model](#graph-model-and-data) |
| **Decisions** | Follow recent fleet-wide decisions from the board or MCP. Open a linked flight to see its decision history and citations. | The live stream reads `DECIDES` links and uses the Relate read-only follower when available. [Live feed](src/app/server.ts) |
| **Dispatch → Details and MMEL reference** | Inspect findings, modeled maintenance and operations procedures, relief variants and quantities, limitations, linked items, and source pages. Open a rule from Search or a finding. | Follows `GOVERNS`, `HAS_RELIEF`, `SELECTED_RELIEF`, `REQUIRES_PROCEDURE`, and `CITES`. Includes the source phrase and confidence for extracted cross-item links. [Reference UI](src/app/public/mel-reference.js) |
| **Dispatch → Rehearse** | Try repairing an open deferral, rectifying an open write-up, deferring it under a matching MEL item, or inspecting another tail. View the simulated verdict and changed systems. | Stages new deferrals, closures, and rectifications in a Relate transaction and rolls them back. A single-flight alternate-tail check evaluates the other aircraft directly. |
| **Ways to GO** | Find small sets of fixes and alternate tails for a blocked flight. Show when a candidate still needs a human check. | Runs bounded combinations in transactions and reuses graph-based dispatch. For timestamped flights, candidate swaps use same-type, same-airport availability. [Ways to GO](src/ways.ts) |
| **Dispatch → Recovery → Plans** | Choose the recommendation for the selected flight or schedule. Edit a compact list of repairs. Download a Markdown handoff for the plan as currently edited. | Stages repairs or rewires `FLOWN_BY` links in a temporary transaction. Rechecks affected legs and rolls back. Reuses the same baseline when comparing alternatives. [Recovery](src/recovery.ts) · [Handoff](src/app/recovery-handoff.ts) |
| **Dispatch → Recovery → Flight outcomes** | Compare scheduled, repaired, and swapped tails and verdicts. Open a cell to inspect the rules and evidence in that plan's simulated state. | Replays the selected plan inside a transaction while gathering the leg's findings and evidence paths. |
| **Dispatch → Recovery → Swap trace** | Trace connected rotations and inherited write-ups. Search the trace, preview an evidence file, and jump to a newly blocked flight. | Follows staged `FLOWN_BY`, `WRITTEN_UP_ON`, and shared airport links. Intersects connected records and text/vector hits. Search does not determine which flights are blocked. [Rotation trace UI](src/app/public/rotation-trace.js) |
| **Dispatch → Decisions** | Read decision history and reopen cited rules and documents. In local mode, record a decision with a verdict, summary, and cited records. | Commits a `Decision` with `DECIDES` and `CITES` relationships. The live feed picks up the committed record. [Tool implementation](src/agent/tools.ts) |
| **Global Search** | Find write-ups, evidence files, relief rows, and page snapshots. Open a match and see whether it matched by words, meaning, or both. | Queries Relate full-text and vector indexes. Merges rankings locally and keeps lexical search available without the embedding model. |
| **Ask DeferGraph** | Ask suggested questions about the current flight, Flights filters, or selected fleet scope. Follow links back to relevant flights or recovery plans. Typed questions are optional in local mode and need a model key. | Uses the dispatch engine for suggested answers and scoped graph tools for model answers. Only graph-backed answers are returned by the free-form workflow. |
| **Live board and MCP activity** | See new decisions, open-deferral and write-up counts, and recent local MCP client activity. | Queries a Relate read-only live follower when available. The app sends changed snapshots to the browser using server-sent events. |
| **CLI, agents and portable replay** | Script dispatch checks, inspect evidence, query a frozen release, run the judge replay, or use 17 MCP tools. | Uses the embedded Node binding, reusable Cypher queries, `:memory:` fixtures, a directory store or an inspectable `.rl` bundle depending on the caller. |

The interface uses shared verdict chips, typography, and controls across the home page and dispatch tabs. The navigation supports direct links to flights and views. Recovery breaks the work into Plans, Flight outcomes, and Swap trace, with keyboard tab navigation and a compact list of repair choices. Drag the rotation grid to orbit, and scroll to zoom. Interactive aircraft previews support arrow-key rotation and Home to reset the view. [App routes and state](src/app/public/app.js)

## Architecture

```mermaid
flowchart LR
    subgraph inputs["Data preparation"]
        PDF["Draft MMEL PDFs"] --> EX["Checksum, page extraction and relief parsing"]
        AP["Pinned airport and runway data"] --> B["Validate and build graph"]
        SC["Curated systems, simulated fleet and evidence"] --> B
        EX --> B
        B --> LOAD["Apply schema and bulk-load"]
        EMB["Local embedding model and cache"] --> LOAD
    end

    subgraph runtime["Local application"]
        UI["Browser: home, dispatch, recovery, search"] --> HTTP["Node HTTP: JSON, assets and SSE"]
        EXT["Codex, Claude and other MCP clients"] --> MCP["DeferGraph MCP tools"]
        STDIO["Standalone stdio bridge"] --> MCP
        CLI["Dispatch and evidence CLI"] --> LOGIC["Deterministic dispatch, routes, forecast and recovery"]
        HTTP --> LOGIC
        HTTP --> MCP
        MCP --> LOGIC
        HTTP --> ASSIST["Optional scoped Claude assistant"]
        ASSIST --> MCP
        ASSIST -. "Conversation and selected tool results" .-> CLAUDE["Anthropic API"]
        LOGIC --> ENGINE["Embedded Relate Node binding"]
    end

    LOAD --> DIR[("Working directory store")]
    ENGINE --> DIR
    DIR --> FOLLOW["Relate live read-only follower"]
    FOLLOW --> HTTP
    DIR --> CLONE["relate clone"]
    CLONE --> RL[("Portable .rl and SHA-256 manifest")]
    RL --> REPLAY["Judge replay against a temporary copy"]
```

The HTTP server and MCP endpoint share one embedded database connection in the running app. The browser displays the server's verdicts and evidence. The optional Claude assistant calls a scoped subset of the same tool implementations. Dispatch, recovery, the benchmark's deterministic methods, and the judge replay work without a model.

### Relate store modes

| Mode | Why DeferGraph uses it |
|---|---|
| Directory at `build/store` | The board and MCP share a writer. Dispatch decisions survive restarts. The optional CLI follower reads committed changes for the live feed. Without the follower the board reads its existing connection. |
| Portable `.rl` file | The DG101 release can travel with the repository. Judges can inspect it offline and compare its SHA-256 against the adjacent manifest. The replay runs on a temporary copy and checks the shipped hash again afterward. [Release and manifest](build/releases/) |
| In memory (`:memory:`) | The deterministic benchmark and engine tests build isolated graphs. Each scenario can stage its own deferrals and roll back. Tests of file persistence, live following, and cloning use temporary disk stores. |

Images, audio and publisher page snapshots are separate files. The graph records the links a judge follows from a verdict to those artifacts.

### Tech stack

| Layer | Implementation |
|---|---|
| Database | Relate by Neo4j `1.4.0` via `@relate/relate`, with Cypher 25, schema constraints, indexes, explicit transactions, and the corresponding Relate CLI for `clone` and live follow |
| Backend | Node.js HTTP, TypeScript, `tsx`, Zod input and dataset schemas, JSON endpoints, streaming assets, and server-sent events |
| Frontend | HTML, CSS, and native JavaScript modules. The diagrams use Canvas, project-local aircraft meshes, server-projected graph data, and keyboard-accessible controls. [UI source](src/app/public/) |
| Agents | Model Context Protocol SDK with Streamable HTTP and stdio. Optional model provider (Anthropic, OpenRouter, OpenAI or any OpenAI-compatible endpoint) for the typed assistant and CLI agent |
| Retrieval | Relate full-text and cosine vector indexes. Hugging Face Transformers runs `Xenova/all-MiniLM-L6-v2` locally with 384-dimensional, mean-pooled normalized embeddings. [Embedding implementation](src/embeddings.ts) |
| Data and media | PDF.js for positioned text extraction and page rendering. Canvas, pdf-lib, docx, Windows text-to-speech, and ffmpeg for generating the synthetic media and documents |
| Verification and packaging | Vitest, TypeScript type checking, GitHub Actions across Linux, macOS and Windows, Docker Compose with a Node 22 Debian Trixie image, and a checksum-verified `.rl` release |

Versions used by a fresh install are locked in [package-lock.json](package-lock.json). Entrypoints are in [package.json](package.json).

### Important design decisions

| Decision | Why it matters |
|---|---|
| **A deterministic engine owns the verdict.** | A rule check can be rerun from the same inputs. The browser and agents present that result and its citations. The model helps ask and explain questions. |
| **Simulate in the real graph transaction.** | A rehearsal changes the same relationships the engine reads, so adjacent flights and provenance use the simulated state. Rollback restores the baseline even when a check fails. |
| **Compare the same window across plans.** | A target-only GO can hide new blockers elsewhere. Recovery uses the baseline aircraft's future legs and the eligible replacement rotations in scope for a comparable before and after. |
| **Keep derived links traceable.** | A match retains its source phrase and confidence. High-confidence applicable links can enforce consequences. A plausible low-confidence match becomes a `HOLD` if its relevant condition cannot be confirmed. |
| **Keep retrieval separate from dispatch.** | Search finds records and labels how it matched. Graph traversal and rules determine the verdict. In Swap trace, a semantic hit highlights evidence already tied to the selected rotation. |
| **Put a single process in charge of writes.** | With the app up, MCP calls go through its endpoint. The stdio bridge opens its own store only when it cannot use the app. A second Relate process can follow committed state read-only. |
| **Record the source, rule, and artifact with the decision.** | Findings carry graph IDs and paths. Saved decisions cite graph nodes. The handoff includes both schedules, the changed verdicts, and the reasons to check. |
| **Make the judge path independent of external services.** | The curated scenario and release replay work after dependency install without model downloads, publisher PDF downloads, or paid calls. Full-data and semantic-search paths can be enabled independently. |

### Relate primitives in the code

| Primitive | Where to inspect it |
|---|---|
| Embedded `Database.open`, read-only opens, and a shared connection type | [Store wrapper](src/db.ts) · [Dispatch CLI](src/cli/dispatch.ts) |
| Uniqueness, required/type constraints, and property lookup indexes | [Cypher schema](schema/schema.cypher) |
| Parameterized `UNWIND` / `MERGE` batches in one explicit write transaction | [Graph loader](src/db.ts) |
| Cypher `EXISTS`, `COUNT`, `COLLECT` and `CALL` subqueries, and quantified paths such as `-[:DEPENDS_ON]->{0,12}` | [Dispatch and path explanation queries](src/engine.ts) · [Tool queries](src/agent/tools.ts) |
| `conn.begin()`, `commit()`, and `rollback()` for writes and counterfactuals | [Transaction helpers](src/db.ts) · [Recovery staging](src/recovery.ts) |
| `SEARCH ... FULLTEXT INDEX` and `SEARCH ... VECTOR INDEX` with rank fusion | [Search and MEL candidate ranking](src/engine.ts) · [Index definitions](schema/schema.cypher) |
| `relate serve --read-only=live` and query API | [Live follower](src/live.ts) · [Follower parity tests](tests/parity.test.ts) |
| `relate clone`, portable release, read-only CLI inspection and SHA-256 manifest | [Release CLI](src/cli/release.ts) · [Judge replay](tools/judge-check.ts) |
| `relate pull` and `relate push` over Neo4j Query API v2 | Seed a shared reference, pull one aircraft type for offline scheduling and send a single explicitly approved decision with its citations. [Transfer commands](src/cli/aura.ts) · [Scope and payload](src/aura.ts) |

### Optional Aura reference and offline sandbox

Judges can use the shipped release without an account. For a shared reference, use a dedicated Neo4j database and the Relate 1.4.0 CLI. Supply its Query API URI, username and password using the names in [.env.example](.env.example). On Aura, also set `NEO4J_DATABASE` to the instance ID, because Aura names the database after it and not `neo4j`.

```sh
npm run mmel
npm run aura:seed
npm run aura:pull -- --type B737NG
```

Seed merges both aircraft families' MMELs, reliefs, dependencies, aircraft, airports and shared reference nodes. Pull copies the chosen reference slice into a new `build/store`, adds the fictional local schedule, write-ups and deferrals, evaluates a flight, rehearses the tail swap and verifies rollback. Choose `--type A320CEO` for the Airbus slice. If the working store already exists, supply a new destination such as `--store build/boeing-station`. The pull only installs a successfully checked sandbox.

To return a decision, save it through the local `record_decision` MCP tool on the same store, review its verdict, subject and cited IDs, and select its ID explicitly. For example, `npm run aura:push-decision -- --store build/boeing-station --approve DEC-0001` sends one `DispatchDecision` with its saved citation paths. Repeated pushes of the same record use the same content-derived key. All three commands skip cleanly without credentials. A loopback Query API integration exercised the native transfers, rollback and repeat decision push. On December 11, 2026, a free Aura instance was seeded and the Boeing slice was pulled into a new local store with Relate 1.4.0: 4,016 new and 5,847 reused nodes, 9,336 new relationships. The pulled sandbox returned DG101 NO_GO, found the partial `DG-B738-03` swap and verified rollback. Saving `DEC-0001` (three citations found) and pushing it with `aura:push-decision` created one `DispatchDecision` node in Aura. A second push updated it in place (0 created, 1 updated).
| Custom domain MCP tools over the embedded store, with a read-only Cypher escape hatch | [Tool schemas](src/agent/tools.ts) · [MCP server](src/mcp/server.ts) |

[Relate documentation](https://relatedb.ai/docs/) · [Storage layouts](https://relatedb.ai/docs/guides/storage/choose-a-store-layout/) · [Cypher search](https://relatedb.ai/docs/reference/cypher/search/)


## Graph model and data

```mermaid
flowchart LR
    F["Flight"] -->|FLOWN_BY| A["Aircraft"]
    F -->|DEPARTS, ARRIVES, ENROUTE_ALTERNATE| AIR["Airport"]
    F -->|ROUTE_REQUIRES and PLANS| CAP["Capability"]
    A -->|CERTIFIED_FOR| CAP
    A -->|OF_TYPE| TY["AircraftType"]
    A -->|HAS_DEFERRAL| D["Deferral"]
    W["TechLogEntry"] -->|WRITTEN_UP_ON| A
    W -->|RESULTED_IN| D
    D -->|INOP_UNIT| S["System"]
    D -->|AGAINST| M["MelItem"]
    S -->|DEPENDS_ON| S2["Prerequisite system"]
    S -->|REQUIRED_FOR| CAP
    M -->|GOVERNS, REQUIRES_OPERATIVE, CONSIDERS_INOP| S
    M -->|PROHIBITS| CAP
    M -->|HAS_RELIEF and SELECTED_RELIEF| R["Relief"]
    R -->|REQUIRES_ITEM or CONSIDERS_INOP_ITEM| M2["Related MEL item"]
    R -->|ON_PAGE| P["Page snapshot Asset"]
    M -->|CITES| SRC["Source"]
    P -->|PAGE_OF| SRC
    E["Evidence Asset"] -->|ATTACHED_TO| W
    E -->|RECORDED_ON| F
    E -->|EVIDENCES| D
    DEC["Decision"] -->|DECIDES| F
    DEC -->|CITES| E
```

| Subgraph | Nodes, edges, and important properties |
|---|---|
| Fleet and schedule | `AircraftType` identifies B737NG or A320CEO. Aircraft have certifications and open defects. Flights have dated IDs, status and UTC timings. `FLOWN_BY` is the assignment edge changed during a schedule swap. |
| Defects | `TechLogEntry` records a report and the affected system context. An applicable deferral is linked by `RESULTED_IN`. `Deferral` links the tail, governing item, and inoperative installed unit, with discovery, due, and status data. |
| System dependencies | `DEPENDS_ON {group}` represents alternate units as alternatives within a group. A dependent system needs at least one operative unit in each required group. `REQUIRED_FOR` links working systems to operational capabilities. |
| MEL and relief | `AtaChapter`, `MelItem`, `Relief`, `RepairCategory`, and `Procedure` carry applicability, installed and required counts, interval, remarks and modeled conditions. `HAS_RELIEF {order}` preserves row order. `SELECTED_RELIEF` links a curated item to the applicable extracted row. `REQUIRES_PROCEDURE {order}` preserves the `M` and `O` sequence. |
| Routes | `Airport` records are linked to the pinned OurAirports source. `ENROUTE_ALTERNATE` holds nearest-distance and critical-alternate context. `ROUTE_REQUIRES` stores farthest diversion distance and time. `PLANS` records whether a capability came from the plan or route calculation. |
| Evidence and provenance | `Asset` stores a relative path, MIME type, byte size, SHA-256, and searchable caption, transcript, or document text. `SHOWS` connects a file to a system. A `Relief` object's `ON_PAGE` edge resolves its page image. `PAGE_OF` resolves the publisher source. |
| Decision history | A local `Decision` records the verdict, summary, date and author. `DECIDES` links the subject, which can be a flight, tail, write-up or deferral. `CITES` links the graph records used to support it. |

### Source data and coverage

| Source | Contents and provenance |
|---|---|
| Boeing 737NG | Boeing B-737 MMEL Revision 63 draft dated February 10, 2026, 332 PDF pages. Applies to modeled 737NG variants from -600 to -900ER. |
| Airbus A320ceo | FAA A318/A319/A320/A321 MMEL Revision 31 draft, 452 PDF pages. The included table pages are stamped Revision 30. |
| Airports and runways | Committed data derived from a pinned public-domain OurAirports commit. The generator retains 2,483 large and medium airports with scheduled service and a paved runway of at least 6,000 ft. The graph connects the relevant airports for the demo routes. |
| Curated system model | Reviewed mappings for systems such as electrical, pneumatic, air conditioning, hydraulics, autoflight, anti-ice, reversers, fuel and navigation. The mappings use the source MMEL item numbers. |
| Simulated fleet and evidence | Ten fictional aircraft and 65 flight records in the full demo. The 14 bundled synthetic evidence files include voice notes, deck photos, a caution video, work orders and handoff notes. |

| Full dataset | B737NG | A320ceo | Total |
|---|---:|---:|---:|
| MMEL items | 851 | 586 | 1,437 |
| Relief rows | 1,116 | 1,561 | 2,677 |
| Curated MEL items | 15 | 14 | 29 |
| Curated modeled systems | 42 | 47 | 89 |

A validated full demo build has **8,455 nodes** and **21,419 relationships**. When the local embedding model is available, it has **3,400 embeddings**. These counts describe the demo dataset with the full MMELs, before additional local decisions.

[Source URLs and pinned PDF hashes](tools/mmel-documents.ts) · [Curated rule mapping](docs/mmel-mapping.md) · [Airport snapshot and provenance](data/airports.json) · [Synthetic evidence manifest](data/assets.json)

### Build pipeline and derived rules

1. `npm run mmel` fetches the two publisher PDFs and checks their SHA-256 hashes. The extractor reads positioned words using each page's table headers. It removes the diagonal draft watermark, extracts item and relief rows, and renders relevant page snapshots. PDFs, extracted JSON and images are generated locally under `sources/`.
2. The dataset loader combines the verified MMEL layer with the committed curated model, simulated fleet, and evidence. It filters out irrelevant applicability such as 737 Classic or A320neo-only rows. The build checks curated category and counts against the applicable extracted row when data is available.
3. The parser turns modeled remarks into structured conditions. Examples include ETOPS and icing exclusions, CAT IIIA restrictions, and maintenance and operations flags. It retains lettered conditions, flight-level limits, and flight-count repair limitations in the relief record. The reference shows these alongside the full remarks so a reviewer can check the conditions outside the core simulation.
4. The cross-item resolver turns phrases such as “APU generator operates normally” into candidate links. It rewards distinctive terms, understands title acronyms, distinguishes systems from their indications, and asks for stronger evidence across ATA chapters. Its source phrase and confidence stay attached to the relationship.
5. After applying constraints and indexes, the loader writes parameterized batches in one explicit transaction. The optional local embedding step adds or reuses vectors for reliefs, evidence assets, and tech-log entries. A checkpoint persists the working graph.

| Extracted link | High confidence, at least 0.85 | Lower confidence |
|---|---:|---:|
| `REQUIRES_ITEM` | 217 | 245 |
| `CONSIDERS_INOP_ITEM` | 54 | 20 |

The 536 cross-item links are a snapshot of the full build. A high-confidence applicable prerequisite can block dispatch. A high-confidence “considered inoperative” link can add equipment to the cascade. A relevant lower-confidence link generates a human check when it could affect the outcome. For example, the generated A320 model connects `36-11-08` to APU leak detection `36-22-17` and from there to APU air supply `36-12-01`.

[Build orchestration](src/build.ts) · [Dataset and constraints](src/dataset.ts) · [MMEL parser](src/mmel.ts) · [Cross-item resolver](src/links.ts) · [Extraction](tools/extract-mmel.ts) · [Synthetic evidence generator](tools/make-assets.ts)

### From a defect to a verdict

1. **Resolve the context.** A flight supplies the assigned tail, departure date, and required capabilities. A check before departure evaluates deferral validity on the departure date. A later explicit evaluation date takes precedence. A standard aircraft check can receive a capability list directly.
2. **Find the inoperative set.** Open deferrals seed the cascade. Cypher evaluates considered-inoperative rules and shared system dependencies until no new units are added. Each result keeps its originating cause and cascade round.
3. **Check the relief and route.** Check open write-ups, whether an associated deferral covers the reported unit, expiry, relief prerequisites, minimum operative equipment, uncovered essential systems, and capability loss or missing certification. A beyond-120 ETOPS requirement also requires ETOPS. Category B, C, and D intervals are 3, 10, and 120 days after discovery. Category A uses the modeled item interval where present, with a zero-day default. Remaining source-specific limits are shown in the relief record for review.
4. **Explain the outcome.** `NO_GO` means a blocking rule fired. `HOLD` means human confirmation is required before release. `GO` means no modeled blocker or hold was found. The result includes finding codes, graph paths, lost capabilities, inoperative units, open deferrals, and maintenance steps before operations steps. Saved decision verdicts are a separate set of labels for the user's record.

| Finding type | Codes |
|---|---|
| Deferral deadline | `DEFERRAL_EXPIRED`, `DEFERRAL_DUE_TODAY` |
| Unresolved or mismatched write-up | `OPEN_WRITE_UP`, `WRITE_UP_NOT_ADDRESSED` |
| Relief and equipment | `PREREQUISITE_INOPERATIVE`, `BELOW_MINIMUM_EQUIPMENT`, `NO_MEL_RELIEF`, `CONSIDERED_INOPERATIVE`, `CHECK_CONDITION` |
| Route and aircraft approval | `CAPABILITY_LOST`, `CAPABILITY_NOT_CERTIFIED` |

The possible capability IDs are `ETOPS`, `ETOPS_BEYOND_120`, `RVSM`, `CAT_IIIA`, and `KNOWN_ICING`. The board maps them and the finding codes into plain-language explanations. [Engine](src/engine.ts) · [Plain-language projection](src/app/plain.ts)

### Route, recovery, and search internals

- **ETOPS geometry.** The route calculation samples the great circle in approximately 10-nautical-mile steps. It finds the nearest adequate airport at every sample, then uses the farthest of those distances and a modeled one-engine speed. For DG101 the limiting point is about 1,005 nautical miles or 151 minutes from an adequate airport at 400 knots. This puts the modeled route beyond 120 minutes. Route-derived capabilities still apply if omitted from the planned set. The calculation uses still-air geometry. Weather, fuel planning and operational alternate approval remain outside the model. [Route implementation](src/route.ts) · [Airport import](tools/fetch-airports.ts) · [14 CFR ` 121.161](https://www.ecfr.gov/current/title-14/chapter-I/subchapter-G/part-121/subpart-I/section-121.161)
- **Swap eligibility.** Timestamped candidate tails must be of the same type and on the ground at the departure airport in time. A rotation swap exchanges the subsequent scheduled legs. Each moved leg is evaluated against its new aircraft. The `swap_options` result describes whether all, some, or none of the moved legs can go. The single-flight `check_flight` override answers a different question and returns the proposed tail's verdict for that flight. [Schedule and swap logic](src/schedule.ts)
- **Bounded repair search.** Ways to GO explores sets of up to two repairs by default and considers alternate tails. Schedule Recovery evaluates up to three repairs per plan and 60 repair trials. It reports when the search is limited. The flight recommendation prioritizes the selected flight's verdict and fewer steps. The schedule recommendation compares plans that reach the best target verdict, maximizing the count that can go, then minimizing NO-GO and newly blocked legs. [Ways to GO](src/ways.ts) · [Recovery ranking](src/recovery.ts)
- **Grounded retrieval.** Equipment candidates first follow exact graph links from the write-up or system. Search adds relief, write-up, and evidence matches from Relate's full-text and optional cosine vector indexes. Reciprocal rank fusion combines the ranked results. `open_asset` returns images as images and documents or voice notes as text. In Swap trace, each hit stays tied to graph evidence for an actual blocker in the simulated rotation. [Search, evidence and dispatch](src/engine.ts)
- **Committed state versus rehearsals.** A saved decision is a cited record. A rehearsal can stage repairs, deferrals or new assignments for evaluation and always rolls them back. The public app suppresses persisted decisions and free-form model calls. It still supports keyless suggestions, search, evidence and rolled-back recovery. [Public-mode tests](tests/app.test.ts)

The handoff models an exchange between dispatch and maintenance control in an explicitly marked simulation. [FAA AC 120-125](https://www.faa.gov/documentLibrary/media/Advisory_Circular/AC_120-125.pdf#page=30)

## Agents and MCP

### Choose how to connect

| Mode | Endpoint or entrypoint | Credentials and behavior |
|---|---|---|
| **Keyless in-app suggestions** | **Ask DeferGraph** in the dispatch board | Graph-backed verdict, recovery, blocked-flight, and fleet-impact answers. Uses the current app scope and works in the public demo. |
| **Free-form in-app assistant** | **Ask DeferGraph** with a model key (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY` or `LLM_API_KEY`) in the local server environment | Uses the configured provider and model from the local app. Flight scope binds the selected ID. Flights and Fleet use the board window and applicable filters. Tools are read-only and scoped. The server requires a successful tool call from that turn before returning the answer. It prevents parallel tool use and caps tool rounds. |
| **External MCP client** | `http://localhost:4173/mcp` (**Streamable HTTP**) | DeferGraph needs no MCP API key for local use. The client uses its own model or signed-in account. The app owns the graph connection and records local client activity. In public mode the MCP transport is stateless and committed write tools are refused. |
| **Stdio bridge** | `node bin/defergraph-mcp.mjs` or `npm run mcp` | Uses the same 17 tools. On first call it forwards to the app if available. Otherwise it opens the configured store locally. The launcher works outside the repository cwd when invoked by absolute path. |
| **CLI agent** | `npm run agent` | DeferGraph starts a stdio MCP client and uses the configured provider (default model Claude Opus 5.5 on Anthropic, `openrouter/auto` on OpenRouter), with extended reasoning where supported. Can pass images from `open_asset`. It supports an interactive prompt, a one-shot request and offline playback of stored JSONL transcripts. |

The typed assistant and CLI agent send conversation and selected tool results to the configured provider. Setting a key is an opt-in for these modes. Set `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, or `LLM_API_KEY` with `LLM_BASE_URL` and `LLM_MODEL` for any OpenAI-compatible server; see [`.env.example`](.env.example). The CLI uses the full MCP tool set and saves transcripts in `build/agent-transcripts/`. Both the CLI and external MCP clients can record a decision when asked and connected to a local writable app or store.

**Model key for judges (optional).** Verdicts, the judge replay, suggested questions and the hosted demo need no key. Typed questions, `npm run agent` and `npm run bench:llm` call a model with your own key. Copy `.env.example` to `.env`, or export the variable in your shell, and set one key. For OpenRouter: `OPENROUTER_API_KEY=...` and optionally `LLM_MODEL=anthropic/claude-sonnet-4.5`. Without `LLM_MODEL` the defaults are Claude Opus 5.5 on Anthropic and `openrouter/auto` on OpenRouter. The benchmark comparison below used `anthropic/claude-sonnet-4.5` through OpenRouter. The hosted demo has typed questions turned off, so there is nowhere to enter a key there.

[Tool definitions](src/agent/tools.ts) · [Scoped assistant](src/agent/dispatch.ts) · [CLI agent and transcripts](src/agent/run.ts) · [Agent system prompt](src/agent/prompt.ts)

### Connect Codex or Claude

Start the dispatch board first, then run the registration command for your client.

```sh
codex mcp add defergraph-app --url http://localhost:4173/mcp
claude mcp add --transport http defergraph-app http://localhost:4173/mcp
```

Enable the server in a new session and ask it to check `DG101-20261130`. **Connect Codex or Claude** on the home page shows setup and recent local tool calls. For a desktop client that takes a command and arguments, adapt the following stdio setup with your own absolute path. [Project MCP configuration](.mcp.json)

```json
{
  "mcpServers": {
    "defergraph": {
      "command": "node",
      "args": ["C:/path/to/defergraph/bin/defergraph-mcp.mjs"],
      "env": { "DEFERGRAPH_TODAY": "2026-11-29" }
    }
  }
}
```

Use one writer per store. Connect through the running app if it already owns `build/store`. A standalone bridge that opened the store before the board started must be closed before starting the board against that same directory.

### All 17 MCP tools

Inputs below are the common arguments. The `tools/list` response provides the exact JSON schema. `asOf` and `from` are ISO dates. Tools use graph IDs such as `DG101-20261130`, `DG-B738-01`, `TL-0003` and `DEF-0001`. MEL item IDs in graph citations include the aircraft type, for example `B737NG/24-01-02`.

| Tool | Inputs | What it returns or changes |
|---|---|---|
| `fleet_overview` | Optional `asOf` | Aircraft verdicts, open defects and deferrals, lost capabilities, and upcoming flights. |
| `fleet_schedule` | Optional `from`, `days` (1–7, default 3), `flightIds`, `aircraftId` | Window of per-tail legs and verdicts, with UTC timings. |
| `fleet_forecast` | Optional `from` and `days` (1–14, default 7) | Daily verdict, reasons, due deferrals, and relevant flights per tail. |
| `check_flight` | `flightId`, optional `onAircraft` and `asOf` | A specific flight's verdict, effective check date, findings, procedures, and graph paths. An alternate aircraft changes the evaluated tail for this call. |
| `check_aircraft` | `aircraftId`, optional `capabilities` and `asOf` | A standard or capability-specific tail assessment. |
| `route_check` | `flightId` | Route distance, critical diversion point, alternates, and capabilities the route demands. |
| `rehearse_changes` | `flightId` or `aircraftId`, optional `defer`, `repair`, `rectify`, `capabilities` and `asOf` | Before/after verdicts, changed systems and capabilities, and the evaluated report. Deferrals accept `melItem`, optional `unit` and `techLogId`. Each change list accepts up to six entries. The transaction rolls back. |
| `ways_to_go` | `flightId`, optional `asOf` | Small repair sets and single-flight alternate tails, including whether a candidate still needs a check. |
| `swap_options` | `flightId` | Timing-eligible same-type tails, the legs each would exchange, and outcomes under the staged assignments. |
| `compare_recovery` | `flightId`, optional `asOf`, `traceSwap` and `query` | Baseline, affected legs, plan ranking and search limits. With `traceSwap`, returns rotations, inherited blockers, evidence and search matches. |
| `find_mel_items` | `aircraftId` and at least one of `techLogId`, `system` or `text` | Exact equipment matches followed by retrieval candidates for that type, with unit codes usable in a rehearsal. |
| `mel_item` | `aircraftType` and `item` | Relief rows, quantities, citations, declared procedures, linked items, restrictions, and available page assets. |
| `get_evidence` | `subjectId` | Files connected to a flight, aircraft, write-up or deferral, with the path that connects each file. |
| `search` | `query`, optional `aircraftType` and `limit` (1–20 per group) | Grouped write-up, evidence, relief and page hits, labeled words, meaning or both as applicable. |
| `open_asset` | `assetId` | File metadata and either image content, searchable document text, a transcript, or a description. |
| `record_decision` | `subjectId`, `verdict`, `summary`, `citedIds` | **Commits** a cited decision in local mode. Accepts `GO`, `NO_GO`, `DEFER_AND_GO` or `HOLD_FOR_ENGINEERING`. Returns the new ID and unresolved citation IDs. |
| `run_cypher` | `query` and optional scalar `params` | Columns, up to 50 rows and a truncation indicator. Relate must classify the query as read-only. The tool rolls back its transaction. |

`record_decision` is the only MCP tool that commits a change. The MCP server marks read tools as read-only in their annotations. The tool dispatcher validates inputs with Zod and enforces the public-mode write restriction. Tool output consists of structured JSON text and, where applicable, MCP image blocks. [MCP transport and response format](src/mcp/server.ts) · [HTTP sessions](src/app/mcp-http.ts)

### Example investigation for an agent

| Order | Tool call | What to keep in the answer |
|---:|---|---|
| 1 | `check_flight({"flightId":"DG101-20261130"})` | Scheduled tail, effective date, verdict, relevant finding codes and graph paths. |
| 2 | `compare_recovery({"flightId":"DG101-20261130","asOf":"2026-11-29"})` | The baseline and both recommendations, with the target flight's verdict and schedule-wide counts. |
| 3 | `compare_recovery({"flightId":"DG101-20261130","asOf":"2026-11-29","traceSwap":"swap:DG-B738-03","query":"GEN 1 DRIVE"})` | The write-up, newly blocked flight IDs, affected assignments and evidence file IDs. |
| 4 | `open_asset({"assetId":"AST-0008"})` | The linked cockpit photo and its caption. |
| 5 | `mel_item({"aircraftType":"B737NG","item":"24-01-02"})` | Relevant relief, conditions, evidence and source page in the full-data build. |

Use graph IDs from the tool output. Explain a `HOLD` as a condition to verify. Identify simulated and scheduled outcomes in the answer. Call `record_decision` only when asked to create a record, and check its `notFound` list for unresolved citations.

To try DeferGraph's own CLI agent, set a model key (for example `OPENROUTER_API_KEY`) in the shell or `.env` first. The replay command reads an existing transcript without credentials.

```sh
npm run agent -- --today 2026-11-29 "Why is DG101-20261130 blocked, and which repair plan helps the most flights?"
npm run agent
npm run agent -- --replay build/agent-transcripts/YOUR_FILE.jsonl
```

## Benchmark and evidence

**Current evidence.** The deterministic pilot contains 12 frozen simulations, six per aircraft type. The answer keys were written from the cited draft MMEL pages before the comparison (see [tool disclosure](#license-scope-and-ai-disclosure)). Scenario facts and schedules are synthetic. The GO controls assume any procedural conditions outside the model are satisfied.

| Method on the frozen pilot | Cases | GO on a NO-GO key | NO-GO or HOLD on a GO key | Errors | Correct |
|---|---:|---:|---:|---:|---:|
| Per-item lookup | 12 | 4 | 0 | 0 | 8/12 |
| DeferGraph engine | 12 | 0 | 0 | 0 | 12/12 |

Per-item lookup checks each deferral in isolation and returns GO only if each check returns GO. The engine evaluates the combined state. The pilot covers four combination cases, two capability cases, two expiry cases, and four GO controls. It counts a HOLD as a non-clearance. Its results measure behavior against these fixed scenario keys.

**Model comparison (optional, one model).** On 11 December 2026 the same 12 scenarios were run through `anthropic/claude-sonnet-4.5` via OpenRouter, three runs each (36 answers per row). The model was given the scenario facts and the full MMEL remarks, with and without DeferGraph's read-only graph tools.

| Method | Runs | GO on a NO-GO key | NO-GO on a GO key | Correct |
|---|---:|---:|---:|---:|
| Model, no tools | 3 | 4 of 36 | 3 of 36 | 29/36 (80.6%) |
| Model + graph tools | 3 | 0 of 36 | 0 of 36 | 36/36 (100%) |

Read this with care. It is one model, three runs and 12 scenarios whose keys are not yet independently reviewed. The tool-assisted rows were produced after a first run exposed a gap: `rehearse_changes` could not take a deferral's discovery date, so the model could not test the two expiry cases. The tool and the harness prompt were fixed and the benchmark was rerun. The scenarios and keys were not changed. The model without tools was inconsistent: it cleared both expiry cases in two of three runs and always returned NO-GO on control BN-007, which asks it to judge modification-dependent relief. Per run it used about 17k input tokens and 61 s without tools, and about 154k tokens and 101 s with them. [Per-run answers](bench/results/llm-graph-20261211.json) · [Without tools](bench/results/llm-20261211.json)

**Source audit.** `npm run bench:citations` checks the scenario freeze and publisher PDF hashes, re-extracts both documents in a temporary directory, and verifies the item/page references. A passing run verified **14 citations across 12 cases**. Citation verification establishes where the rules came from. Independent review of the interpretations and expected verdicts is pending.

[Scenarios](bench/scenarios/) · [Freeze hash](bench/FROZEN.sha256) · [Per-case results](bench/results/) · [Results table](bench/RESULTS.md) · [Evaluation design](bench/README.md) · [Citation audit](tools/check-bench-citations.ts)

### Real incident reports

We reviewed 33 NASA ASRS reports about combined deferrals or operating restrictions, froze 21 reporter-attributed outcomes and logged 12 exclusions. Only three cases could be replayed with the modeled inputs. Both the graph engine and per-item lookup flagged one and missed two. Both caught a bleed-valve icing restriction and missed a conditional pack/bleed conflict and an antiskid CAT III restriction. Eighteen cases needed equipment, operator procedures or flight conditions outside the model. These voluntary reports have no independent adjudication or GO controls. Reproduce with `npm run bench:asrs` after fetching the MMELs. [Selection, exclusions and result table](bench/holdout-asrs/README.md) · [Frozen inputs](bench/holdout-asrs/cases.json) · [Case results](bench/holdout-asrs/results.json)

### MMEL equipment-link evaluation

100 sampled mentions were labelled using the pinned draft manuals with the linker's predictions hidden. Eleven mentions lacked a single verifiable target. The frozen test split contains 48 mentions, of which 42 had scorable labels. On these, 21 of 30 proposed links matched the exact labelled ATA item (**70.0% precision**). The linker found 21 of 38 labelled equipment targets (**55.3% recall**). Among its 19 high-confidence links, 14 were correct (**73.7% precision**). The six unresolved test mentions are excluded from all three denominators.

These are **source-page-labelled** results on a stratified sample of extracted mentions. They measure target selection after extraction. Parent and child item numbers count as distinct targets. Independent human review is pending. Reproduce with the full MMEL extracts and `npm run eval:links -- --split test --no-write`. [Labels and method](data/gold/README.md) · [Freeze](data/gold/FROZEN.sha256) · [Evaluator](tools/eval-links.ts)

### Inspect the pilot evidence

The blind reviewer packet contains the 12 fictional cases, links to the cited MMEL pages and a blank worksheet. Each frozen scenario records its source, assumptions and expected verdict. [Reviewer packet](bench/REVIEW-PACKET.md) · [Frozen scenarios](bench/scenarios/) · [Answer-key corrections](bench/CHANGELOG.md)

Run the benchmark and citation check with the full MMELs.

```sh
npm run mmel
npm run bench:citations
npm run bench
```

`npm run bench` writes fresh deterministic JSON runs and a results table under `bench/`. An optional `npm run bench:llm` compares the same scenario and source remarks with and without read-only graph tools. It requires a model key from any supported provider and defaults to three runs per configuration. Its results are reported separately from the deterministic pilot table above.

## Developer reference

### Full-data build

Node.js 22 or 24 is recommended. The container uses Node 22. On Linux the native Relate binding requires glibc 2.39 or newer. Install the [Relate CLI](https://relatedb.ai/docs/get-started/install/) separately to use the live follower and release commands.

```sh
npm ci
npm run mmel
npm run build:graph
npm run app
```

The MMEL step obtains the draft sources, verifies their checksums, and builds the extracted data and page images. The first semantic-search build fetches a local embedding model. Subsequent builds can reuse the model and the committed vector cache. If the model fetch fails, the build still works and search uses text.

**Store rebuilds replace their output.** `npm run build:graph` replaces `build/store` by default, including decisions saved there. Stop the process that owns the store before rebuilding. Use `--out build/review-store` for an isolated build, then point `DEFERGRAPH_STORE` at it before starting the server. Add `--no-mmel --no-embeddings` for a bundled-data build without those downloads.

### Docker

```sh
docker compose up --build
```

Open the [landing page](http://localhost:4173/) or check [app health](http://localhost:4173/api/health). The image contains the Relate CLI and tries to build the full dataset. Its fallback is the curated layer. The `store` named volume preserves decisions across restarts. The `build/releases` directory is mounted from the checkout. `docker compose down` stops the stack. Removing the named volume also removes its saved decisions.

The default local app binds to loopback. When hosting the demo, set `DEFERGRAPH_PUBLIC=1` and use a generated demo store. In this mode, persisted decisions and free-form Claude questions are disabled. The app still owns a Relate writer connection to stage and roll back rehearsals. Treat a local writable endpoint as a development service for trusted clients.

[Container configuration](Dockerfile) · [Compose file](docker-compose.yml) · [Environment template](.env.example)

### Runtime configuration

| Setting | Effect |
|---|---|
| `DEFERGRAPH_TODAY` | Board default is `2026-11-29` for the curated scenario. Standalone agent and generic MCP dates default to the current UTC day when unset. The project MCP config pins the demo date. |
| `DEFERGRAPH_STORE` | App and stdio store path. Defaults to `build/store`. CLI dispatch, evidence and release accept an explicit `--store`. |
| `HOST`, `PORT` | HTTP listener address and port. Defaults are `127.0.0.1` and `4173`. |
| `RELATE_BIN`, `FOLLOWER_PORT` | Optional Relate executable and app follower port. The follower defaults to port `7490`. |
| `DEFERGRAPH_PUBLIC=1` | App public mode. Rejects committed writes, disables typed model calls and hides the local MCP client feed. Recovery rehearsals still work. |
| `DEFERGRAPH_APP_URL` | HTTP target for the stdio bridge. Defaults to the local app URL derived from `PORT`. |
| `DEFERGRAPH_ROOT` | Override project-relative asset lookup for the standalone MCP server. |
| `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `LLM_API_KEY` | Optional local free-form assistant, CLI agent and paid benchmark calls. One is enough; `LLM_PROVIDER` and `LLM_BASE_URL` select other OpenAI-compatible servers. Export it for a regular shell launch, or use the Compose environment file. Keep actual keys out of the repo. |
| `LLM_MODEL` | Model id for the assistant, CLI agent and `bench:llm`. Defaults to `claude-opus-5-5` on Anthropic and `openrouter/auto` on OpenRouter. |
| `BENCH_MODEL` | Override the model for `bench:llm` only. |
| `FFMPEG` | Optional ffmpeg executable override when regenerating synthetic demo assets. |

### HTTP and app routes

The browser entrypoints are `/` and `/app`. The dispatch UI uses hash links in the form `#/dispatch/<aircraftId>/<flightId>/<tab>`. Example tabs are `summary`, `why`, `evidence`, `details`, `rehearse`, `recovery`, and `decisions`. `#/flights` and `#/fleet` open the two fleet views. The assistant also has a direct dispatch route.

| Method and path | Purpose |
|---|---|
| GET `/api/health` | Build version, frozen scenario date, store and follower status, entity counts, available sources, and model settings. |
| GET `/api/fleet` | Fleet and current defect state. |
| GET `/api/schedule?from=YYYY-MM-DD&days=3` | Schedule rows and evaluated legs. The window is limited to 1–7 days. |
| GET `/api/forecast?from=YYYY-MM-DD&days=7` | Per-aircraft, per-day verdicts and repair deadlines. The window is limited to 1–14 days. |
| GET `/api/flight/:id` | Flight report, graph projection, related evidence, decisions and route data. Optional `on` evaluates another tail. |
| GET `/api/route/:id` | Route geometry, planned and required capabilities, and alternate airport records. |
| GET `/api/defects/:aircraftId` | Open deferrals and write-ups for the target tail. |
| GET `/api/ways/:id` and `/api/swaps/:id` | Bounded single-flight options and timestamped rotation swap results. |
| GET `/api/recovery/:id` | Recovery comparison. Add `plan` to inspect a plan, `plan` and `leg` for one affected flight, or `plan` and `format=handoff` for the Markdown download. Use `plan` with `format=trace` and optional `q` for a swap trace. |
| GET `/api/mel?type=B737NG&item=24-01-02` | MEL and relief detail with linked records and evidence. |
| GET `/api/search?q=GEN%201%20DRIVE` | Grouped search results. Optional `type` filters aircraft-specific MMEL rows. |
| GET `/api/asset/:id` | Serve a graph-linked evidence file from the checkout. |
| POST `/api/rehearse` | Evaluate temporary changes to the selected flight's aircraft. The body takes `flightId` and optional `repair`, `rectify`, and `defer` lists. |
| POST `/api/assistant` | Suggested or optional free-form answers with flight, Flights, or Fleet scope. The flight-specific route also supports the earlier request shape. |
| POST `/api/decide` | Commit a cited decision in local mode. |
| GET `/api/live` | Server-sent events for decisions, defect counts, and applicable MCP activity. |
| `/mcp` | Streamable HTTP endpoint exposing the 17 domain tools. |

This `POST /api/rehearse` request tries the three repairs on DG101's scheduled aircraft.

```json
{
  "flightId": "DG101-20261130",
  "repair": ["DEF-0001", "DEF-0002"],
  "rectify": ["TL-0003"]
}
```

The response contains `verdictBefore`, `verdictAfter`, `rolledBack`, changed equipment and capabilities, and the updated story graph. Use `GET /api/recovery/DG101-20261130` for the same plan's effects across the whole schedule. Use MCP `rehearse_changes` for a tail-only evaluation.

[HTTP implementation](src/app/server.ts) · [Browser routing](src/app/public/app.js) · [HTTP integration tests](tests/app.test.ts)

### CLI and Relate queries

```sh
npm run dispatch -- --flight DG101-20261130
npm run --silent dispatch -- --flight DG101-20261130 --json
npm run dispatch -- --flight DG101-20261130 --what-if 24-01-02:IDG-1
npm run evidence -- DEF-0001
npm run evidence -- --search "drive light high temperature"
```

`dispatch` uses exit status `0` for GO, `1` for NO-GO, `2` for HOLD and `3` for usage or runtime errors. A verdict command can return a nonzero status even when the simulation ran successfully. Ordinary dispatch/evidence CLI queries open the store read-only. For CLI what-ifs, use a store that is free for the CLI to open as its writer. The evidence CLI's search uses the text index. The app and MCP can add local meaning search.

Use Relate's own CLI to inspect the bundled release directly.

```sh
relate -d build/releases/DG101-20261130.rl --read-only "MATCH (f:Flight {id: 'DG101-20261130'})-[:DEPARTS]->(a:Airport) RETURN f.id AS flight, a.id AS origin, f.to AS destination"
relate -d build/releases/DG101-20261130.rl --read-only "MATCH (t:TechLogEntry {id: 'TL-0003'})-[:WRITTEN_UP_ON]->(a:Aircraft) RETURN t.id AS writeUp, a.id AS tail"
```

Use the release command to export from the working store. Use the separate read-only follower to observe the working store live.

```sh
npm run release -- --flight DG101-20261130 --as-of 2026-11-29
relate serve -d build/store --read-only=live --http 7474 --auth none
```

Use the live query endpoint on your local machine. The release command uses `relate clone`, verifies the frozen graph through the CLI, and writes the `.rl` with a JSON manifest containing its hash, check date, verdict, and finding codes. It writes to `build/releases/<flight-id>.rl`, so avoid regenerating the submitted case from a different store when reproducing the judge replay.

### Verification and troubleshooting

| Command | What it verifies |
|---|---|
| `npm run judge:check` | Frozen release hash, recommended plans, affected flights, cockpit evidence, and original assignment/verdict parity after rollbacks. |
| `npm run check` | TypeScript checks, dataset validation, and Vitest. The full MMEL tests need extracted source data. Some tests require the embedding model or Relate CLI. |
| `npm test -- tests/app.test.ts -t 'public'` | Public-mode decisions, rolled-back rehearsals, recovery handoff, swap trace, and MCP reads and writes. |
| `npm run bench:citations` | Freeze integrity, original publisher hashes, and replayable item/page evidence. Run after fetching both documents. |
| `npx tsx tools/mcp-smoke.ts` | Stdio launcher from a different working directory, tool listing, flight check and retrieval. Start the app or build a standalone store first. |
| `npx tsx tools/mcp-http-smoke.ts` | Tool listing and a decision through MCP HTTP. This **records a sample decision** on a running local store. Use a disposable demo store. |
| `npm run live:check` | Receipt and timing of a new committed decision through the native Relate read-only follower. Requires the Relate CLI. |
| `npm run timing` and `npm run verify` | Generate environment-specific timing and verification reports. Run from the repository root. |

On December 10, 2026, `npm run check` passed **181 tests across 18 files** on Windows with the Relate CLI available. Type checking passed and the full-data graph validator reported zero errors. The CI definition also includes platform jobs and a Linux container smoke test. [CI](.github/workflows/ci.yml) · [Test suites](tests/) · [Timing report](docs/timing.md) · [Earlier verification report](docs/verify.md)

| Symptom | Check |
|---|---|
| The store is locked | Stop the duplicate writer. With the app running, use its `/mcp` endpoint. |
| The curated build shows only a subset of MMEL items or no publisher page image | Run `npm run mmel` and rebuild without `--no-mmel`. The bundled synthetic assets remain available in the curated path. |
| Search shows word matches only | Confirm the embedding model is available in `build/models/` and the store was built with embeddings. Text retrieval remains usable offline. |
| Health shows `live: "writer"` | The optional Relate CLI follower is unavailable. Check `RELATE_BIN`, the working store format, and the follower port. |
| DG101's replay results differ after rebuilding a graph | Use `npm run judge:check` against the shipped release and manifest. Interactive stores may use a different data layer or include local decisions. |
| Free-form Ask is unavailable | Use the keyless suggested questions, or start the local app with a model key. Public mode disables free-form calls. |

### Data and evidence maintenance commands

| Command | What it prepares |
|---|---|
| `npm run airports` | Rebuilds the pinned airport and runway snapshot with source checksums. Ordinary judge runs use the committed snapshot. |
| `npm run assets` | Regenerates bundled synthetic evidence from the asset manifest. Audio and video generation use Windows text-to-speech and ffmpeg. Ordinary judge runs use the committed files. |
| `npm run bench:freeze` | Writes the benchmark's scenario hash after case definitions and labels are ready. Preserve prior result files when producing a reviewed revision. |
| `npm run gold:sample` and `npm run gold:freeze` | Create the deterministic review sample for remark-to-equipment links and freeze it after labeling. |
| `npm run eval:links -- --split test --no-write` | Compare the resolver against the frozen holdout labels without writing a report. |

### Repository map

| Path | Responsibility |
|---|---|
| [`data/`](data/), [`assets/`](assets/) | Committed curated model, schedules, source provenance, and synthetic evidence files |
| [`schema/schema.cypher`](schema/schema.cypher) | Relate constraints, lookup indexes, full-text indexes and vector indexes |
| [`src/model.ts`](src/model.ts), [`src/dataset.ts`](src/dataset.ts), [`src/build.ts`](src/build.ts), [`src/db.ts`](src/db.ts) | Input contracts, dataset validation, graph construction, load operations, and transaction boundaries |
| [`src/mmel.ts`](src/mmel.ts), [`src/links.ts`](src/links.ts), [`src/route.ts`](src/route.ts) | Relief parsing, extracted cross-item rule links, and route capabilities |
| [`src/engine.ts`](src/engine.ts), [`src/ways.ts`](src/ways.ts), [`src/recovery.ts`](src/recovery.ts) | Cascade, deterministic verdicts, evidence retrieval, and recovery plans |
| [`src/schedule.ts`](src/schedule.ts), [`src/forecast.ts`](src/forecast.ts) | Fleet rotations, swap eligibility and day-by-day forecast |
| [`src/app/`](src/app/), [`src/app/public/`](src/app/public/) | HTTP endpoints, graph presentation, browser UI, recovery handoffs and live updates |
| [`src/agent/`](src/agent/), [`src/mcp/`](src/mcp/), [`bin/`](bin/) | Shared domain tools, Claude integration and MCP transports |
| [`src/cli/`](src/cli/), [`tools/`](tools/) | Build, dispatch and release commands, downloads, audits and reproducibility tools |
| [`bench/`](bench/), [`tests/`](tests/) | Frozen cases and per-case measurements, plus engine, data, API, agent and follower tests |
| [`build/releases/`](build/releases/) | Published-in-repo portable graph and release manifest for judge replay |

## License, scope and AI disclosure

Project code is MIT licensed. The bundled evidence is synthetic and generated by this project. The MMEL PDFs and page renderings are obtained or built locally from the publisher sources. OurAirports data is public domain, with the upstream commit and checksums recorded in the snapshot. Use cases and benchmark outcomes apply to the modeled demo aircraft and conditions.

| Tool | Contribution |
|---|---|
| OpenAI Codex | Development, tests and documentation. Also wrote the 12 pilot keys, the MMEL link labels and the ASRS encodings, all before running either method. Independent human review is pending. [Pilot](bench/README.md) · [Link labels](data/gold/README.md) · [ASRS holdout](bench/holdout-asrs/README.md) |
| Anthropic Claude | Development assistance. At runtime, the optional assistant, CLI agent and LLM benchmark use whichever provider and model you configure (default Claude Opus 5.5). Verdicts never depend on it. [Agents and MCP](#agents-and-mcp) |
| Hugging Face Transformers and MiniLM | Compute local text embeddings for semantic retrieval. Dispatch verdicts come from graph rules. [Embedding code](src/embeddings.ts) |
| Windows System.Speech | Voices the fictional crew and maintenance recordings from scripted text. The media generator draws synthetic images and video frames with Canvas and encodes the video with ffmpeg. [Media generator](tools/make-assets.ts) |

[MIT license](LICENSE) · [Data provenance](#source-data-and-coverage) · [Benchmark scope](#benchmark-and-evidence)
