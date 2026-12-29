/**
 * No package code runs in the browser: the modules that write a tree click's and Generate Query's request in the
 * browser (the tab manager, the dispatcher and the query generators' registry) reach, through their VALUE imports (a
 * type-only import is erased), no module of Studio's provider host, which calls a package's functions on the server
 * (src/lib/provider-host/dialect-requests.ts), and no provider package's code: of the `@libredb` packages, only the SDK.
 *
 * The published library's browser entries (its workspace and components entries) hold the same line for the request
 * writer of the library's server: the embedded workspace asks its host, so neither entry reaches the module that calls a
 * package's request function, the module that calls any package function, or the library's server admission.
 *
 * The scanner is the one tests/unit/lib/agent/client-import-boundary.test.ts walks with: double-quoted specifiers only
 * (the formatter writes double quotes, bun fmt's default, held by `bun run format`), comments stripped first, and an
 * import whose every name is a type erased.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../../..");

/** The browser's writers of a dialect's requests. */
const ENTRIES = ["src/hooks/use-tab-manager.ts", "src/lib/query-generators.ts", "src/lib/db/query-generators/index.ts"];

/** A module of Studio's provider host, or a package of the workspace other than the SDK. */
const SERVER_ONLY = [
  /^src\/lib\/provider-host\//,
  /^packages\/provider-(?!sdk\/)/,
  /^@libredb\/provider-(?!sdk(\/|$))/,
];

/** The value specifiers one source file imports or re-exports. */
function valueSpecifiers(source: string): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
  const specifiers: string[] = [];
  for (const match of stripped.matchAll(/(?:^|[\n;])\s*(?:import|export)\s+(type\s+)?([^"';]*?\bfrom\s*)?"([^"]+)"/g)) {
    if (match[1] !== undefined) continue;
    const named = /\{([^}]*)\}/.exec(match[2] ?? "");
    const names = named?.[1]
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    const clauseHasDefault = /^\s*(import|export)?\s*[\w$]+\s*(,|from)/.test(match[2] ?? "");
    if (names !== undefined && names.length > 0 && !clauseHasDefault && names.every((name) => name.startsWith("type ")))
      continue;
    specifiers.push(match[3] as string);
  }
  for (const match of stripped.matchAll(/\b(?:import|require)\s*\(\s*"([^"]+)"/g)) specifiers.push(match[1] as string);
  return specifiers;
}

/** The repository path `specifier` resolves to from `fromFile`, with forward slashes, or null. */
function resolveSource(specifier: string, fromFile: string): string | null {
  const base = specifier.startsWith("@/")
    ? path.join(ROOT, "src", specifier.slice(2))
    : path.resolve(path.dirname(path.join(ROOT, fromFile)), specifier);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return path.relative(ROOT, candidate).split(path.sep).join("/");
    }
  }
  return null;
}

/** Every source file and every bare package a value walk from `entries` reaches; packages are listed, not followed. */
function walk(entries: readonly string[], read: (file: string) => string): string[] {
  const reached = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (reached.has(file)) continue;
    reached.add(file);
    for (const specifier of valueSpecifiers(read(file))) {
      if (!specifier.startsWith("@/") && !specifier.startsWith(".")) {
        reached.add(specifier);
        continue;
      }
      const resolved = resolveSource(specifier, file);
      if (resolved === null) {
        // A stylesheet or a JSON document holds no code to follow.
        if (specifier.endsWith(".css") || specifier.endsWith(".json")) continue;
        throw new Error(`${file} imports ${specifier}, which resolves to no source file`);
      }
      queue.push(resolved);
    }
  }
  return [...reached];
}

const fromDisk = (file: string): string => readFileSync(path.join(ROOT, file), "utf8");

describe("the browser's request writers", () => {
  test("the browser's request writers import no provider host module and no package code", () => {
    const reached = walk(ENTRIES, fromDisk);
    // Vacuity: the walk reaches the registry's generator rows.
    expect(reached).toContain("src/lib/db/query-generators/request-template.ts");
    expect(reached.filter((file) => SERVER_ONLY.some((pattern) => pattern.test(file)))).toEqual([]);
  });

  test("the walker sees a value import of the provider host where one is written, the control", () => {
    const planted = `${fromDisk(ENTRIES[0] as string)}\nimport { writePackageRequest } from "@/lib/provider-host/dialect-requests";\n`;
    const reached = walk(ENTRIES, (file) => (file === ENTRIES[0] ? planted : fromDisk(file)));
    expect(reached).toContain("src/lib/provider-host/dialect-requests.ts");
  });
});

/** The published library's browser entries. */
const LIBRARY_BROWSER_ENTRIES = ["src/exports/workspace.ts", "src/exports/components.ts"];

/** The server modules that write a package engine's request, call a package's function, or admit the library's packages. */
const REQUEST_WRITERS_OF_THE_SERVER = [
  "src/lib/provider-host/dialect-requests.ts",
  "src/lib/provider-host/package-functions.ts",
  "src/lib/provider-host/library-admission.ts",
];

/** What of `reached` is a request writer of the server or a provider package's code other than the SDK's. */
function serverRequestReach(reached: readonly string[]): string[] {
  return reached.filter(
    (file) =>
      REQUEST_WRITERS_OF_THE_SERVER.includes(file) || SERVER_ONLY.slice(1).some((pattern) => pattern.test(file)),
  );
}

describe("the library's browser entries", () => {
  test("the library's browser entries reach no request writer of the server", () => {
    const reached = walk(LIBRARY_BROWSER_ENTRIES, fromDisk);
    // Vacuity: the walk reaches the adapter that asks the host for a request.
    expect(reached).toContain("src/workspace/hooks/use-connection-adapter.ts");
    expect(serverRequestReach(reached)).toEqual([]);
  });

  test("the walker sees a value import of the server's request writer planted in the adapter, the control", () => {
    const adapter = "src/workspace/hooks/use-connection-adapter.ts";
    const planted = `${fromDisk(adapter)}\nimport { writePackageRequest } from "@/lib/provider-host/dialect-requests";\n`;
    const reached = walk(LIBRARY_BROWSER_ENTRIES, (file) => (file === adapter ? planted : fromDisk(file)));
    expect(serverRequestReach(reached)).toContain("src/lib/provider-host/dialect-requests.ts");
  });
});
