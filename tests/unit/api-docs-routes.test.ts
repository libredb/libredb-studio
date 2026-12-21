/**
 * Drift guard for the route table of docs/API_DOCS.md ("Routes").
 *
 * Every tracked `src/app/**\/route.ts` is one route: its path is the file's directory under `src/app`, with a dynamic
 * segment written as the directory names it (`/api/storage/[collection]`), and its methods are the HTTP method
 * functions the file exports (`export function GET` or `export async function GET`). The table holds one row per
 * route, in the form `| \`<path>\` | <methods, comma separated> | ... |`, and no other row, so a route added, removed
 * or given another method changes the table in the same pull request.
 *
 * A route file that exports a method any other way (`export const GET`, `export { GET }`) is refused by name, since
 * this reader would not see it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { trackedFiles } from "../helpers/repo-text-scope";

const ROOT = join(import.meta.dir, "..", "..");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const DECLARED = new RegExp(`^export (?:async )?function (${METHODS.join("|")})\\b`, "gm");
const OTHER_FORM = new RegExp(
  `^export (?:const|let|var) (?:${METHODS.join("|")})\\b|^export \\{[^}]*\\b(?:${METHODS.join("|")})\\b`,
  "m",
);

interface Route {
  readonly path: string;
  readonly methods: readonly string[];
}

/** The route a tracked route file serves, read under the rules of the module docblock. */
function routeOf(file: string, source: string): Route {
  if (OTHER_FORM.test(source)) throw new Error(`${file} exports a method in a form this guard does not read`);
  const methods = [...source.matchAll(DECLARED)].map((match) => match[1]);
  const path = `/${file.slice("src/app/".length, -"/route.ts".length)}`;
  return { path, methods: [...methods].sort() };
}

/** The rows of the `## Routes` section of `text`, each as its path and its sorted methods. */
function tableRoutes(text: string): Route[] {
  const start = text.indexOf("\n## Routes\n");
  if (start < 0) throw new Error("docs/API_DOCS.md has no Routes section");
  const end = text.indexOf("\n## ", start + 1);
  const section = text.slice(start, end < 0 ? undefined : end);
  return section
    .split(/\r?\n/)
    .filter((line) => line.startsWith("| `/"))
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .map(([, path, methods]) => ({
      path: path.replaceAll("`", ""),
      methods: methods
        .split(",")
        .map((method) => method.trim())
        .sort(),
    }));
}

describe("API_DOCS route table", () => {
  test("a route file's path and methods are read from its directory and its exported functions", () => {
    const source = [
      "export async function GET() {}",
      "export function DELETE() {}",
      "async function POST() {}",
      "export async function GETTER() {}",
    ].join("\n");
    expect(routeOf("src/app/api/storage/[collection]/route.ts", source)).toEqual({
      path: "/api/storage/[collection]",
      methods: ["DELETE", "GET"],
    });
  });

  test("a method exported in another form is refused by file", () => {
    expect(() => routeOf("src/app/api/x/route.ts", "export const GET = handler;")).toThrow(
      "src/app/api/x/route.ts exports a method in a form this guard does not read",
    );
    expect(() => routeOf("src/app/api/x/route.ts", "export { GET, POST } from './handlers';")).toThrow(
      "src/app/api/x/route.ts exports a method in a form this guard does not read",
    );
  });

  test("the route table has one row per route file, with the methods the file exports, and no other row", () => {
    const files = trackedFiles(ROOT).filter((file) => file.startsWith("src/app/") && file.endsWith("/route.ts"));
    expect(files.length).toBeGreaterThan(0);
    const routes = files
      .map((file) => routeOf(file, readFileSync(join(ROOT, file), "utf8")))
      .sort((a, b) => a.path.localeCompare(b.path));
    const rows = tableRoutes(readFileSync(join(ROOT, "docs/API_DOCS.md"), "utf8")).sort((a, b) =>
      a.path.localeCompare(b.path),
    );
    expect(rows).toEqual(routes);
  });
});
