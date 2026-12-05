import type { DispatchReport, RehearsalResult, Verdict } from "./engine.js";

/** How a verdict reads to people. HOLD sits between GO and NO-GO: a human confirms a condition first. */
export function verdictLabel(v: Verdict | string): string {
  return v === "GO" ? "GO" : v === "HOLD" ? "HOLD: check before release" : "NO-GO";
}

/** Drop the aircraft-type prefix from a graph id for display. */
const short = (id: string) => id.replace(/^[A-Z0-9]+\//, "");

export function formatReport(r: DispatchReport): string {
  const out: string[] = [];
  out.push(`${r.aircraftId} (${r.model}, ${r.typeId})  as of ${r.asOf}`);
  out.push(`Planned: ${r.plannedCapabilities.length ? r.plannedCapabilities.join(", ") : "standard operation"}`);
  out.push(`VERDICT: ${verdictLabel(r.verdict)}`);
  out.push("");
  out.push(`Open deferrals (${r.openDeferrals.length})`);
  for (const d of r.openDeferrals) {
    out.push(`  ${d.id}  ${d.ata} ${d.title} [${short(d.unit)}]  cat ${d.category}, due ${d.dueOn}`);
  }
  out.push("");
  out.push(`Inoperative systems (${r.inoperative.length})`);
  for (const s of r.inoperative) {
    const c = s.cause;
    const why =
      c.kind === "DEFERRED"
        ? `deferred by ${c.deferralId}`
        : c.kind === "CONSIDERED_INOP"
          ? `considered inoperative by ${short(c.melItemId ?? "")}`
          : `lost all of: ${(c.lostGroup ?? []).map(short).join(", ")}`;
    out.push(`  [r${c.round}] ${short(s.id).padEnd(16)} ${why}`);
  }
  if (r.findings.length) {
    out.push("");
    out.push("Findings");
    for (const f of r.findings) {
      out.push(`  ${f.level.padEnd(6)} ${f.code}: ${f.message}`);
      const paths = f.paths ?? (f.evidence.length ? [f.evidence] : []);
      for (const p of paths) out.push(`         ${paths.length > 1 ? "because" : "path"}: ${p.map(short).join(" -> ")}`);
    }
  }
  if (r.procedures.length) {
    out.push("");
    out.push("Procedures (maintenance first, then operations)");
    for (const p of r.procedures) out.push(`  (${p.kind}) ${p.ata}  ${p.text}`);
  }
  return out.join("\n");
}

export function formatRehearsal(r: RehearsalResult): string {
  const out: string[] = [];
  out.push(`WHAT-IF (rolled back): verdict ${verdictLabel(r.before.verdict)} -> ${verdictLabel(r.after.verdict)}`);
  out.push(`Newly inoperative: ${r.newlyInoperative.map(short).join(", ") || "none"}`);
  out.push(`Newly lost capabilities: ${r.newlyLostCapabilities.join(", ") || "none"}`);
  const unchanged = r.deferralsAfterRollback === r.before.openDeferrals.length;
  out.push(`Open deferrals after rollback: ${r.deferralsAfterRollback} (store unchanged: ${unchanged})`);
  out.push("");
  out.push(formatReport(r.after));
  return out.join("\n");
}
