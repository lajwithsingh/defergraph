/**
 * Local text embeddings for hybrid (meaning + keyword) search.
 *
 * The model (all-MiniLM-L6-v2, Apache-2.0, 384 dimensions) runs on this
 * machine through @huggingface/transformers. It is downloaded once into
 * build/models; after that everything works offline and no API key is used.
 * Vectors are cached by text hash in build/embeddings-cache.bin so a rebuild
 * only embeds text that changed.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Connection } from "./db.js";
import { inTransaction } from "./db.js";
import { ROOT } from "./paths.js";

export const EMBEDDING_MODEL = "Xenova/all-MiniLM-L6-v2";
export const EMBEDDING_DIMS = 384;
const MODEL_DIR = join(ROOT, "build", "models");
const CACHE_FILE = join(ROOT, "build", "embeddings-cache.bin");

export type Embedder = (texts: string[]) => Promise<number[][]>;

let embedderPromise: Promise<Embedder> | null = null;

/** The shared local embedder; the first call loads (and if needed downloads) the model. */
export function getEmbedder(): Promise<Embedder> {
  embedderPromise ??= (async () => {
    const { env, pipeline } = await import("@huggingface/transformers");
    env.cacheDir = MODEL_DIR;
    const extract = await pipeline("feature-extraction", EMBEDDING_MODEL, { dtype: "q8" });
    return async (texts: string[]) => {
      if (texts.length === 0) return [];
      const out = await extract(texts, { pooling: "mean", normalize: true });
      const data = out.data as Float32Array;
      return texts.map((_, i) => Array.from(data.subarray(i * EMBEDDING_DIMS, (i + 1) * EMBEDDING_DIMS)));
    };
  })();
  return embedderPromise;
}

/** True when the model is already on disk, so no download is needed. */
export function modelAvailable(): boolean {
  return existsSync(join(MODEL_DIR, ...EMBEDDING_MODEL.split("/")));
}

// ---------- cache: sha1(text) -> Float32 vector ----------

const hash = (s: string) => createHash("sha1").update(s).digest("hex");

function loadCache(): Map<string, number[]> {
  const cache = new Map<string, number[]>();
  if (!existsSync(CACHE_FILE)) return cache;
  const buf = readFileSync(CACHE_FILE);
  const entry = 20 + EMBEDDING_DIMS * 4;
  for (let off = 0; off + entry <= buf.length; off += entry) {
    const key = buf.subarray(off, off + 20).toString("hex");
    const vec = new Float32Array(buf.buffer.slice(buf.byteOffset + off + 20, buf.byteOffset + off + entry));
    cache.set(key, Array.from(vec));
  }
  return cache;
}

function saveCache(cache: Map<string, number[]>) {
  mkdirSync(dirname(CACHE_FILE), { recursive: true });
  const entry = 20 + EMBEDDING_DIMS * 4;
  const buf = Buffer.alloc(cache.size * entry);
  let off = 0;
  for (const [key, vec] of cache) {
    Buffer.from(key, "hex").copy(buf, off);
    Buffer.from(new Float32Array(vec).buffer).copy(buf, off + 20);
    off += entry;
  }
  writeFileSync(CACHE_FILE, buf);
}

// ---------- adding vectors to the graph ----------

/** What gets embedded: the text a person would search for on each kind of node. */
const SOURCES = [
  { label: "Relief", text: "n.ata + ' ' + n.title + '. ' + coalesce(n.variantTitle, '') + ' ' + coalesce(n.remarks, '')" },
  { label: "Asset", text: "n.title + '. ' + coalesce(n.text, '')" },
  { label: "TechLogEntry", text: "n.text" },
] as const;

export interface EmbeddingStats {
  embedded: number;
  fromCache: number;
  newlyComputed: number;
  ms: number;
}

/**
 * Give every relief row, evidence file and write-up an `embedding` vector,
 * so the vector indexes in schema.cypher can serve meaning-based search.
 */
export async function addEmbeddings(conn: Connection, embed?: Embedder): Promise<EmbeddingStats> {
  const started = performance.now();
  const cache = loadCache();
  const todo: { label: string; id: string; text: string; key: string }[] = [];
  for (const s of SOURCES) {
    for (const row of conn.query(`MATCH (n:${s.label}) RETURN n.id AS id, ${s.text} AS text`).rows) {
      const text = String(row.text ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
      if (text) todo.push({ label: s.label, id: String(row.id), text, key: hash(text) });
    }
  }
  const missing = [...new Set(todo.filter((t) => !cache.has(t.key)).map((t) => t.text))];
  if (missing.length) {
    const run = embed ?? (await getEmbedder());
    for (let i = 0; i < missing.length; i += 32) {
      const batch = missing.slice(i, i + 32);
      const vecs = await run(batch);
      batch.forEach((t, j) => cache.set(hash(t), vecs[j]!));
    }
    saveCache(cache);
  }
  inTransaction(conn, () => {
    for (const s of SOURCES) {
      const rows = todo.filter((t) => t.label === s.label).map((t) => ({ id: t.id, emb: cache.get(t.key)! }));
      for (let i = 0; i < rows.length; i += 500) {
        conn.query(
          `UNWIND $rows AS row MATCH (n:${s.label} {id: row.id}) SET n.embedding = vector(row.emb, ${EMBEDDING_DIMS}, FLOAT32)`,
          { rows: rows.slice(i, i + 500) },
        );
      }
    }
  });
  return {
    embedded: todo.length,
    fromCache: todo.length - missing.length,
    newlyComputed: missing.length,
    ms: Math.round(performance.now() - started),
  };
}

/** Embed one search query. */
export async function embedQuery(text: string, embed?: Embedder): Promise<number[]> {
  const run = embed ?? (await getEmbedder());
  return (await run([text]))[0]!;
}
