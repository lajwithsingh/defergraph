# Judge replay verification

Verified December 10, 2026 on Windows with Node.js v24.20.0. The tested application revision was `c2210d4`.

## Fresh clone

Starting from a new local clone of that revision with no installed dependencies or working graph, `npm ci` followed by `npm run judge:check` completed in 30.8 seconds. The npm cache was available. This is one machine's elapsed time.

| Shipped DG101 check | Observed result |
| --- | --- |
| Release digest before and after replay | `53be2e32c41c7132f6e387a1ebc1c35c84baec5d287e295979c781ccbf01fbfd` |
| Scheduled dispatch | DG101 blocked, 4 of 7 flights ready |
| Tail swap | DG101 cleared, 3 of 7 ready. DG133, DG134, DG135 and DG136 inherited TL-0003. |
| Three repairs | 7 of 7 ready |
| Omit the center-tank pump repair | 5 of 7 ready. DG103 and DG106 blocked. |
| After rollback | All seven original assignments and verdicts restored. DG101 blocked again. |

The [replay](../tools/judge-check.ts) checks both the [portable graph and its manifest](../build/releases/). The original remained byte-identical. The fresh checkout had no tracked changes after replay.

## Full working graph

The separate full-data Windows checkout passed type checking, graph validation and 181 tests across 18 files. The validator counted 8,455 nodes and 21,419 relationships with zero errors. These counts apply to the full graph, which includes publisher reliefs and locally generated page records. The portable release contains the data for the submitted case.

| Check | Observed result | Reproduction or input |
| --- | --- | --- |
| Items and reliefs after applicability filtering | Boeing 851 items, 1,116 reliefs. Airbus 586 items, 1,561 reliefs. | [MMEL loader](../src/mmel.ts), [publisher versions and hashes](../tools/mmel-documents.ts) |
| Curated systems and items | Boeing 42 systems and 15 items. Airbus 47 systems and 14 items. | [Aircraft type definitions](../data/types/) |
| Source coverage | Boeing PDF 332 pages, Airbus PDF 452 pages. 2,483 airports in the committed snapshot. | [Source definitions](../tools/mmel-documents.ts), [airport snapshot](../data/airports.json) |
| Fleet and evidence | 10 aircraft, 65 flights, 14 bundled evidence records | [Fleet](../data/fleet.json), [asset manifest](../data/assets.json) |
| Cross-item links | 217 high-confidence and 245 lower-confidence prerequisites. 54 high-confidence and 20 lower-confidence considered-inoperative links. | [Link resolver](../src/links.ts), [graph builder](../src/mmel.ts) |
| Stored embeddings and tools | 3,400 nodes with an embedding in the full local store. 17 MCP tools. | [Embedding inputs](../src/embeddings.ts), [tool registry](../src/agent/tools.ts) |
| DG101 route | Farthest sampled point 1,005 nautical miles or 151 minutes at the modeled 400 knots | [Route calculation](../src/route.ts), [fleet](../data/fleet.json) |
| Synthetic pilot sources | 14 verified item/page citations across 12 frozen scenarios | `npm run bench:citations`, [pilot results](../bench/RESULTS.md) |
| Equipment-link evaluation | 42 scorable held-out mentions. Precision 21/30 and recall 21/38. High-confidence precision 14/19. | `npm run eval:links -- --split test --no-write`, [frozen labels](../data/gold/) |
| ASRS replay | Of 33 reports reviewed, 21 restricted outcomes were labelled. Three were replayable. Both methods flagged one and missed two. | `npm run bench:asrs`, [frozen report list and exclusions](../bench/holdout-asrs/) |
| Optional reference sync | Both aircraft-type pulls, swap rollback and repeated single-decision push passed on a loopback Query API server. The server held one decision and zero flights or deferrals after the repeat push. | [Native CLI workflow](../src/cli/aura.ts), [scope tests](../tests/aura.test.ts) |
| Public-mode smoke check | Local health endpoint returned 200 and a committed write returned 403. Fly TOML parsed and matched the Docker image port. | [Host configuration](../fly.toml), [container](../Dockerfile) |

On December 11, 2026, a free hosted Aura instance was seeded with `npm run aura:seed`. `npm run aura:pull -- --type B737NG` then copied the Boeing slice (4,016 new and 5,847 reused nodes, 9,336 new relationships) into a new local store with Relate 1.4.0. In that store DG101-20261130 returned NO_GO, the `DG-B738-03` swap was partial, and the rehearsal rolled back. The same day, a saved decision (`DEC-0001`, three citations found) was pushed with `npm run aura:push-decision`. It created one `DispatchDecision` node in Aura, and a repeat push updated it in place (0 created, 1 updated). A public deployment remains unverified. The benchmark labels await independent review.
