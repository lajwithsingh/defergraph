/**
 * Act as an agent against the running app's MCP endpoint (npm run app):
 * check DG101, then record a decision. The board's live feed should show it
 * moments later, read through the relate --read-only=live follower.
 *
 *   npx tsx tools/mcp-http-smoke.ts [http://localhost:4173/mcp]
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const url = new URL(process.argv[2] ?? "http://localhost:4173/mcp");
const client = new Client({ name: "agent-smoke", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(url));
const { tools } = await client.listTools();
type Res = { content: { type: string; text?: string }[]; isError?: boolean };
const check = (await client.callTool({ name: "check_flight", arguments: { flightId: "DG101-20261130" } })) as Res;
const report = JSON.parse(check.content[0]?.text ?? "{}") as { verdict: string; findings: { code: string; level: string }[] };
const decide = (await client.callTool({
  name: "record_decision",
  arguments: {
    subjectId: "DG101-20261130",
    verdict: "HOLD_FOR_ENGINEERING",
    summary: "Agent over MCP/HTTP: hold DG101. TL-0003 (GEN 1 DRIVE, IDG 1 hot) is open and the APU deferral removes ETOPS. Goes once the APU is repaired and IDG 1 is fixed.",
    citedIds: ["DG101-20261130", "TL-0003", "DEF-0001", "B737NG/APU-GEN", "B737NG/24-01-02", "B737NG/49-01"],
  },
})) as Res;
console.log(`${tools.length} tools over HTTP; DG101 ${report.verdict} (${report.findings.filter((f) => f.level === "NO_GO").map((f) => f.code).join(", ")})`);
console.log(`record_decision: ${decide.content[0]?.text?.replace(/\s+/g, " ")}`);
await client.close();
