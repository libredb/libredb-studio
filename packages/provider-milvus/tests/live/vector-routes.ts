/**
 * Writes tests/fixtures/vector/routes/milvus-v1.json from the pinned source (tests/live/vector-route-tables.ts),
 * refusing a source whose sha256 is not the pinned one, so the file is a function of that input alone. The source is
 * committed beside the table, as tests/fixtures/vector/routes/rest-summary-v3.0.x.tsv.
 *
 * Moved from Studio's tests/live/vector-routes.ts, which wrote the same file under Studio's tests/fixtures/vector/.
 *
 * Run by hand, never by `bun run test`, from the package directory:
 *   bun tests/live/vector-routes.ts --tsv tests/fixtures/vector/routes/rest-summary-v3.0.x.tsv
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  MILVUS_PREFIX,
  MILVUS_TSV_SHA256,
  milvusRoutesFromTsv,
  type RouteTable,
  sha256Hex,
} from "./vector-route-tables";

const ROOT = path.resolve(import.meta.dirname, "../..");
const OUT = path.join(ROOT, "tests/fixtures/vector/routes");
const BY = "tests/live/vector-routes.ts";
const MILVUS_SOURCE =
  "rest-summary-v3.0.x.tsv: one row per endpoint of Milvus's REST reference, milvus-io/web-content v3.0.x at 78d9def7";

function argument(name: string): string {
  const index = process.argv.indexOf(name);
  const value = index === -1 ? undefined : process.argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} <file> is required`);
  return value;
}

function pinned(file: string, sha256: string): string {
  const text = readFileSync(file, "utf8");
  const found = sha256Hex(text);
  if (found !== sha256) throw new Error(`${file} has the sha256 ${found}, not the pinned ${sha256}: nothing written`);
  return text;
}

function write(name: string, table: RouteTable): void {
  writeFileSync(path.join(OUT, name), `${JSON.stringify(table, null, 2)}\n`);
}

const tsv = pinned(argument("--tsv"), MILVUS_TSV_SHA256);
const milvus = milvusRoutesFromTsv(tsv);
mkdirSync(OUT, { recursive: true });
write("milvus-v1.json", {
  $generated: { by: BY, source: MILVUS_SOURCE, sha256: MILVUS_TSV_SHA256, scope: "v1" },
  engine: "milvus",
  prefix: MILVUS_PREFIX,
  routes: milvus,
});
console.error(`wrote ${milvus.length} Milvus routes`);
