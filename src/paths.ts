import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const DATA_DIR = fileURLToPath(new URL("../data", import.meta.url));
/**
 * The working store: a Relate directory store, so a live read-only follower
 * (`relate serve --read-only=live`) can tail its WAL while one process writes.
 */
export const DEFAULT_STORE = fileURLToPath(new URL("../build/store", import.meta.url));
/** Frozen single-file `.rl` releases made with `relate clone`. */
export const RELEASE_DIR = fileURLToPath(new URL("../build/releases", import.meta.url));
export const MMEL_DIR = fileURLToPath(new URL("../sources/extracted", import.meta.url));
