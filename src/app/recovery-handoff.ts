import type { recoveryPlanSnapshot } from "../recovery.js";
import { verdictLabel } from "../report.js";

const text = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/[\\`*_\[\]<>|]/g, "\\$&");

export function recoveryHandoff(
  flightId: string,
  asOf: string,
  { baseline, plan }: ReturnType<typeof recoveryPlanSnapshot>,
): string {
  const main = baseline.find((flight) => flight.id === flightId)!;
  const newlyBlocked = new Set(plan.newlyBlocked);
  const blockedNumbers = plan.flights.filter((flight) => newlyBlocked.has(flight.id)).map((flight) => text(flight.number));
  const lines = [
    `# Recovery handoff · ${text(main.number)} · ${text(main.from)} → ${text(main.to)}`,
    "",
    `Simulation only · assessed as of ${text(asOf)}. DeferGraph rehearses the plan in a transaction and rolls it back.`,
    "",
    `- **Proposed plan** ${text(plan.plain)}`,
    `- **Target flight** ${verdictLabel(main.verdict)} → ${verdictLabel(plan.verdictAfter)}`,
    `- **Schedule** ${plan.counts.GO} of ${baseline.length} flights can go, ${plan.counts.HOLD} on hold, ${plan.counts.NO_GO} blocked.`,
    `- **Newly blocked** ${blockedNumbers.length ? blockedNumbers.join(", ") : "None"}`,
    "",
    "## Affected flights",
    "",
    "| Flight | Route | Departure UTC | Scheduled aircraft | Simulated aircraft | Verdict change |",
    "| --- | --- | --- | --- | --- | --- |",
    ...plan.flights.map((flight, index) => {
      const scheduled = baseline[index]!;
      const change = `${verdictLabel(scheduled.verdict)} → ${verdictLabel(flight.verdict)}`;
      return `| ${text(flight.number)} | ${text(flight.from)} → ${text(flight.to)} | ${text(flight.departs ?? "Unknown")} | ${text(scheduled.aircraftId)} | ${text(flight.aircraftId)} | ${change} |`;
    }),
    "",
    "## Reasons and evidence",
    "",
  ];

  for (const [index, flight] of plan.flights.entries()) {
    const scheduled = baseline[index]!;
    const reasons = flight.verdict === "GO" ? scheduled.blockers : flight.blockers;
    if (!reasons.length) continue;
    const label = flight.verdict === "GO" ? "Scheduled blockers resolved in rehearsal" : "Remaining blockers in rehearsal";
    lines.push(`### ${text(flight.number)} · ${label}`, "");
    for (const reason of reasons) {
      const paths = reason.paths?.length ? reason.paths : [reason.evidence];
      lines.push(`- ${text(reason.message)}`);
      for (const path of paths) {
        if (path.length) lines.push(`  - Graph evidence ${path.map(text).join(" → ")}`);
      }
    }
    lines.push("");
  }

  return [...lines, "Open the same flight in DeferGraph Recovery to inspect the graph evidence and compare the alternatives.", ""].join("\n");
}
