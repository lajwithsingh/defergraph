/**
 * Start the MCP server through bin/defergraph-mcp.mjs from another working
 * directory (as Claude Desktop does), then call a dispatch tool and a
 * meaning search to confirm both work.
 *
 *   npx tsx tools/mcp-smoke.ts
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const launcher = fileURLToPath(new URL("../bin/defergraph-mcp.mjs", import.meta.url));
const transport = new StdioClientTransport({ command: process.execPath, args: [launcher], cwd: tmpdir(), stderr: "pipe" });
let stderr = "";
transport.stderr?.on("data", (d) => (stderr += d));
const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(transport);
const { tools } = await client.listTools();
type Res = { content: { type: string; text?: string }[] };
const flight = (await client.callTool({ name: "check_flight", arguments: { flightId: "DG101-20261130" } })) as Res;
const report = JSON.parse(flight.content[0]?.text ?? "{}") as { verdict?: string };
const search = (await client.callTool({ name: "search", arguments: { query: "auxiliary engine in the tail will not start", aircraftType: "B737NG", limit: 1 } })) as Res;
const hits = JSON.parse(search.content[0]?.text ?? "{}") as { mmelReliefs?: { title: string; matched: string[] }[] };
console.log(stderr.trim());
console.log(`launched from ${tmpdir()}: ${tools.length} tools, DG101 ${report.verdict}`);
console.log(`meaning search top hit: ${hits.mmelReliefs?.[0]?.title} [${hits.mmelReliefs?.[0]?.matched.join("+")}]`);
await client.close();
