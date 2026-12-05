/**
 * The evidence layer: files on disk connected into the graph.
 *
 * An Asset node never holds file bytes. It holds the file's path (relative to
 * the project root), MIME type, size, SHA-256 and searchable text (transcript,
 * caption or document body), and it is linked to the aircraft, flight,
 * tech-log entry, deferral and systems it concerns. An agent finds evidence by
 * following those links, then opens the file by its path.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { AssetsFile, MIME, type AssetInput } from "./assets-model.js";
import type { Dataset, GraphEdge, GraphNode, Issue, Label, Props } from "./dataset.js";
import { systemId } from "./dataset.js";

export interface LoadedAsset extends AssetInput {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  exists: boolean;
  sha256: string | null;
  sizeBytes: number | null;
  mime: string;
}

export function loadAssets(root: string, manifestPath: string): LoadedAsset[] {
  if (!existsSync(manifestPath)) return [];
  const manifest = AssetsFile.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  return manifest.assets.map((a) => {
    const abs = join(root, "assets", a.file);
    const exists = existsSync(abs);
    const bytes = exists ? readFileSync(abs) : null;
    return {
      ...a,
      path: `assets/${a.file}`,
      exists,
      sha256: bytes ? createHash("sha256").update(bytes).digest("hex") : null,
      sizeBytes: bytes ? bytes.length : null,
      mime: MIME[extname(a.file).slice(1).toLowerCase()] ?? "application/octet-stream",
    };
  });
}

/** Links must point at things that exist; files must exist. */
export function validateAssets(ds: Dataset, assets: LoadedAsset[]): Issue[] {
  const issues: Issue[] = [];
  const err = (where: string, message: string) => issues.push({ severity: "error", where, message });
  const aircraftType = new Map(ds.fleet.aircraft.map((a) => [a.id, a.typeId]));
  const flights = new Set(ds.fleet.flights.map((f) => f.id));
  const techLog = new Set(ds.fleet.techLog.map((t) => t.id));
  const deferrals = new Set(ds.fleet.deferrals.map((d) => d.id));
  const systemsByType = new Map(ds.types.map((t) => [t.aircraftType.id, new Set(t.systems.map((s) => s.id))]));
  const ids = new Set<string>();
  const files = new Set<string>();
  for (const a of assets) {
    const where = `assets/${a.id}`;
    if (ids.has(a.id)) err(where, "duplicate asset id");
    ids.add(a.id);
    if (files.has(a.file)) err(where, `file ${a.file} is used by two assets`);
    files.add(a.file);
    if (!a.exists) err(where, `file not found: ${a.path} (run npm run assets)`);
    if (a.aircraftId && !aircraftType.has(a.aircraftId)) err(where, `unknown aircraft ${a.aircraftId}`);
    const kindOk =
      (a.kind === "audio" && a.mime.startsWith("audio/")) ||
      ((a.kind === "image" || a.kind === "page") && a.mime.startsWith("image/")) ||
      (a.kind === "video" && a.mime.startsWith("video/")) ||
      (a.kind === "document" && !/^(audio|image|video)\//.test(a.mime));
    if (!kindOk) err(where, `kind ${a.kind} does not match file type ${a.mime}`);
    for (const l of a.links) {
      const ok =
        (l.label === "Aircraft" && aircraftType.has(l.id)) ||
        (l.label === "Flight" && flights.has(l.id)) ||
        (l.label === "TechLogEntry" && techLog.has(l.id)) ||
        (l.label === "Deferral" && deferrals.has(l.id)) ||
        (l.label === "System" &&
          !!a.aircraftId &&
          (systemsByType.get(aircraftType.get(a.aircraftId) ?? "")?.has(l.id) ?? false));
      if (!ok) err(where, `${l.rel} -> ${l.label} ${l.id} does not resolve`);
    }
  }
  return issues;
}

export interface AssetGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export function buildAssetGraph(ds: Dataset, assets: LoadedAsset[]): AssetGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const aircraftType = new Map(ds.fleet.aircraft.map((a) => [a.id, a.typeId]));
  for (const a of assets) {
    const props: Props = {
      kind: a.kind,
      title: a.title,
      path: a.path,
      mime: a.mime,
      sha256: a.sha256,
      sizeBytes: a.sizeBytes,
      createdAt: a.createdAt,
      text: a.text,
      aircraftId: a.aircraftId,
      typeId: a.aircraftId ? (aircraftType.get(a.aircraftId) ?? null) : null,
      origin: "synthetic",
    };
    nodes.push({ label: "Asset", id: a.id, props });
    if (a.aircraftId) edges.push(edge("ABOUT_AIRCRAFT", ["Asset", a.id], ["Aircraft", a.aircraftId]));
    for (const l of a.links) {
      const targetId = l.label === "System" ? systemId(aircraftType.get(a.aircraftId ?? "") ?? "", l.id) : l.id;
      edges.push(edge(l.rel, ["Asset", a.id], [l.label as Label, targetId], l.props ?? {}));
    }
  }
  return { nodes, edges };
}

/**
 * Page snapshots rendered by `npm run mmel`. Each becomes an Asset of kind
 * "page" that its relief rows point at. Missing snapshots are simply skipped.
 */
/** Where a relief row is printed, and what item it belongs to. */
export interface ReliefPage {
  page: number;
  label: string;
  ata: string;
  title: string;
}

export function buildPageAssets(
  root: string,
  pagesDir: string,
  typeId: string,
  sourceId: string,
  reliefPages: Map<string, ReliefPage>,
): AssetGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const dir = join(pagesDir, typeId.toLowerCase());
  if (!existsSync(dir)) return { nodes, edges };
  const available = new Set(readdirSync(dir).filter((f) => /^p\d{3}\.webp$/.test(f)));
  // A caption per page: its printed label and the items on it, so search and agents know what a page shows.
  const onPage = new Map<number, { label: string; items: Map<string, string> }>();
  for (const r of reliefPages.values()) {
    const p = onPage.get(r.page) ?? { label: r.label, items: new Map<string, string>() };
    p.items.set(r.ata, r.title);
    onPage.set(r.page, p);
  }
  const made = new Set<number>();
  for (const [reliefId, { page }] of reliefPages) {
    const file = `p${String(page).padStart(3, "0")}.webp`;
    if (!available.has(file)) continue;
    const id = `PAGE/${typeId}/${page}`;
    if (!made.has(page)) {
      made.add(page);
      const abs = join(dir, file);
      nodes.push({
        label: "Asset",
        id,
        props: {
          kind: "page",
          title: `${typeId} MMEL page ${onPage.get(page)?.label || page}`,
          path: relative(root, abs).split("\\").join("/"),
          mime: "image/webp",
          sha256: null,
          sizeBytes: statSync(abs).size,
          createdAt: null,
          text: `MMEL page ${onPage.get(page)?.label || page} (PDF page ${page}). Items: ${[...(onPage.get(page)?.items ?? new Map()).entries()]
            .map(([ata, title]) => `${ata} ${title}`)
            .join("; ")}.`,
          aircraftId: null,
          typeId,
          origin: "mmel",
        },
      });
      edges.push(edge("PAGE_OF", ["Asset", id], ["Source", sourceId], { page }));
    }
    edges.push(edge("ON_PAGE", ["Relief", reliefId], ["Asset", id]));
  }
  return { nodes, edges };
}

function edge(type: string, from: [Label, string], to: [Label, string], props: Props = {}): GraphEdge {
  return { type, from: { label: from[0], id: from[1] }, to: { label: to[0], id: to[1] }, props };
}
