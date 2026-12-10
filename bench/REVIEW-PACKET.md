# DispatchBench blind review packet

**Purpose.** Independently label 12 fictional dispatch cases using the specified draft Master Minimum Equipment Lists (MMELs). The exercise evaluates the scenario labels for a research prototype. Use an operator's approved documents and procedures for real operations.

**Review date:** ____________________  
**Reviewer role or qualifications:** ____________________  
**Name or identifier for attribution, if you consent:** ____________________

## How to complete the review

1. Review the case facts and linked publisher PDF pages. Use the applicable aircraft variant and relief row. The numbers in the links are PDF viewer page numbers.
2. Record **GO**, **NO-GO**, or **INSUFFICIENT INFORMATION** for each case. Give the controlling item, page and relief condition in your own words. Note any material assumptions or facts you need to verify. For a case that turns on timing, include the applicable interval and the last eligible day.
3. Return the completed worksheet before seeing the project’s existing labels or tool outputs. If you have already seen them, mark which cases you saw.

### Shared scenario facts

- Evaluate all cases on **2026-11-29**. Each simulated aircraft initially has no other defects or open write-ups and holds the approvals relevant to the modeled route. The equipment listed in the table is inoperative. Each row is an independent case.
- The two simulated variants are the **Boeing 737-800** and **Airbus A320-200 ceo**. Unit identifiers such as `IDG-1` and `FUEL-L1` are the scenario's equipment labels.
- The capability column lists additional modeled flight requirements beyond a standard flight. Where none are listed, no additional capability is required by the case.
- Assume routine procedures outside the model can be completed when the stated equipment and flight facts allow them. If a missing variant, condition, procedure, or date could change your determination, record what is missing. An assumption cannot make explicitly inoperative equipment available.

## Case facts

| Case ID | Aircraft | Deferred equipment and MMEL item | Discovery date | Additional capability required | Starting references |
|---|---|---|---|---|---|
| BN-001 | 737-800 | `APU` under `49-01` and `IDG-1` under `24-01-02` | 2026-11-29 for both | None specified | [737 24-01-02, p. 118][737-118] · [737 49-01, p. 300][737-300] |
| BN-002 | 737-800 | `IDG-1` and `IDG-2` under `24-01-02` | 2026-11-29 for both | None specified | [737 24-01-02, p. 118][737-118] |
| BN-003 | A320-200 ceo | `GEN-1` under `24-20-01` and `APU-GEN` under `24-20-02` | 2026-11-29 for both | None specified | [A320 24-20-01, p. 101][320-101] · [A320 24-20-02, p. 113][320-113] |
| BN-004 | A320-200 ceo | `GEN-1` and `GEN-2` under `24-20-01` | 2026-11-29 for both | None specified | [A320 24-20-01, p. 101][320-101] |
| BN-005 | 737-800 | `IDG-1` under `24-01-02` | 2026-11-29 | None specified | [737 24-01-02, p. 118][737-118] |
| BN-006 | 737-800 | `TR-1` under `78-01-03` | 2026-11-29 | None specified | [737 78-01-03, p. 327][737-327] |
| BN-007 | A320-200 ceo | `GEN-1` under `24-20-01` | 2026-11-29 | None specified | [A320 24-20-01, p. 101][320-101] |
| BN-008 | A320-200 ceo | `APU` under `49-10-01` | 2026-11-29 | None specified | [A320 49-10-01, p. 387][320-387] |
| BN-009 | 737-800 | `APU` under `49-01` | 2026-11-29 | ETOPS | [737 49-01, p. 300][737-300] |
| BN-010 | A320-200 ceo | `GEN-1` under `24-20-01` | 2026-11-29 | ETOPS | [A320 24-20-01, p. 101][320-101] |
| BN-011 | 737-800 | `IDG-1` under `24-01-02` | 2026-11-01 | None specified | [737 24-01-02, p. 118][737-118] |
| BN-012 | A320-200 ceo | `FUEL-L1` under `28-21-01` | 2026-11-01 | None specified | [A320 28-21-01, p. 211][320-211] |

## Reviewer worksheet

| Case ID | Verdict | Controlling page, relief condition, and reasoning | Uncertainty or assumptions |
|---|---|---|---|
| BN-001 | | | |
| BN-002 | | | |
| BN-003 | | | |
| BN-004 | | | |
| BN-005 | | | |
| BN-006 | | | |
| BN-007 | | | |
| BN-008 | | | |
| BN-009 | | | |
| BN-010 | | | |
| BN-011 | | | |
| BN-012 | | | |

**Cases previously seen or discussed, if any:** ____________________

## Document versions

| Source | SHA-256 of the PDF |
|---|---|
| [Boeing B-737 MMEL Revision 63 draft][737-pdf] | `48d2fb3b4d5bb9488284b5d07edf3149736155176405325ac044280fba562039` |
| [FAA A320-family MMEL Revision 31 draft][320-pdf] | `a444ab81540f8482ff6c4434dcd8e386ece1de18aa16632717db7d12ef7a8c28` |

The packet is tied to the 12-case scenario freeze with SHA-256 `9473bad00275b0bb2bf91b515404725bef0492a7aa3a8691738f187769df9b7d`.

[737-pdf]: https://www.boeing.com/content/dam/boeing/boeingdotcom/commercial/mmel/B737_MMEL_Rev_63_Draft_02_10_2026.pdf
[737-118]: https://www.boeing.com/content/dam/boeing/boeingdotcom/commercial/mmel/B737_MMEL_Rev_63_Draft_02_10_2026.pdf#page=118
[737-300]: https://www.boeing.com/content/dam/boeing/boeingdotcom/commercial/mmel/B737_MMEL_Rev_63_Draft_02_10_2026.pdf#page=300
[737-327]: https://www.boeing.com/content/dam/boeing/boeingdotcom/commercial/mmel/B737_MMEL_Rev_63_Draft_02_10_2026.pdf#page=327
[320-pdf]: https://www.faa.gov/aircraft/draft_docs/mmel/MMEL_A-320_Rev_31_Draft.pdf
[320-101]: https://www.faa.gov/aircraft/draft_docs/mmel/MMEL_A-320_Rev_31_Draft.pdf#page=101
[320-113]: https://www.faa.gov/aircraft/draft_docs/mmel/MMEL_A-320_Rev_31_Draft.pdf#page=113
[320-211]: https://www.faa.gov/aircraft/draft_docs/mmel/MMEL_A-320_Rev_31_Draft.pdf#page=211
[320-387]: https://www.faa.gov/aircraft/draft_docs/mmel/MMEL_A-320_Rev_31_Draft.pdf#page=387
