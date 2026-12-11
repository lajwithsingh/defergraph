# NASA ASRS dispatch holdout

Search by accession number (ACN) in the [NASA ASRS database](https://asrsdbol.arc.nasa.gov/). NASA describes the limitations of these voluntary, de-identified accounts in its [database guidance](https://asrs.arc.nasa.gov/search/database.html).

On December 10, 2026, we searched narratives, synopses and callbacks for ETOPS, RVSM and icing, intersected the results with MEL or deferred, and supplemented them with searches for both autopilots, two MELs, multiple MELs and prohibited icing. The bounded retrieval produced 408 distinct reports. Of those, 101 had a first-aircraft field naming a 737-600/700/800/900 or an A318/319/320/321. We purposively selected 33 for a closer reading based on mentions of combined items or an equipment restriction relevant to the plan. This is a convenience sample. The rest of the retrieved reports were not adjudicated. Aircraft family descriptions alone do not establish an exact build configuration.

Each selected ACN was recorded with, aircraft, occurrence month, equipment, conditions, reporter's assessment and any modeling gap, or a reason for exclusion. An explicit restriction on a capability can be checked even when the crew never attempted that operation. An in-flight failure after a valid departure, a precautionary refusal alone, or a safe landing does not determine a dispatch answer. Reporters' retrospective judgments remain attributed. All 21 retained outcomes concern restrictions. There are no positive controls and no independent human or operator review.

The [frozen cases and skip log](cases.json) and their [SHA-256](FROZEN.sha256) preceded the first run. The 12 skipped ACNs are 1912278, 1827710, 2101456, 1968148, 1320838, 1855349, 1916590, 1702430, 1513063, 1954526, 848632 and 1897140. Each reason is in the skip log. The runner checks the hash and uses the same two methods as the synthetic pilot. It uses the common family test aircraft and a fixed synthetic same-day discovery/check date to exclude expiry effects. Eighteen cases lack a supported equipment identity, variant, procedure or flight condition. Those cases receive no verdict.

| Replayed ACN | Graph engine | Per-item | Reporter assessment being checked |
| --- | --- | --- | --- |
| 1356946 | GO, missed | GO, missed | Opposite-side pack and bleed-valve procedures conflicted. The synopsis reverses the side numbers given in the narrative. |
| 1258769 | NO_GO, flagged | NO_GO, flagged | Dispatcher rejected an icing route with engine 2 bleed shutoff valve deferred. |
| 1202540 | GO, missed | GO, missed | Both antiskid channels deactivated precluded CAT III under the reported procedure. |

Each method flagged **1 of 3** and missed **2 of 3**, with zero runtime errors. This sample provides no measured advantage for either method. It identifies concrete gaps in conditional pneumatic procedures and low-visibility capability rules. With the full extracts present, run `npm run bench:asrs` to regenerate [all case results](results.json).
