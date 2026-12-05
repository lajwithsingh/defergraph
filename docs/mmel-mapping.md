# Curated items mapped to the real MMEL

Sources (downloaded 2026-11-28, kept locally in `sources/pdf/`, not committed):

| Type | File | Origin | SHA-256 |
|---|---|---|---|
| B737NG | `B737_MMEL_Rev_63_Draft_02_10_2026.pdf` (332 pages) | boeing.com, Rev 63 draft for FAA review | `48d2fb3b…a562039` |
| A320CEO | `MMEL_A-320_Rev_31_Draft.pdf` (452 pages; pages print "Revision 30, 03/03/2023") | faa.gov draft documents | `a444ab81…a8c28` |

Both are drafts, not signed FAA-approved revisions.

Extraction (`tools/extract-mmel.ts`): 737 = 921 items / 1,218 relief rows (860 / 1,128 after
dropping 737 Classic-only rows); A320 = 597 items / 1,741 relief rows (588 / 1,567 after
dropping A320neo-only rows).

## Boeing 737NG

The real 737 MMEL numbers items as chapter + sequence (`49-01`, `21-01-01-01`), not
`49-11-01`. Every curated number below changes.

| Curated (invented) | Real item | Real cat / inst / req | Difference |
|---|---|---|---|
| 21-51-01 Packs | 21-01-01-01 Packs, all-passenger | C 2/1 | Except for ETOPS; FL 250 limit |
| 24-21-01 IDGs | 24-01-02 Engine Driven Generator Systems (-600/-700/-800/-900) | **B** 2/1 | category was C |
| 24-22-01 APU generator | 24-02 APU Generator System | C 1/0 | matches |
| 49-11-01 APU | 49-01 Auxiliary Power Unit (options A, B) | C 1/0 | Except for ETOPS |
| 36-11-01 Engine bleeds | 36-05-02 Engine Bleed Air Shutoff Valves (PRSOV) | C 2/1 | matches |
| 36-13-01 Isolation valve | 36-01-03 Manifold Isolation Shutoff Valve | C 1/0 | matches |
| 36-12-01 APU bleed valve | not found yet | | |
| 29-11-01 Electric hydraulic pumps | not found yet | | |
| 22-11-01 Autopilots | 22-01 Autopilot Systems | C -/1, B -/0 | installed is variable |
| 78-31-01 Thrust reversers | 78-01-03 Thrust Reverser Systems (-600 and later) | C 2/1 | matches |
| 32-42-01 Antiskid | 32-02-02 Antiskid System (-600 and later) | **C** 1/0 | category was B |
| 30-11-01 Wing anti-ice | 30-01 Wing Anti-Ice Valves | C **2/0** | two valves, not one system |
| (none) Engine cowl anti-ice | 30-03-03 Engine and Nose Cowl Anti-Ice Valves | C 2/1 | new |
| 28-22-01 Main tank boost pumps | not confirmed (28-03-01 is the LOW light) | | |
| 28-22-02 Center tank pumps | 28-02 Fuel Boost Pumps (Center Tank) | C 2/1, C 2/0 | |
| 34-11-01 ADIRUs | not found yet | | |
| 34-52-01 Transponders | 34-18 ATC Transponders and Altitude Reporting | **B 2/0, D 2/1** | categories differ |
| 34-43-01 Weather radar | 34-15-01 Weather Radar with windshear detection | B/C/D, variable | several reliefs |
| 34-45-01 TCAS | 34-40 TCAS | **B/C**, variable | was category A |
| 25-31-01 Coffee maker | none in this MMEL | | drop |
| 38-11-01 Lavatory water heater | none in this MMEL | | drop |

## Airbus A320ceo

The A320 numbers already followed the real scheme, and most items exist.

| Curated | Real item | Real cat / inst / req | Difference |
|---|---|---|---|
| 21-52-01 Packs | 21-52-01 Packs | C 2/1 (also 2/0) | matches |
| 24-21-01 Engine generators | 24-20-01 Engine Driven Generator Channel | **B** 2/1 | number and category |
| 24-22-01 APU generator | 24-20-02 APU Generator Channel | A or C 1/0 | number |
| 49-10-01 APU | 49-10-01 APU System | C 1/0, A 1/0 | matches; ETOPS rows |
| 36-11-01 Engine bleeds | 36-11-01 Bleed Air Supply Systems | C 2/1 | matches |
| 36-12-01 APU bleed valve | 36-12-02 APU Bleed Valve | C 1/0, A 1/0 | number |
| 36-13-01 Crossbleed valve | not found yet | | |
| 29-11-01 Yellow EDP | 29-10-01 Engine Driven Pump Depressurization Function | C 2/1 | different item |
| 29-23-01 PTU | 29-23-01 Power Transfer Unit | **B** 1/0 | category was C |
| 22-11-01 Autopilots | 22-10-01 Autopilot Systems | C 2/1, B 2/0 | number |
| 78-30-01 Thrust reversers | 78-30-01 Thrust Reverser Systems | C 2/1 | matches |
| 30-11-01 Wing anti-ice | 30-11-01 Wing Anti-Ice Control Valves | C 2/1, C 2/0 | two valves |
| 34-10-01 ADIRUs | 34-10-01 ADIRS | C/A/B 1/0 | different structure |
| 34-52-01 Transponders | 34-52-01 ATC Transponders | B/D/A, variable | categories differ |
| 34-41-01 Weather radar | 34-41-01 Weather Radar Systems | B/C/D, variable | several reliefs |
| 28-21-01, 28-22-01 Fuel pumps | not found yet | | |
| 34-43-01 TCAS | not found yet | | |
| 25-31-01, 38-11-01 | none | | drop |

## Remark phrases that can become graph edges

Seen in the extracted remarks: "Except for ETOPS" (and "beyond 120 minutes"),
"flight altitude remains at or below FL 250", "considered inoperative",
"provided ... operates normally", "repairs are made within N flights / flight-days",
"(M)" and "(O)" markers, and icing and RVSM restrictions.
