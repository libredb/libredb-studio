// Provider packages planted on disk for the backend's admission, as a channel's bundled providers directory holds them
// (docs/DISTRIBUTION.md, "Bundled providers directory"): each artifact written as `<name>/<version>/` with its
// package.json, its manifest and an entry that imports nothing, beside the lock Studio's own serializer writes, its
// digest computed by Studio's own walk. The manifest is the SDK's minimal manifest, read by path and never copied, with
// its engine id, display name, commit keyword and object model changed, offering the object tree and nothing else beyond
// the execute call. The entry answers by itself, with no hook a test sets, so a forked child admits it as the unit
// leg's process does: every open answers a handle, every statement `PLANTED_ROWS` under `PLANTED_COLUMNS`, and every
// tree request one container and one object of the one kind its model states.
// The repository's own helpers (tests/helpers/provider-artifacts.ts, package-session-fixture.ts) read import.meta.dir
// or the lock command's Bun-run scanner, so the unit and integration legs, which run under Node, have this one. The
// import record of an entry that imports nothing is empty, which is what the lock command's scanner answers for it.
// Names and ids are fixture names, never an engine the bundled catalog serves; each admission in one process needs its
// own, since the loader's registry keeps every package a process admitted.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { artifactDigest, MANIFEST_FILE_NAME, walkArtifact } from "@/lib/provider-host/provider-artifact";
import { LOCK_FILE_NAME, type LockEntry, serializeProvidersLock } from "@/lib/provider-host/providers-lock-format";

const REPOSITORY_ROOT = join(__dirname, "..", "..", "..");
const MINIMAL_MANIFEST_FILE = join(REPOSITORY_ROOT, "packages/provider-sdk/tests/fixtures/minimal-manifest.json");

/** The entry every planted package declares. */
const ENTRY = "dist/index.mjs";

/** A package a test plants. */
export interface PlantedPackage {
  /** The package's name, unique in the process. */
  readonly name: string;
  /** Its one engine's id, unique in the process. */
  readonly engine: string;
  /** The engine's declared display name. */
  readonly displayName: string;
  /** The keyword the engine's manifest declares for its commit, `editor.commitKeyword`. */
  readonly commitKeyword: string;
}

/** The planted package's version. */
const PLANTED_VERSION = "1.0.0";

/** The columns every planted statement answers. */
const PLANTED_COLUMNS = Object.freeze([{ name: "key" }, { name: "value", type: "text" }]);

/** The rows every planted statement answers. */
export const PLANTED_ROWS = Object.freeze([Object.freeze(["alpha", "1"]), Object.freeze(["beta", "two"])]);

/** The one container level and the one kind with columns a planted engine's tree states. */
const OBJECT_MODEL = {
  containerLevels: [{ id: "schema", label: "Folder", labelPlural: "Folders" }],
  containerPathShapes: "exact",
  containerNameSpelling: null,
  objectKinds: [
    {
      id: "item",
      role: "relation",
      label: "Item",
      labelPlural: "Items",
      hasSource: false,
      sourceLanguage: null,
      hasColumns: true,
      acceptsSourceEdits: false,
      childKinds: [],
      attachedTo: null,
      acceptsRowWrites: false,
      enumeratedBy: null,
      countIsListing: false,
      machineNames: null,
      group: null,
    },
  ],
  rowActions: [],
  containersNameKinds: false,
  tablesNeedContainer: false,
  tablesAreDerivedGroupings: false,
  agentWalkScope: null,
  schemaDiffScope: null,
  maskedNameKinds: [],
};

/** The container every planted tree answers. */
export const PLANTED_CONTAINER = "s1";

/** The manifest of `pkg` as JSON. */
function manifestOf(pkg: PlantedPackage): Record<string, unknown> {
  const manifest = JSON.parse(readFileSync(MINIMAL_MANIFEST_FILE, "utf8")) as Record<string, unknown> & {
    calls: Record<string, Record<string, unknown>>;
    engines: Record<string, Record<string, unknown>>[];
    compatibility: Record<string, unknown>[];
  };
  const engine = manifest.engines[0] as Record<string, Record<string, unknown>>;
  (engine as Record<string, unknown>).id = pkg.engine;
  (engine as Record<string, unknown>).displayName = pkg.displayName;
  (manifest.compatibility[0] as Record<string, unknown>).engine = pkg.engine;
  (manifest.calls.objects as Record<string, unknown>).tree = "offered";
  // An engine declares a monitoring panel only where the package offers `monitoring.panel`, which a planted one does not.
  (manifest.calls.monitoring as Record<string, unknown>).panel = "not-offered";
  const panels = (engine.facets as Record<string, Record<string, unknown>>).monitoring as Record<string, unknown>;
  for (const panel of Object.keys(panels)) panels[panel] = "not-offered";
  (engine as Record<string, unknown>).objects = OBJECT_MODEL;
  (engine.editor as Record<string, unknown>).commitKeyword = pkg.commitKeyword;
  return manifest;
}

/** The entry of a package of `manifest`: the record whose calls answer by themselves, as the file's comment says. */
function entryOf(manifest: Record<string, unknown>): string {
  return [
    `const manifest = ${JSON.stringify(manifest)};`,
    `const columns = ${JSON.stringify(PLANTED_COLUMNS)};`,
    `const rows = ${JSON.stringify(PLANTED_ROWS)};`,
    "function source() {",
    "  let at = 0;",
    "  return {",
    "    columns,",
    "    next: (limit) => {",
    "      const batch = rows.slice(at, at + limit.maxRows);",
    "      at += batch.length;",
    "      return Promise.resolve({ rows: batch, done: at >= rows.length });",
    "    },",
    "    close: () => Promise.resolve(),",
    "  };",
    "}",
    "function answerOf(request) {",
    "  switch (request.action) {",
    "    case 'containers':",
    `      return { containers: [{ path: [${JSON.stringify(PLANTED_CONTAINER)}], name: ${JSON.stringify(PLANTED_CONTAINER)}, level: 0, isSessionDefault: true }] };`,
    "    case 'count':",
    "      return { counts: { item: { count: 1 } } };",
    "    case 'list':",
    "      return { objects: [{ path: [...request.container, 'thing'], name: 'thing', kind: 'item' }] };",
    "    case 'describe':",
    "      return { detail: { path: request.path, columns: [], indexes: [], foreignKeys: [] } };",
    "    default:",
    "      return { details: [] };",
    "  }",
    "}",
    "const impl = {",
    "  open: () => Promise.resolve({ handle: { session: 'planted' } }),",
    "  close: () => Promise.resolve(),",
    "  health: () => Promise.resolve({}),",
    "  console: {",
    "    execute: () => Promise.resolve({ results: [source()], warnings: [], executionTimeMs: 1, pageApplied: false }),",
    "  },",
    "  objects: { tree: (_handle, request) => Promise.resolve(answerOf(request)) },",
    "  maintenance: {},",
    "  monitoring: {},",
    "};",
    'export default { contract: "0.1", manifest, impl };',
    "",
  ].join("\n");
}

/**
 * Writes each package of `packages` into the providers directory `providers`, which must exist, and the lock pinning
 * every one.
 *
 * @throws {Error} Naming the package, when its artifact does not walk.
 */
export function writePlantedPackages(providers: string, packages: readonly PlantedPackage[]): void {
  const entries: LockEntry[] = packages.map((pkg) => {
    const directory = join(providers, ...pkg.name.split("/"), PLANTED_VERSION);
    const manifest = manifestOf(pkg);
    const files: Record<string, string> = {
      "package.json": `${JSON.stringify({ name: pkg.name, version: PLANTED_VERSION, type: "module" }, null, 2)}\n`,
      [MANIFEST_FILE_NAME]: `${JSON.stringify(manifest, null, 2)}\n`,
      [ENTRY]: entryOf(manifest),
    };
    for (const [relative, text] of Object.entries(files)) {
      const file = join(directory, ...relative.split("/"));
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, text);
    }
    const walked = walkArtifact(directory);
    if (!walked.ok) throw new Error(`the planted package ${pkg.name} does not walk: ${walked.fault.rule}`);
    return {
      name: pkg.name,
      version: PLANTED_VERSION,
      engines: [pkg.engine],
      entry: ENTRY,
      digest: artifactDigest(walked.files, []),
      source: "local",
      imports: [],
    };
  });
  writeFileSync(join(providers, LOCK_FILE_NAME), serializeProvidersLock(entries));
}
