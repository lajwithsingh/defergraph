// Short-lived writer. Its exit releases native database handles before CLI transfers and renames.
import { decisionPacket, flights, hydrateSlice, seedReference, type FleetType } from "../aura.js";
import { openStore } from "../db.js";

const [action, target, value, source] = process.argv.slice(2);
if (!target) throw new Error("A staging store is required.");
const { db, conn } = openStore(target);
if (action === "reference") seedReference(conn);
else if (action === "hydrate" && value && Object.hasOwn(flights, value)) {
  console.log(JSON.stringify(hydrateSlice(conn, value as FleetType)));
} else if (action === "decision" && value && source) {
  const packet = decisionPacket(openStore(source, { readOnly: true }).conn, value);
  conn.query("CREATE (d:DispatchDecision) SET d += $packet", { packet });
} else throw new Error("Unknown staging operation.");
db.checkpoint();
