import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { rowText, type Connection } from "./db.js";

export function findAsset(conn: Connection, assetId: string) {
  const row = conn.query(
    `MATCH (a:Asset {id: $id})
     RETURN a.kind AS kind, a.title AS title, a.path AS path, a.mime AS mime, a.text AS text`,
    { id: assetId },
  ).rows[0];
  if (!row) return null;
  return {
    assetId, kind: rowText(row.kind), title: rowText(row.title), path: rowText(row.path),
    mime: rowText(row.mime), text: rowText(row.text),
  };
}

function isWithin(root: string, file: string): boolean {
  const path = relative(root, file);
  return Boolean(path) && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** Open evidence only when both its stored path and the resolved file are inside the project. */
export function resolveAssetFile(root: string, path: string) {
  const abs = resolve(root, path);
  if (!isWithin(root, abs)) return { status: "outside" } as const;
  try {
    const file = realpathSync.native(abs);
    if (!isWithin(realpathSync.native(root), file)) return { status: "outside" } as const;
    if (statSync(file).isFile()) return { status: "found", file } as const;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
  }
  return { status: "missing" } as const;
}
