/**
 * One host core across two bundles of one process (docs/providers/CONTRACT.md, clauses C-51 and C-52), in the test process.
 *
 * Next.js loads instrumentation, which installs the host core, and each route handler as separate module instances,
 * each with its own copy of Studio's error classes. This file reproduces that with two `Bun.build` bundles of Studio's
 * source, each with its own copy of the errors, the SDK, the core and the facade: `boot.mjs`, the composition root that
 * installs `createHostCore()`, and `route.mjs`, which runs the object tree's reads on a provider package's session.
 * The route ran the editor query on a legacy provider's bridged console target before LibreDB, the last legacy engine,
 * moved into its provider package (#3182); a package's console target reads its engine's record, which a route bundle
 * built from the sources alone holds no catalog for, while the object tree reads the session alone. Both load into this
 * process with
 * `import()`. A bundle is named `.mjs`: written as `.js` beside its `.ts` entry, bun imports the `.ts` source instead,
 * and the two "bundles" would be one module instance.
 *
 * tests/live/host-core-live.ts holds the same rule live against the built standalone server.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { TreeAnswer } from "@libredb/provider-sdk/calls";
import { composeObjectModel } from "@libredb/provider-sdk/manifest";
import { declaredObjectModel } from "../../../helpers/declared-object-model";

const SOURCE = path.resolve(import.meta.dir, "..", "..", "..", "..", "src");
const source = (...parts: string[]): string => JSON.stringify(path.join(SOURCE, ...parts));

/** A host core as a bundle answers it: the tree call, typed loosely, since each bundle has its own copy. */
interface CoreShape {
  readonly treeCall: (...args: never[]) => unknown;
}

/** What the boot bundle exports: the composition root's install and its own copy of the errors. */
interface BootBundle {
  boot(): CoreShape;
  installHostCore(core: CoreShape, root: "test"): void;
  forgetHostCore(): void;
  QueryCancelledError: new (message: string) => Error;
  StudioTimeoutRefusal: new (message: string) => Error;
  QueryError: new (message: string) => Error;
}

/** What the route bundle exports: the facade, the slot's reader and its own copy of the errors and the record readers. */
interface RouteBundle {
  objectTree(
    target: object,
    caller: AbortSignal,
    route: string,
  ): { listContainers(): Promise<unknown[]>; countObjects(container: string[]): Promise<unknown> };
  hostCore(): CoreShape;
  errorKind(error: unknown): string;
  errorOutcome(error: unknown): string;
  QueryCancelledError: new (message: string) => Error;
  StudioTimeoutRefusal: new (message: string) => Error;
  QueryError: new (message: string) => Error;
}

const directory = mkdtempSync(path.join(tmpdir(), "studio-cross-bundle-"));
let boot: BootBundle;
let route: RouteBundle;

/** Bundles `entry` (its text) on its own into `<directory>/<name>/bundle.mjs` and imports it. */
async function bundled<T>(name: string, entry: string[]): Promise<T> {
  const folder = path.join(directory, name);
  const file = path.join(folder, "entry.ts");
  await Bun.write(file, entry.join("\n"));
  const build = await Bun.build({ entrypoints: [file], outdir: folder, naming: "bundle.mjs", target: "node" });
  if (!build.success) throw new Error(`Bun.build could not bundle ${name}: ${build.logs.join("\n")}`);
  return (await import(pathToFileURL(path.join(folder, "bundle.mjs")).href)) as T;
}

beforeAll(async () => {
  writeFileSync(path.join(directory, "package.json"), JSON.stringify({ type: "module" }));
  boot = await bundled<BootBundle>("boot", [
    `import { createHostCore } from ${source("lib", "provider-host", "core", "host-core.ts")};`,
    `import { installHostCore } from ${source("lib", "provider-host", "instance.ts")};`,
    `export { forgetHostCore, installHostCore } from ${source("lib", "provider-host", "instance.ts")};`,
    `export { QueryCancelledError, QueryError, StudioTimeoutRefusal } from ${source("lib", "db", "errors.ts")};`,
    'export function boot() { const core = createHostCore(); installHostCore(core, "test"); return core; }',
    "",
  ]);
  route = await bundled<RouteBundle>("route", [
    `export { objectTree } from ${source("lib", "api", "object-tree.ts")};`,
    `export { hostCore } from ${source("lib", "provider-host", "instance.ts")};`,
    `export { errorKind, errorOutcome } from ${source("lib", "db", "error-record.ts")};`,
    `export { QueryCancelledError, QueryError, StudioTimeoutRefusal } from ${source("lib", "db", "errors.ts")};`,
    "",
  ]);
});

afterEach(() => {
  boot.forgetHostCore();
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A session's calls offering the object tree and nothing else. */
const TREE_CALLS = {
  console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
  objects: { tree: "offered", source: "not-offered" },
  maintenance: { run: "not-offered", preview: "not-offered" },
  monitoring: { panel: "not-offered", poolStats: "not-offered" },
};

/**
 * An object model of one schema level and a table kind, composed as a session holds it, built in the test process:
 * plain data each bundle reads.
 */
const OBJECT_MODEL = composeObjectModel(
  declaredObjectModel({
    containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    objectKinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
  } as unknown as Parameters<typeof declaredObjectModel>[0]),
);

/**
 * A tree target of a provider package's session form whose tree function answers `answer` for a containers read, or
 * throws it, under the statement timeout `timeout`: no environment of its own and no marks.
 */
function target(answer: TreeAnswer | Error, timeout = 60_000): object {
  return {
    session: {
      calls: TREE_CALLS,
      objectModel: OBJECT_MODEL,
      tree: async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
    env: { get: () => undefined },
    timeout: () => timeout,
    wholeServer: () => null,
    started: () => undefined,
    ended: () => undefined,
  };
}

const oneSchema: TreeAnswer = { containers: [{ path: ["app"], name: "app", level: 0 }] };

describe("one host core across two bundles", () => {
  test("the two bundles hold two copies of Studio's errors, as instrumentation and a route do", () => {
    expect(boot.QueryCancelledError).not.toBe(route.QueryCancelledError);
    expect(new boot.QueryCancelledError("x")).not.toBeInstanceOf(route.QueryCancelledError);
    expect(new route.StudioTimeoutRefusal("x")).not.toBeInstanceOf(boot.StudioTimeoutRefusal);
  });

  test("a route runs the host core instrumentation installed, and builds none of its own", async () => {
    const installed = boot.boot();
    expect(route.hostCore()).toBe(installed);

    // The installed core, replaced by one that counts its calls: the route's facade reaches only what is installed.
    boot.forgetHostCore();
    const { treeCall } = installed;
    const calls: string[] = [];
    boot.installHostCore(
      Object.freeze({
        treeCall: (...args: never[]) => {
          calls.push("tree");
          return treeCall(...args);
        },
      }),
      "test",
    );
    const answered = await route.objectTree(target(oneSchema), new AbortController().signal, "test").listContainers();

    expect(answered).toEqual([...oneSchema.containers]);
    expect(calls).toEqual(["tree"]);
  });

  test("a refusal the host core answers as a record becomes the route bundle's own class", async () => {
    boot.boot();
    const gone = new AbortController();
    gone.abort(new DOMException("The request went away.", "AbortError"));

    const [pastDeadline, callerGone] = await Promise.all([
      route
        .objectTree(target(oneSchema, -70_000), new AbortController().signal, "test")
        .listContainers()
        .catch((error: unknown) => error),
      route
        .objectTree(target(oneSchema), gone.signal, "test")
        .listContainers()
        .catch((error: unknown) => error),
    ]);

    expect(pastDeadline).toBeInstanceOf(route.StudioTimeoutRefusal);
    expect(pastDeadline).not.toBeInstanceOf(boot.StudioTimeoutRefusal);
    expect(route.errorKind(pastDeadline)).toBe("studio-timeout-refusal");
    expect(route.errorOutcome(pastDeadline)).toBe("not-sent");
    expect(callerGone).toBeInstanceOf(route.QueryCancelledError);
    expect(callerGone).not.toBeInstanceOf(boot.QueryCancelledError);
    expect(route.errorKind(callerGone)).toBe("cancelled");
    expect(route.errorOutcome(callerGone)).toBe("not-sent");
  });

  test("a session error the route bundle built passes through the host core by reference", async () => {
    boot.boot();
    const failure = new route.QueryError(`relation ${randomUUID()} does not exist`);

    const caught = await route
      .objectTree(target(failure), new AbortController().signal, "test")
      .listContainers()
      .catch((error: unknown) => error);

    expect(caught).toBe(failure);
    expect(caught).toBeInstanceOf(route.QueryError);
    expect(caught).not.toBeInstanceOf(boot.QueryError);
  });
});
