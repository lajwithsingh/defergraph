# Curated MMEL equipment mappings

The dispatch simulator connects each curated MMEL item to the installed equipment it governs through a `GOVERNS` relationship. For example, Boeing item `24-01-02` governs both engine generators. The item ID in the graph is `B737NG/24-01-02`. It resolves to the same record from the fleet board, MCP tools and the benchmark.

The tables show the category and installed and required counts for the configuration encoded in the fictional fleet. A source item can contain several relief variants and further conditions. With the full data loaded, `HAS_RELIEF` exposes the variants and `SELECTED_RELIEF` identifies a matching source row when available. Consult its remarks and cited page when inspecting a result. [Publisher documents and checksums](../tools/mmel-documents.ts) · [Relief matching](../src/mmel.ts)

| Aircraft family | Source used by the simulator |
| --- | --- |
| Boeing 737NG | B-737 MMEL Revision 63 draft, February 10, 2026 |
| Airbus A320ceo | A320-family MMEL Revision 31 draft, with table pages bearing Revision 30 |

## Boeing 737NG

| MMEL item | Modeled equipment | Category | Installed | Required | Governed system IDs |
| --- | --- | --- | ---: | ---: | --- |
| 21-01-01-01 | Air conditioning packs (all-passenger configuration) | C | 2 | 1 | `PACK-L`, `PACK-R` |
| 24-01-02 | Engine driven generator systems | B | 2 | 1 | `IDG-1`, `IDG-2` |
| 24-02 | APU generator system | C | 1 | 0 | `APU-GEN` |
| 49-01 | Auxiliary power unit (APU) | C | 1 | 0 | `APU` |
| 36-05-02 | Engine bleed air shutoff valves (PRSOV) | C | 2 | 1 | `ENG1-BLEED`, `ENG2-BLEED` |
| 36-01-03 | Manifold isolation shutoff valve | C | 1 | 0 | `ISOL-VALVE` |
| 22-01 | Autopilot systems | C | 2 | 1 | `AP-A`, `AP-B` |
| 78-01-03 | Thrust reverser systems | C | 2 | 1 | `TR-1`, `TR-2` |
| 32-02-02 | Antiskid system | C | 1 | 0 | `ANTISKID` |
| 30-01 | Wing anti-ice valves | C | 2 | 0 | `WING-AI-L`, `WING-AI-R` |
| 30-03-03 | Engine and nose cowl anti-ice valves | C | 2 | 1 | `ENG1-AI`, `ENG2-AI` |
| 28-02 | Fuel boost pumps (center tank) | C | 2 | 1 | `FUEL-CTR-L`, `FUEL-CTR-R` |
| 34-18 | ATC transponders and automatic altitude reporting | D | 2 | 1 | `XPDR-1`, `XPDR-2` |
| 34-15-01 | Weather radar | C | 1 | 0 | `WXR` |
| 34-40 | Traffic collision avoidance system (TCAS) | C | 1 | 0 | `TCAS` |

[Aircraft model and curated remarks](../data/types/b737ng.json)

## Airbus A320ceo

| MMEL item | Modeled equipment | Category | Installed | Required | Governed system IDs |
| --- | --- | --- | ---: | ---: | --- |
| 21-52-01 | Packs | C | 2 | 1 | `PACK-1`, `PACK-2` |
| 24-20-01 | Engine driven generator channel (IDG, GCU, line contactor) | B | 2 | 1 | `GEN-1`, `GEN-2` |
| 24-20-02 | APU generator channel | C | 1 | 0 | `APU-GEN` |
| 49-10-01 | APU system | C | 1 | 0 | `APU` |
| 36-11-01 | Bleed air supply systems | C | 2 | 1 | `ENG1-BLEED`, `ENG2-BLEED` |
| 36-12-02 | APU bleed valve | C | 1 | 0 | `APU-BLEED` |
| 36-12-04 | Cross bleed valve | C | 1 | 0 | `XBLEED` |
| 22-10-01 | Autopilot systems | C | 2 | 1 | `AP-1`, `AP-2` |
| 78-30-01 | Thrust reverser systems | C | 2 | 1 | `REV-1`, `REV-2` |
| 30-11-01 | Wing anti-ice control valves | C | 2 | 0 | `WING-AI-L`, `WING-AI-R` |
| 30-21-01 | Engine anti-ice valves | C | 2 | 1 | `ENG1-AI`, `ENG2-AI` |
| 28-21-01 | Wing tank pumps | C | 4 | 3 | `FUEL-L1`, `FUEL-L2`, `FUEL-R1`, `FUEL-R2` |
| 34-52-01 | ATC transponders | D | 2 | 1 | `XPDR-1`, `XPDR-2` |
| 34-43-01 | Traffic alert and collision avoidance system | C | 1 | 0 | `TCAS` |

[Aircraft model and curated remarks](../data/types/a320ceo.json)

For the full reference beyond these curated items, run `npm run mmel` and build the graph. The evaluation report lists the measured coverage for both families. [Full-data build](../README.md#full-data-build) · [Verified graph counts](judge-verification.md)
