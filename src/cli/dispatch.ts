import { parseArgs } from "node:util";
import { openStore } from "../db.js";
import { evaluateDispatch, evaluateFlight, getFlight, rehearseDeferral, type Verdict } from "../engine.js";
import { DEFAULT_STORE } from "../paths.js";
import { formatRehearsal, formatReport } from "../report.js";

const usage = [
  "Usage: npm run dispatch -- --flight <flight-id> [--as-of YYYY-MM-DD] [--what-if <MEL-ITEM>[:<UNIT>]]",
  "       npm run dispatch -- --aircraft <id> [--caps ETOPS,RVSM] [--as-of YYYY-MM-DD]",
  "                           [--what-if <MEL-ITEM>[:<UNIT>]] [--json] [--store <path>]",
  "",
  "Exit codes (after a what-if, the verdict after the change):",
  "  0  GO",
  "  1  NO_GO",
  "  2  HOLD: check before release (a person must confirm a condition)",
  "  3  error (bad arguments, unknown flight or aircraft, store problem)",
].join("\n");

/** The verdict is the exit code, so scripts can act on it. */
const EXIT: Record<Verdict, number> = { GO: 0, NO_GO: 1, HOLD: 2 };

const { values } = parseArgs({
  options: {
    aircraft: { type: "string" },
    flight: { type: "string" },
    caps: { type: "string", default: "" },
    "as-of": { type: "string" },
    "what-if": { type: "string" },
    store: { type: "string", default: DEFAULT_STORE },
    json: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(usage);
  process.exit(0);
}
if (!values.aircraft && !values.flight) {
  console.error(usage);
  process.exit(3);
}

try {
  // Read-only unless rehearsing; a rehearsal writes inside a transaction that is always rolled back.
  const { conn } = openStore(values.store, { readOnly: !values["what-if"] });
  const flight = values.flight ? getFlight(conn, values.flight) : null;
  const aircraftId = flight?.aircraftId ?? values.aircraft!;
  const options = {
    plannedCapabilities: flight
      ? flight.plannedCapabilities
      : values.caps
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
    ...(values["as-of"] ? { asOf: values["as-of"] } : flight ? { asOf: flight.date } : {}),
  };
  if (flight && !values.json) console.log(`Flight ${flight.number} ${flight.from}-${flight.to} on ${flight.date} (${flight.status})\n`);
  if (values["what-if"]) {
    const [melAta, unit] = values["what-if"].split(":");
    if (!melAta) throw new Error("--what-if expects <MEL-ITEM>[:<UNIT>], for example 24-01-02:IDG-1 or 23-02-01-01");
    const result = rehearseDeferral(conn, aircraftId, { melAta, ...(unit ? { unit } : {}) }, options);
    console.log(values.json ? JSON.stringify(result, null, 2) : formatRehearsal(result));
    process.exitCode = EXIT[result.after.verdict];
  } else {
    const report = flight
      ? evaluateFlight(conn, flight.id, options.asOf ? { asOf: options.asOf } : {})
      : evaluateDispatch(conn, aircraftId, options);
    console.log(values.json ? JSON.stringify(report, null, 2) : formatReport(report));
    process.exitCode = EXIT[report.verdict];
  }
} catch (err) {
  console.error((err as Error).message);
  process.exit(3);
}
