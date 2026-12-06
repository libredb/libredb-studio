/**
 * Writes tests/fixtures/vector/corpus/milvus-requests.json (tests/live/vector-corpus-derive.ts): the nine Milvus
 * console requests.
 *
 * Moved from Studio's tests/live/vector-corpus.ts, which wrote the same file under Studio's tests/fixtures/vector/.
 *
 * Run by hand, never by `bun run test`, from the package directory:
 *   bun tests/live/vector-corpus.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MILVUS_REQUESTS } from "./vector-corpus-derive";

const ROOT = path.resolve(import.meta.dirname, "../..");
const OUT = path.join(ROOT, "tests/fixtures/vector/corpus");
const BY = "tests/live/vector-corpus.ts";

mkdirSync(OUT, { recursive: true });
writeFileSync(
  path.join(OUT, "milvus-requests.json"),
  `${JSON.stringify({ $generated: { by: BY, source: "the vector-family design's Milvus console examples" }, requests: MILVUS_REQUESTS }, null, 2)}\n`,
);
console.error(`wrote ${MILVUS_REQUESTS.length} Milvus requests`);
