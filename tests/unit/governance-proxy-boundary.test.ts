/**
 * The proxy's governance boundary (docs/GOVERNANCE.md#runtime-settings).
 *
 * Route handlers apply runtime settings and the proxy never does, so the module graph of `src/proxy.ts` must not reach
 * the settings store, the governance pool, the snapshot loader or `pg`. The proxy may read the governance switch
 * (`src/lib/governance/config.ts`), which imports nothing but the environment.
 *
 * Asserted on the source graph with the scanner of tests/unit/governance-package-boundary.test.ts: it reads
 * double-quoted specifiers only, which `bun run format` guarantees, and dynamic `import("…")` edges count. Package
 * specifiers are kept, so an edge to `pg` is seen. Only value edges are walked, because what the proxy loads at run
 * time is the question: an `import type` or `export type` is erased before anything runs, and over such edges the
 * proxy's types do reach the storage and database providers, which import `pg` for the routes that use them.
 *
 * The boot checks of the two PostgreSQL URLs hold the same boundary for `pg`: `src/instrumentation.ts` runs them on
 * every boot, also with governance off and another storage provider, so they build each connection's config from a
 * module without `pg`, and only the pool, the listener and the storage provider load it.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";

// Anchored to this file, not to process.cwd().
const ROOT = path.resolve(import.meta.dir, "../..");
const SRC = path.join(ROOT, "src");

/** A specifier quoted inside a comment is not an edge; line comments go only when they own the line. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
}

/** The specifiers of every value edge: static imports and re-exports that are not type-only, and dynamic imports. */
function valueSpecifiersOf(source: string): string[] {
  const stripped = stripComments(source);
  return [
    ...[...stripped.matchAll(/(?:^|[\n;])\s*(?:import|export)\s+(type\s+)?(?:[^"';]*?\bfrom\s*)?"([^"]+)"/g)]
      .filter((match) => match[1] === undefined)
      .map((match) => match[2]),
    ...[...stripped.matchAll(/\b(?:import|require)\s*\(\s*"([^"]+)"/g)].map((match) => match[1]),
  ];
}

/** A specifier as the `@/` alias resolves it, or null for a package or a stylesheet. */
function resolveToSource(specifier: string, fromFile: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = path.join(SRC, specifier.slice(2));
  else if (specifier.startsWith(".")) base = path.resolve(path.dirname(fromFile), specifier);
  else return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const relative = (file: string): string => path.relative(ROOT, file).split(path.sep).join("/");

interface Walk {
  /** The source files reached, relative to the repository root. */
  readonly files: ReadonlySet<string>;
  /** The package specifiers imported anywhere on the way. */
  readonly packages: ReadonlySet<string>;
  /** `@/` or relative specifiers that resolved to no file: a walk that stopped early. */
  readonly unresolved: readonly string[];
}

function walkFrom(seed: string): Walk {
  const files = new Set<string>();
  const packages = new Set<string>();
  const unresolved: string[] = [];
  const queue = [path.join(ROOT, seed)];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (files.has(relative(file))) continue;
    files.add(relative(file));
    for (const specifier of valueSpecifiersOf(fs.readFileSync(file, "utf8"))) {
      const resolved = resolveToSource(specifier, file);
      if (resolved !== null) queue.push(resolved);
      else if (specifier.startsWith(".") || specifier.startsWith("@/")) {
        if (!specifier.endsWith(".css")) unresolved.push(`${relative(file)} -> ${specifier}`);
      } else packages.add(specifier);
    }
  }
  return { files, packages, unresolved };
}

const FORBIDDEN_MODULES = [
  "src/lib/governance/settings.ts",
  "src/lib/governance/db.ts",
  "src/lib/governance/snapshot.ts",
];

/** What holds or answers the settings of this server, and loads more than the environment to do it. */
const SETTINGS_MODULES = [
  "src/lib/settings/screen.ts",
  "src/lib/settings/change.ts",
  "src/lib/settings/locks.ts",
  "src/lib/settings/save.ts",
  "src/lib/settings/validate.ts",
  "src/lib/settings/warnings.ts",
];

/** What asks the AI model for Admin, Settings, which loads the agent's model client. */
const MODEL_TEST_MODULES = ["src/lib/settings/model-test.ts", "src/lib/settings/model-test-answer.ts"];

/** What the service answers its readers from: the rule of each value and the model's key. */
const SETTINGS_ANSWERS = [
  "src/lib/settings/accepted.ts",
  "src/lib/settings/model-key.ts",
  "src/lib/settings/stored-source.ts",
];

/** The service that holds the stored settings, with what signs their records: the boot starts it. */
const SETTINGS_SERVICE = ["src/lib/settings/stored.ts", "src/lib/storage/settings-record.ts", ...SETTINGS_ANSWERS];

/** What reads a setting for its feature, or answers the settings: each asks the service, which asks none of them. */
const SETTINGS_READERS = [
  "src/lib/api/object-download.ts",
  "src/lib/api/object-upload-limits.ts",
  "src/lib/llm/utils/config.ts",
  "src/lib/mcp/config.ts",
  "src/lib/settings/screen.ts",
];

const isPg = (specifier: string): boolean => specifier === "pg" || specifier.startsWith("pg/");

describe("the scanner reads what it claims to read", () => {
  test("a type-only edge is skipped and every other edge is kept", () => {
    const source = [
      'import type { A } from "./a";',
      'export type { B } from "./b";',
      'import { type C, d } from "./c";',
      'export { e } from "./e";',
      '// import "./commented";',
      'const f = await import("./f");',
    ].join("\n");

    expect(valueSpecifiersOf(source)).toEqual(["./c", "./e", "./f"]);
  });

  test("a walk from the snapshot loader reaches the settings store, the governance pool and pg", () => {
    // The positive control: a scanner that missed an edge kind would pass the boundary below vacuously.
    const loader = walkFrom("src/lib/governance/snapshot.ts");

    expect([...loader.files]).toEqual(expect.arrayContaining(FORBIDDEN_MODULES));
    expect([...loader.packages].some(isPg)).toBe(true);
    expect(loader.unresolved).toEqual([]);
  });
});

describe("src/proxy.ts", () => {
  test("src/proxy.ts never reaches the settings store, the governance pool or pg", () => {
    const proxy = walkFrom("src/proxy.ts");

    // The walk is deep and complete: it reaches the governance switch the proxy reads, and stops nowhere.
    expect([...proxy.files]).toContain("src/lib/governance/config.ts");
    // The bearer verifier the proxy calls (src/lib/oidc-bearer.ts) is inside the walk, so the boundary holds for it.
    expect([...proxy.files]).toEqual(expect.arrayContaining(["src/lib/oidc-bearer.ts", "src/lib/oidc-identity.ts"]));
    expect(proxy.files.size).toBeGreaterThan(10);
    expect(proxy.unresolved).toEqual([]);
    expect(FORBIDDEN_MODULES.filter((module) => proxy.files.has(module))).toEqual([]);
    expect([...proxy.packages].filter(isPg)).toEqual([]);
  });
});

describe("the settings", () => {
  test("src/proxy.ts never reaches the modules that hold or answer them", () => {
    const route = walkFrom("src/app/api/admin/settings/route.ts");
    const proxy = walkFrom("src/proxy.ts");

    // The positive control, as above: the route that answers the settings reaches every one of them.
    expect([...route.files]).toEqual(expect.arrayContaining(SETTINGS_MODULES));
    expect(SETTINGS_MODULES.filter((module) => proxy.files.has(module))).toEqual([]);
  });

  test("src/proxy.ts never reaches the model test, and neither does the route that answers the settings", () => {
    const route = walkFrom("src/app/api/admin/settings/model-test/route.ts");
    const others = [walkFrom("src/proxy.ts"), walkFrom("src/app/api/admin/settings/route.ts")];

    expect([...route.files]).toEqual(expect.arrayContaining(MODEL_TEST_MODULES));
    expect(MODEL_TEST_MODULES.filter((module) => others.some(({ files }) => files.has(module)))).toEqual([]);
  });

  test("src/proxy.ts reaches the reader of the settings and never the service, which the boot does", () => {
    const boot = walkFrom("src/instrumentation.ts");
    const proxy = walkFrom("src/proxy.ts");

    // The readers of the MCP settings, which the proxy calls, ask it (src/lib/mcp/config.ts).
    expect([...proxy.files]).toContain("src/lib/settings/values.ts");
    expect([...boot.files]).toEqual(expect.arrayContaining(SETTINGS_SERVICE));
    expect(SETTINGS_SERVICE.filter((module) => proxy.files.has(module))).toEqual([]);
  });

  test("the stored settings service reaches the store and no reader of a setting", () => {
    const service = walkFrom("src/lib/settings/stored.ts");

    expect([...service.files]).toContain("src/lib/storage/factory.ts");
    expect(service.unresolved).toEqual([]);
    expect(SETTINGS_READERS.filter((module) => !fs.existsSync(path.join(ROOT, module)))).toEqual([]);
    expect(SETTINGS_READERS.filter((module) => service.files.has(module))).toEqual([]);
  });

  test("src/proxy.ts reaches the order of precedence and the words for a value not known, and nothing else of theirs", () => {
    const settings = [...walkFrom("src/proxy.ts").files].filter((file) => file.startsWith("src/lib/settings/"));
    expect(settings.toSorted()).toEqual(["src/lib/settings/unknown.ts", "src/lib/settings/values.ts"]);
  });

  test.each(["src/lib/settings/values.ts", "src/lib/settings/unknown.ts", "src/lib/settings/document.ts"])(
    "%s imports nothing at run time, so the proxy and the npm library may reach it",
    (module) => {
      expect(valueSpecifiersOf(fs.readFileSync(path.join(ROOT, module), "utf8"))).toEqual([]);
    },
  );
});

describe("the boot checks of the PostgreSQL URLs", () => {
  test.each([
    ["src/lib/governance/preflight.ts", "src/lib/governance/connection-config.ts"],
    ["src/lib/storage/url-preflight.ts", "src/lib/storage/pool-config.ts"],
  ])("%s builds the connection's config and never reaches pg", (preflight, config) => {
    const check = walkFrom(preflight);

    // The walk reaches the config the connection is built from, and the parser both read the URL with.
    expect([...check.files]).toContain(config);
    expect([...check.packages]).toContain("pg-connection-string");
    expect(check.unresolved).toEqual([]);
    expect([...check.packages].filter(isPg)).toEqual([]);
  });
});
