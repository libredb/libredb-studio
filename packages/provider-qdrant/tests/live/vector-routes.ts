/**
 * Writes tests/fixtures/routes/ from the pinned OpenAPI document (tests/evidence/route-tables.ts), refusing a document
 * whose sha256 is not the pinned one, so the two files are a function of that input alone. The Qdrant half of
 * what was Studio's tests/live/vector-routes.ts, which wrote them first under this same path.
 *
 * Run by hand, never by `bun run test`, from the package directory:
 *   bun tests/live/vector-routes.ts --openapi <qdrant v1.19.1 openapi.json>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { QDRANT_SPEC_SHA256, qdrantRoutesFromOpenApi, type RouteTable, sha256Hex } from "../evidence/route-tables";

const ROOT = path.resolve(import.meta.dirname, "../..");
const OUT = path.join(ROOT, "tests/fixtures/routes");
const BY = "tests/live/vector-routes.ts";
const SOURCE = "github.com/qdrant/qdrant docs/redoc/master/openapi.json at tag v1.19.1";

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

const openapi = JSON.parse(pinned(argument("--openapi"), QDRANT_SPEC_SHA256)) as unknown;
const v1 = qdrantRoutesFromOpenApi(openapi, "v1");
const full = qdrantRoutesFromOpenApi(openapi, "full");
mkdirSync(OUT, { recursive: true });
write("qdrant-v1.json", {
  $generated: { by: BY, source: SOURCE, sha256: QDRANT_SPEC_SHA256, scope: "v1" },
  engine: "qdrant",
  prefix: "/",
  routes: v1,
});
write("qdrant-full.json", {
  $generated: { by: BY, source: SOURCE, sha256: QDRANT_SPEC_SHA256, scope: "full" },
  engine: "qdrant",
  prefix: "/",
  routes: full,
});
console.error(`wrote ${v1.length} v1 routes and ${full.length} routes`);
