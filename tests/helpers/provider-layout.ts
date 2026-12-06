/**
 * Where a type-id's provider triad lives (CLAUDE.md, the provider triad under "Rules & patterns"): the provider
 * package `packages/provider-<name>/` whose provider manifest (`libredb-provider.json`) declares the type-id among its
 * `engines[].id`, with its code under `src/`, shared by every type-id it serves, and the type-id's integration test
 * `tests/integration/<type-id>-provider.test.ts`. A package serves exactly the type-ids its manifest declares, `<name>`
 * is one of them (which one is the author's choice), and each type-id is declared by exactly one package; a directory
 * `packages/provider-<type-id>/` claims its type-id even when its manifest is missing, so the missing manifest is
 * named. Only the provider manifests are read: every engine is served by a provider package, and Studio keeps no
 * provider code of its own.
 *
 * The document leg is paused until the documentation is written end to end in M18b (owner, 2026-12-04): the package
 * documents under `packages/provider-<name>/docs/` stay as written, neither required nor read here.
 *
 * Each refusal names the paths it is about, so a failing test says what to add, move or delete:
 * - a type-id no provider package declares is refused, because nothing serves it;
 * - a type-id two packages declare is refused, naming both, because a test that took either would read the wrong one;
 * - a package's integration test `tests/integration/<x>-provider.test.ts` for an engine id `x` its manifest does not
 *   declare is refused, in the package that serves the type-id resolved and in any other workspace package, because a
 *   test outside the package that serves its type-id would never be read as that type-id's; an engine id is an id a
 *   provider manifest declares, so a package test such as `agent-provider.test.ts`, named for no engine, is not a
 *   type-id's integration test;
 * - a package whose manifest does not declare the type-id its directory names is refused, because the directory name
 *   would then claim a type-id the package does not serve;
 * - a package whose manifest's engine for its type-id states its statement language as data (`statementLanguageData`)
 *   keeps no agent leg in core, its overlay being its manifest's `agent.overlay`, so an overlay module left for that
 *   language (`src/lib/agent/languages/<language>/engines/<type-id>.ts`) is refused by name.
 *
 * A refusal about a package as a whole (the package rules above) carries no type-id prefix and reads the same whichever
 * type-id is resolved, so {@link providerTriadViolations} lists it once for a package serving several.
 * A manifest that is not JSON, has no `engines` array or holds an engine without a string `id` throws, naming the file.
 *
 * Every path is absolute, built with `path.join(root, ...)`; messages name repository-relative paths joined with `/`,
 * so they read the same on every platform. The root is a parameter, so a test can run the rules on a planted root.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { providerPackageDirectories, workspacePackageDirectories } from "../../scripts/workspace-packages.mjs";

export interface ProviderTriad {
  readonly type: string;
  /** The package's `src` directory. */
  readonly code: string;
  readonly integrationTest: string;
  /**
   * The agent leg's overlay module in core: null for every provider package, which keeps no agent leg in core. The
   * member goes with the agent leg's machinery.
   */
  readonly agent: { readonly overlay: string } | null;
}

type Segments = readonly string[];

const MANIFEST = "libredb-provider.json";

const TESTS_FOR_DECLARED = "a package's integration tests are for the type-ids its provider manifest declares";

const INTEGRATION_TEST = /^(.+)-provider\.test\.ts$/;

function relative(segments: Segments): string {
  return segments.join("/");
}

function isFile(root: string, segments: Segments): boolean {
  const file = path.join(root, ...segments);
  return existsSync(file) && statSync(file).isFile();
}

function isDirectory(root: string, segments: Segments): boolean {
  const directory = path.join(root, ...segments);
  return existsSync(directory) && statSync(directory).isDirectory();
}

/**
 * The engine ids the provider manifest of every provider package under `root` declares, keyed by package directory; a
 * provider package with no manifest has no entry.
 *
 * @throws {Error} Naming the file, for a manifest that is not JSON, has no `engines` array, or holds an engine without
 *   a string `id`.
 */
function declaredEngines(root: string): ReadonlyMap<string, readonly string[]> {
  const declared = new Map<string, readonly string[]>();
  for (const directory of providerPackageDirectories(root) as string[]) {
    const file = [...directory.split("/"), MANIFEST];
    if (!isFile(root, file)) continue;
    let parsed: { readonly engines?: unknown };
    try {
      parsed = JSON.parse(readFileSync(path.join(root, ...file), "utf8")) as { readonly engines?: unknown };
    } catch (error) {
      throw new Error(`${relative(file)} is not JSON: ${(error as Error).message}`, { cause: error });
    }
    if (!Array.isArray(parsed.engines)) throw new Error(`${relative(file)} has no engines array.`);
    declared.set(
      directory,
      parsed.engines.map((engine: unknown, index: number) => {
        const id = (engine as { readonly id?: unknown } | null)?.id;
        if (typeof id !== "string") throw new Error(`${relative(file)}: engine ${index} has no string id.`);
        return id;
      }),
    );
  }
  return declared;
}

/** The engine ids in `engines` whose integration test `directory` holds under `tests/integration/`, in file name order. */
function integrationTestIds(root: string, directory: string, engines: ReadonlySet<string>): string[] {
  const tests = [...directory.split("/"), "tests", "integration"];
  if (!isDirectory(root, tests)) return [];
  return readdirSync(path.join(root, ...tests))
    .sort()
    .flatMap((file) => {
      const match = INTEGRATION_TEST.exec(file);
      const id = match?.[1];
      return id !== undefined && engines.has(id) && isFile(root, [...tests, file]) ? [id] : [];
    });
}

/** The package-level refusal for `directory` holding the integration test of `type`, which its manifest omits. */
function undeclaredTest(directory: string, type: string, hasManifest: boolean): string {
  const declares = hasManifest
    ? `${directory}/${MANIFEST} declares no engine ${type}`
    : `${directory} holds no ${MANIFEST} to declare an engine ${type}`;
  return `${directory} holds tests/integration/${type}-provider.test.ts, but ${declares}: ${TESTS_FOR_DECLARED}.`;
}

/**
 * The package-level refusals of the provider package `directory`, whose manifest declares `engines`, among the engine
 * ids `known`.
 */
function packageFaults(
  root: string,
  directory: string,
  engines: readonly string[],
  known: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];
  const name = directory.slice(`packages/provider-`.length);
  if (!engines.includes(name)) {
    problems.push(
      `${directory} is named for ${name}, but ${directory}/${MANIFEST} declares no engine ${name}: a provider package's directory names one of the type-ids its manifest declares.`,
    );
  }
  for (const type of integrationTestIds(root, directory, known).filter((id) => !engines.includes(id))) {
    problems.push(undeclaredTest(directory, type, true));
  }
  return problems;
}

interface Resolution {
  readonly triad: ProviderTriad | null;
  readonly problems: string[];
}

function resolve(root: string, type: string): Resolution {
  const problems: string[] = [];
  const manifests = declaredEngines(root);
  const servers = (providerPackageDirectories(root) as string[]).filter(
    (directory) => manifests.get(directory)?.includes(type) || directory === `packages/provider-${type}`,
  );
  if (servers.length > 1) {
    return {
      triad: null,
      problems: [
        `${type} is declared by more than one provider package: ${servers.join(", ")}. Each type-id is declared by exactly one package.`,
      ],
    };
  }

  for (const directory of workspacePackageDirectories(root).filter((candidate) => !servers.includes(candidate))) {
    if (isFile(root, [...directory.split("/"), "tests", "integration", `${type}-provider.test.ts`])) {
      problems.push(undeclaredTest(directory, type, manifests.has(directory)));
    }
  }

  const [server] = servers;
  if (server === undefined) {
    problems.push(
      `${type} is declared by no provider package: no packages/provider-<name>/${MANIFEST} declares an engine ${type}.`,
    );
    return { triad: null, problems };
  }

  const own = server.split("/");
  const engines = manifests.get(server);
  if (engines !== undefined) {
    problems.push(...packageFaults(root, server, engines, new Set([...manifests.values()].flat())));
  }
  const packageCode = [...own, "src"];
  const test = [...own, "tests", "integration", `${type}-provider.test.ts`];
  const manifest = [...own, MANIFEST];
  if (!isDirectory(root, packageCode)) problems.push(`${type}: ${relative(packageCode)} is missing.`);
  for (const leg of [test, manifest]) {
    if (!existsSync(path.join(root, ...leg))) problems.push(`${type}: ${relative(leg)} is missing.`);
  }
  const declared = isFile(root, manifest) ? manifestLanguageData(root, manifest, type, problems) : undefined;
  if (declared) {
    const leg = ["src", "lib", "agent", "languages", declared, "engines", `${type}.ts`];
    if (existsSync(path.join(root, ...leg))) {
      problems.push(
        `${type} declares ${declared} as data in ${relative(manifest)}, so ${relative(leg)} has no place: the change that writes a language as data deletes its agent leg.`,
      );
    }
  }
  const triad: ProviderTriad = {
    type,
    code: path.join(root, ...packageCode),
    integrationTest: path.join(root, ...test),
    agent: null,
  };
  return { triad: problems.length === 0 ? triad : null, problems };
}

/**
 * The statement language name the manifest file `manifest` under `root` states as data for its engine `type`, or null
 * when it states none; undefined, with the problem pushed onto `problems`, when the manifest declares no engine `type`
 * or that engine states no `statementLanguageData`, not even null (the manifest schema requires the member).
 */
function manifestLanguageData(
  root: string,
  manifest: Segments,
  type: string,
  problems: string[],
): string | null | undefined {
  const parsed = JSON.parse(readFileSync(path.join(root, ...manifest), "utf8")) as {
    readonly engines?: readonly {
      readonly id?: unknown;
      readonly statementLanguageData?: { readonly name: string } | null;
    }[];
  };
  const engine = (parsed.engines ?? []).find((candidate) => candidate.id === type);
  if (engine === undefined) {
    problems.push(`${type}: ${relative(manifest)} declares no engine ${type}.`);
    return undefined;
  }
  if (!Object.hasOwn(engine, "statementLanguageData")) {
    problems.push(`${type}: ${relative(manifest)} states no statementLanguageData for ${type}, not even null.`);
    return undefined;
  }
  const data = engine.statementLanguageData as { readonly name: string } | null;
  return data === null ? null : data.name;
}

/** `type`'s triad, or an Error whose message lists every problem found for it, one per line. */
export function providerTriad(root: string, type: string): ProviderTriad {
  const { triad, problems } = resolve(root, type);
  if (triad === null) throw new Error(problems.join("\n"));
  return triad;
}

/**
 * Every problem of every listed type-id, in order, each distinct line once (a package-level refusal reads the same for
 * every type-id the package serves); empty when each one resolves.
 */
export function providerTriadViolations(root: string, types: readonly string[]): string[] {
  return [...new Set(types.flatMap((type) => resolve(root, type).problems))];
}
