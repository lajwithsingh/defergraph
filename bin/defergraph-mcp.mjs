#!/usr/bin/env node
/**
 * Launcher for the DeferGraph MCP server that works from any working
 * directory, so Claude Desktop, Claude Code and other MCP clients can start it
 * with an absolute path:
 *
 *   node F:/path/to/defergraph/bin/defergraph-mcp.mjs
 *
 * It registers the TypeScript loader that ships with the project, then runs
 * src/mcp/main.ts. Store and data paths are resolved from the project itself.
 */
import { register } from "tsx/esm/api";

register();
await import(new URL("../src/mcp/main.ts", import.meta.url).href);
