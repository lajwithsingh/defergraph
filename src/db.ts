/**
 * Thin wrapper over the embedded Relate engine: open a store, apply the
 * schema, and bulk-load a graph inside one transaction.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Database, type Connection, type ParamValue } from "@relate/relate";
import type { Graph, GraphEdge, GraphNode, Label } from "./dataset.js";

export type { Connection };

/** Read an optional text value from a Relate result row. */
export const rowText = (value: unknown): string => String(value ?? "");

export const SCHEMA_PATH = fileURLToPath(new URL("../schema/schema.cypher", import.meta.url));

export interface Store {
  db: Database;
  conn: Connection;
}

/** Open (or create) a store. Use ":memory:" for tests. */
export function openStore(uri: string, options: { readOnly?: boolean } = {}): Store {
  const db = Database.open(uri, options);
  return { db, conn: db.connect() };
}

/** Split a .cypher script into statements, dropping `//` comment lines. */
export function splitStatements(script: string): string[] {
  return script
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Apply every constraint and index. Safe to run repeatedly. */
export function applySchema(conn: Connection, schemaPath = SCHEMA_PATH): number {
  const statements = splitStatements(readFileSync(schemaPath, "utf8"));
  for (const statement of statements) conn.query(statement);
  return statements.length;
}

/** Run `fn` inside an explicit transaction; roll back on any error. */
export function inTransaction<T>(conn: Connection, fn: () => T): T {
  conn.begin();
  try {
    const result = fn();
    conn.commit();
    return result;
  } catch (err) {
    conn.rollback();
    throw err;
  }
}

/**
 * Run `fn` inside a transaction that is ALWAYS rolled back. This is the
 * what-if primitive: the caller can write freely, read the consequences, and
 * the store is left exactly as it was.
 */
export function rehearse<T>(conn: Connection, fn: () => T): T {
  conn.begin();
  try {
    return fn();
  } finally {
    conn.rollback();
  }
}

const LABEL = /^[A-Za-z][A-Za-z0-9]*$/;
const REL = /^[A-Z][A-Z0-9_]*$/;

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}

const BATCH = 500;

function batches<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += BATCH) out.push(items.slice(i, i + BATCH));
  return out;
}

export interface LoadStats {
  nodes: number;
  relationships: number;
}

/**
 * Upsert every node and relationship. Labels and relationship types cannot be
 * Cypher parameters, so they are checked against a strict pattern before
 * being placed in the statement text.
 */
export function loadGraph(conn: Connection, graph: Graph): LoadStats {
  let nodes = 0;
  let relationships = 0;
  inTransaction(conn, () => {
    for (const [label, group] of groupBy<GraphNode>(graph.nodes, (n) => n.label)) {
      if (!LABEL.test(label)) throw new Error(`Refusing unsafe label ${label}`);
      for (const batch of batches(group)) {
        const rows = batch.map((n) => ({ id: n.id, props: n.props })) as unknown as ParamValue;
        const r = conn.query(`UNWIND $rows AS row MERGE (n:${label} {id: row.id}) SET n += row.props RETURN count(n) AS c`, { rows });
        nodes += Number(r.rows[0]?.c ?? 0);
      }
    }
    const key = (e: GraphEdge) => `${e.from.label}|${e.type}|${e.to.label}`;
    for (const [k, group] of groupBy<GraphEdge>(graph.edges, key)) {
      const [from, type, to] = k.split("|") as [Label, string, Label];
      if (!LABEL.test(from) || !LABEL.test(to) || !REL.test(type)) throw new Error(`Refusing unsafe edge ${k}`);
      for (const batch of batches(group)) {
        const rows = batch.map((e) => ({ from: e.from.id, to: e.to.id, props: e.props })) as unknown as ParamValue;
        const r = conn.query(
          `UNWIND $rows AS row
           MATCH (a:${from} {id: row.from})
           MATCH (b:${to} {id: row.to})
           MERGE (a)-[r:${type}]->(b)
           SET r += row.props
           RETURN count(r) AS c`,
          { rows },
        );
        const created = Number(r.rows[0]?.c ?? 0);
        if (created !== batch.length) {
          throw new Error(`Edge load for ${k} matched ${created} of ${batch.length} rows; an endpoint is missing`);
        }
        relationships += created;
      }
    }
  });
  return { nodes, relationships };
}
