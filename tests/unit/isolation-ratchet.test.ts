/**
 * The isolation ratchet: counters of provider knowledge in core that may only fall, held to the committed baseline
 * `tests/unit/isolation-ratchet.baseline.json`.
 *
 * `scripts/isolation-ratchet.ts` defines every counter and is a pure function over a file list, a reader and the
 * bundled manifests, so most cases here plant a small tree in memory with its bundled manifests listed beside it; the
 * cases of the bundled set plant a repository on disk with a bundled list (tests/helpers/planted-bundled-list.ts) and
 * drive the real io; the last describe block measures the working tree and prints every counter, report-only ones
 * included.
 * The parity ledger `tests/unit/isolation-parity-ledger.json` (#2777) is read through the same tree: the planted cases
 * plant a ledger beside a planted bundled manifest, and the working tree's ledger is validated and counted by
 * `parity.openGaps`.
 * The legacy-or-package forks (#2671) are four gate counters under `legacyForks.*` that only fall, held to the baseline
 * like every other gate counter.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  BASELINE_FILE,
  type Baseline,
  type BundledManifest,
  compareWithBaseline,
  EXCEPTIONS,
  type Exception,
  FROZEN_COPIES,
  GATE_COUNTERS,
  GRANT_REGISTER_DIRECTORY,
  GRANT_REGISTER_FILE,
  type Io,
  LANGUAGE_MACHINERY_MODULES,
  LINE_GATES,
  main,
  type Measurement,
  measure,
  NON_ENGINE_GENERATED,
  PARITY_LEDGER_FILE,
  PATH_EXCEPTIONS,
  type PathException,
  parseBaseline,
  REGENERATE_SENTENCE,
  REPORT_COUNTERS,
  realIo,
  renderBaseline,
} from "../../scripts/isolation-ratchet";
import { plantedBundledList } from "../helpers/planted-bundled-list";
import { shippedEngineIds } from "../helpers/shipped-engines";
import { INWARD_IMPORTS } from "./lib/db/provider-imports/inward-allowlist";

const ROOT = path.resolve(import.meta.dir, "../..");
const REGENERATE = "run bun run isolation:baseline and commit the result";

type Files = Record<string, string>;

/** Two declared engines, one hand-written core file naming one of them, and a frozen copy of the SDK. */
const BASE: Files = {
  "src/lib/db/engine-declarations/alpha.json": "{}\n",
  "src/lib/db/engine-declarations/postgres.json": "{}\n",
  "src/lib/core.ts": 'export const DEFAULT = "postgres";\n',
  "packages/provider-sdk/src/index.ts": "export {};\n",
};

interface Lists {
  readonly inward?: readonly { readonly modules: readonly string[] }[];
  readonly exceptions?: readonly Exception[];
  readonly pathExceptions?: readonly PathException[];
}

/** The planted tree of `files`, with `bundled` as the bundled set's manifests. */
function tree(files: Files, bundled: readonly BundledManifest[] = []) {
  return {
    bundled,
    files: Object.keys(files),
    read: (file: string) => {
      const text = files[file];
      if (text === undefined) throw new Error(`fixture has no file ${file}`);
      return text;
    },
  };
}

/** The tree of `base` and `extra` with the bundled manifests `bundled`, measured under `lists`, empty by default. */
function measureFiles(
  extra: Files,
  lists: Lists = {},
  base: Files = BASE,
  bundled: readonly BundledManifest[] = [],
): Measurement {
  return measure(tree({ ...base, ...extra }, bundled), {
    inward: lists.inward ?? [],
    exceptions: lists.exceptions ?? [],
    pathExceptions: lists.pathExceptions ?? [],
  });
}

function gate(
  extra: Files,
  lists: Lists = {},
  base: Files = BASE,
  bundled: readonly BundledManifest[] = [],
): Baseline["counters"] {
  return measureFiles(extra, lists, base, bundled).baseline.counters;
}

/** A legacy row of the grant register, keyed as the register keys it, granting no statement language. */
function legacyRow(engine: string): Record<string, unknown> {
  return { legacy: "@libredb/studio", engine, grants: { statementLanguage: null } };
}

/** A package row of the grant register, granting no statement language. */
function packageRow(engine: string): Record<string, unknown> {
  return {
    package: { name: `@libredb/provider-${engine}`, version: "1.0.0", digest: "sha256-x" },
    engine,
    grants: { statementLanguage: null },
  };
}

/** The grant register file holding `rows`. */
function register(rows: readonly unknown[]): Files {
  return { [GRANT_REGISTER_FILE]: `${JSON.stringify(rows, null, 2)}\n` };
}

/** The comparison's messages for a tree measured against the base tree's baseline. */
function messagesAgainstBase(extra: Files, lists: Lists = {}): string[] {
  return compareWithBaseline(measureFiles({}, lists).baseline, measureFiles(extra, lists).baseline).map(
    (finding) => finding.message,
  );
}

/** The parity ledger's path, relative to the repository root. */
const LEDGER = PARITY_LEDGER_FILE;
/** The test file a closed planted row is held by, and the title it holds. */
const HELD_FILE = "tests/unit/alpha-labels.test.ts";
const HELD_TITLE = "alpha draws its labels";
/** A test file under a provider package's own tests, which may hold a closed row too. */
const PACKAGE_HELD_FILE = "packages/provider-alpha/tests/labels.test.ts";
const PARITY_SURFACES = {
  labels: "The words drawn for the engine's objects and actions.",
  icon: "The icon drawn beside the engine's name.",
  colour: "The colour of that icon.",
};

/** An open gap of the packaged engine alpha on `surface`, with `members` replacing the defaults. */
function gapRow(surface: string, members: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `alpha/${surface}`,
    engine: "alpha",
    surface,
    kind: "switch",
    openedBy: "#10",
    foundIn: null,
    legacy: "the alpha row of src/lib/alpha-ui.ts@0123456789",
    now: "Studio's default",
    closingItem: "m1-01 (#11)",
    state: "open",
    closedBy: null,
    heldBy: null,
    ...members,
  };
}

/** A gap of alpha on `surface` closed by #12 and held by the planted test. */
function closedRow(surface: string, members: Record<string, unknown> = {}): Record<string, unknown> {
  return gapRow(surface, {
    state: "closed",
    closedBy: "#12",
    heldBy: { file: HELD_FILE, test: HELD_TITLE },
    ...members,
  });
}

/** An answer change of alpha on `surface`. */
function answerRow(surface: string, members: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `alpha/${surface}`,
    engine: "alpha",
    surface,
    openedBy: "#10",
    legacy: "the alpha row of src/lib/alpha-ui.ts@0123456789",
    now: "the standard refusal",
    why: "neither writes a request",
    ...members,
  };
}

/** The ledger file holding `gaps` and `answerChanges`. */
function ledger(gaps: readonly unknown[], answerChanges: readonly unknown[] = []): Files {
  const value = { "//": ["The rule."], surfaces: PARITY_SURFACES, gaps, answerChanges };
  return { [LEDGER]: `${JSON.stringify(value, null, 2)}\n` };
}

/** A bundled package `id`'s manifest, serving `engines`, at the path a workspace package's manifest has. */
function manifest(id: string, engines: readonly unknown[]): BundledManifest {
  return { file: `packages/provider-${id}/libredb-provider.json`, text: `${JSON.stringify({ engines })}\n` };
}

/** The bundled set of one package serving alpha. */
const ALPHA: readonly BundledManifest[] = [manifest("alpha", [{ id: "alpha" }])];

/** The base tree with the test file a closed row is held by, measured with alpha bundled. */
const PACKAGED: Files = {
  ...BASE,
  [HELD_FILE]: `test("${HELD_TITLE}", () => {});\n`,
};

/** The packaged tree holding a ledger of `gaps` and `answerChanges`, measured. */
function measureLedger(gaps: readonly unknown[], answerChanges: readonly unknown[] = [], extra: Files = {}) {
  return measureFiles({ ...ledger(gaps, answerChanges), ...extra }, {}, PACKAGED, ALPHA);
}

/** The message measure refuses a ledger file holding `text` with. */
function ledgerRefusal(text: string): string {
  try {
    measureFiles({ [LEDGER]: text }, {}, PACKAGED, ALPHA);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("measure accepted the ledger");
}

/** The committed lists, as the command line and the working tree tests measure with them. */
const REAL_LISTS = { inward: INWARD_IMPORTS, exceptions: EXCEPTIONS, pathExceptions: PATH_EXCEPTIONS };

describe("naming an engine in hand-written core", () => {
  test("a new hand-written file naming an engine id raises the files counter and is refused", () => {
    const before = gate({});
    const after = gate({ "src/lib/other.ts": 'const a = "postgres";\nconst b = "postgres";\n' });

    expect(before["coreHandwritten.filesNamingAnEngine"]).toBe(1);
    expect(after["coreHandwritten.filesNamingAnEngine"]).toBe(2);
    expect(after["coreHandwritten.linesNamingAnEngine"]).toBe(3);
    expect(after["coreHandwritten.distinctEngineIds"]).toBe(1);
    expect(messagesAgainstBase({ "src/lib/other.ts": 'const a = "postgres";\n' })).toEqual([
      "coreHandwritten.filesNamingAnEngine: baseline 1, now 2; it may only fall",
      "coreHandwritten.linesNamingAnEngine: baseline 1, now 2; it may only fall",
    ]);
  });

  test("an object key naming an engine counts as naming it", () => {
    for (const line of ["alpha: 1,", "  alpha?: 1,", "const x = {alpha:1};", "type T = { a: 1; alpha : 2 };"]) {
      const measured = measureFiles({ "src/lib/keys.ts": `${line}\n` }).baseline;

      expect({ line, lines: measured.counters["coreHandwritten.linesNamingAnEngine"] }).toEqual({ line, lines: 2 });
      expect(measured.ids["coreHandwritten.engineIdsNamed"]).toEqual(["alpha", "postgres"]);
    }
  });

  test("each quoted literal form names an engine, and a literal holding more than the id does not", () => {
    for (const line of ['a = "alpha";', "a = 'alpha';", "a = `alpha`;"]) {
      expect({ line, lines: gate({ "src/lib/q.ts": `${line}\n` })["coreHandwritten.linesNamingAnEngine"] }).toEqual({
        line,
        lines: 2,
      });
    }
    for (const line of [
      'a = "alpha-x";',
      "alphaish: 1,",
      'a = "Alpha";',
      'import x from "./alpha/index";',
      "a = \"alpha';",
      "// the alpha engine",
    ]) {
      expect({ line, lines: gate({ "src/lib/q.ts": `${line}\n` })["coreHandwritten.linesNamingAnEngine"] }).toEqual({
        line,
        lines: 1,
      });
    }
  });

  test("two engines on one line count one line and both engines", () => {
    const measured = measureFiles({ "src/lib/two.ts": 'const both = ["alpha", "postgres"];\n' }).baseline;

    expect(measured.counters["coreHandwritten.linesNamingAnEngine"]).toBe(2);
    expect(measured.counters["coreHandwritten.distinctEngineIds"]).toBe(2);
  });

  test("only core source roots and code extensions count, and the ratchet script itself does not", () => {
    const line = 'x = "alpha";\n';
    const counted = [
      "src/a.ts",
      "src/a.tsx",
      "src/a.js",
      "src/a.mjs",
      "src/a.cjs",
      "src/a.mts",
      "src/a.cts",
      "src/a.jsx",
      "bin/a.js",
      "scripts/a.ts",
      "vscode-extension/src/a.ts",
    ];
    const ignored = [
      "tests/a.ts",
      "e2e/a.ts",
      "packages/provider-alpha/src/a.ts",
      "docs/a.ts",
      "src/a.md",
      "src/a.json",
      "vscode-extension/test/a.ts",
      "lib/a.ts",
      "scripts/isolation-ratchet.ts",
    ];
    for (const file of counted) {
      expect({ file, files: gate({ [file]: line })["coreHandwritten.filesNamingAnEngine"] }).toEqual({
        file,
        files: 2,
      });
    }
    // The planted package file is measured with alpha bundled, so the id it names is an engine id.
    for (const file of ignored) {
      expect({ file, files: gate({ [file]: line }, {}, BASE, ALPHA)["coreHandwritten.filesNamingAnEngine"] }).toEqual({
        file,
        files: 1,
      });
    }
  });

  test("a file under src/lib/provider-host/legacy-adapter/ counts as hand-written core, so moving engine code into the adapter is no fall", () => {
    const before = gate({ "src/lib/old.ts": 'x = "alpha";\n' });
    // A file named after no engine, so the path gate does not move either.
    const after = gate({ "src/lib/provider-host/legacy-adapter/moved.ts": 'x = "alpha";\n' });

    expect(after).toEqual(before);
    expect(after["coreHandwritten.filesNamingAnEngine"]).toBe(2);
  });
});

describe("generated and legacy provider files", () => {
  test("a generated module counts only toward generated lines", () => {
    const after = gate({
      "src/lib/db/engine-catalog/rows.generated.ts":
        "export const R = { alpha: 1 };\nconst T: Record<DatabaseType, 1> = {};\n",
    });

    expect(after["coreGenerated.lines"]).toBe(2);
    expect(after["coreHandwritten.filesNamingAnEngine"]).toBe(1);
    expect(after["coreHandwritten.linesNamingAnEngine"]).toBe(1);
    expect(after["coreHandwritten.distinctEngineIds"]).toBe(1);
    expect(after.engineKeyedTypePositions).toBe(0);
    expect(gate({})["coreGenerated.lines"]).toBe(0);
  });

  test("a file under src/lib/db/providers counts only toward legacy provider files", () => {
    const before = gate({});
    const after = gate({ "src/lib/db/providers/stream/alpha.ts": 'export const ID = "alpha";\n' });

    expect(after["legacyProviders.files"]).toBe(before["legacyProviders.files"] + 1);
    const expected: Record<string, number> = { ...after, "legacyProviders.files": before["legacyProviders.files"] };
    expect(expected).toEqual(before);
  });

  test("a file without a final newline counts its last line, and an empty file counts none", () => {
    expect(gate({ "src/lib/x.generated.ts": "a\nb" })["coreGenerated.lines"]).toBe(2);
    expect(gate({ "src/lib/x.generated.ts": "a\nb\n" })["coreGenerated.lines"]).toBe(2);
    expect(gate({ "src/lib/x.generated.ts": "" })["coreGenerated.lines"]).toBe(0);
  });
});

describe("directory and list counters", () => {
  test("agent language files count in a language directory, not directly in src/lib/agent/languages", () => {
    const after = gate({
      "src/lib/agent/languages/sql/pack.ts": "",
      "src/lib/agent/languages/sql/engines/x.ts": "",
      "src/lib/agent/languages/pack.ts": "",
    });

    expect(after["agentLanguages.filesInLanguageDirs"]).toBe(2);
  });

  test("every file under src/lib/languages counts", () => {
    expect(gate({ "src/lib/languages/kubectl/a.ts": "", "src/lib/languages/b.md": "" })["languages.files"]).toBe(2);
  });

  test("engine declarations count every json under src/lib/db/engine-declarations", () => {
    expect(gate({})["engineDeclarations.files"]).toBe(2);
    expect(gate({ "src/lib/db/engine-declarations/README.md": "" })["engineDeclarations.files"]).toBe(2);
  });

  test("provider docs in core count docs/providers/<id>.md only for an engine id", () => {
    const after = gate({
      "docs/providers/alpha.md": "",
      "docs/providers/CONTRACT.md": "",
      "docs/providers/README.md": "",
      "docs/providers/sub/postgres.md": "",
    });

    expect(after.providerDocsInCore).toBe(1);
  });

  test("provider integration tests in core count tests/integration/db/*-provider.test.ts", () => {
    const after = gate({
      "tests/integration/db/alpha-provider.test.ts": "",
      "tests/integration/db/alpha-helpers.test.ts": "",
      "tests/unit/db/alpha-provider.test.ts": "",
    });

    expect(after.providerIntegrationTestsInCore).toBe(1);
  });

  test("inward import pairs are the sum of every allowlisted core file's modules", () => {
    const inward = [{ modules: ["a.ts"] }, { modules: ["b.ts", "c.ts"] }];

    expect(gate({}, { inward }).inwardImportPairs).toBe(3);
  });

  test("engine-keyed type positions count each keyed form once in hand-written core", () => {
    const text = [
      "type A = Record<DatabaseType, string>;",
      "type B = Readonly<Record<\n  DatabaseType,\n  string\n>>;",
      "type C = { [K in DatabaseType]: number };",
      "type D = { readonly [k in Exclude<DatabaseType, 'x'>]?: number };",
      "const e = new Map<DatabaseType, number>();",
      "const f: ReadonlyMap<DatabaseType, number> = e;",
      "const g = new WeakMap<DatabaseType, object>();",
      "type H = Record<Extract<DatabaseType, 'y'>, 1>;",
      "const notKeyed: readonly DatabaseType[] = [];",
      "type NotKeyed = Record<string, DatabaseType>;",
      "type Other = Record<ExternalDatabaseType, 1>;",
    ].join("\n");

    expect(gate({ "src/lib/keyed.ts": `${text}\n` }).engineKeyedTypePositions).toBe(8);
  });
});

describe("the bundled set and the frozen copies", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** Writes `files` under a new git repository, so the real io lists them as the working tree's files. */
  function plantedRepository(files: Files): string {
    const root = mkdtempSync(path.join(tmpdir(), "isolation-ratchet-bundled-"));
    roots.push(root);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    return root;
  }

  /** A workspace provider package `packages/provider-<id>/`, named `@libredb/provider-<id>`, serving the engine `id`. */
  function plantedPackage(id: string): Files {
    return {
      [`packages/provider-${id}/package.json`]: `${JSON.stringify({ name: `@libredb/provider-${id}`, version: "1.0.0" })}\n`,
      [`packages/provider-${id}/libredb-provider.json`]: `${JSON.stringify({ engines: [{ id }] })}\n`,
      [`packages/provider-${id}/src/index.ts`]: "export {};\n",
    };
  }

  test("a planted provider directory the bundled list does not name adds no engine id, and an engine the list names counts in core", () => {
    const root = plantedRepository({
      ...plantedBundledList(["@libredb/provider-listed"]),
      ...plantedPackage("listed"),
      ...plantedPackage("unlisted"),
      "src/lib/core.ts": 'export const A = "listed";\nexport const B = "unlisted";\n',
    });
    const log: string[] = [];
    const io = { ...realIo(root, path.join(root, BASELINE_FILE)), log: (line: string) => log.push(line) };

    expect(main([], io)).toBe(0);
    expect(log).toContain("report engineIds 1");
    expect(log).toContain("gate coreHandwritten.distinctEngineIds 1");
    expect(log).toContain("gate coreHandwritten.linesNamingAnEngine 1");
    expect(log).toContain("gate coreHandwritten.filesNamingAnEngine 1");
  });

  test("a tree whose packages/ holds the grant register and the frozen copies measures every Studio counter, and an SDK file naming an engine moves none", () => {
    const studio: Files = {
      "src/lib/core.ts": 'export const DEFAULT = "alpha";\n',
      [GRANT_REGISTER_FILE]: `${JSON.stringify([packageRow("alpha")])}\n`,
      "packages/grant-register/package.json": "{}\n",
      "packages/provider-alpha/libredb-provider.json": `${JSON.stringify({ engines: [{ id: "alpha" }] })}\n`,
      "packages/provider-alpha/src/index.ts": 'export const ID = "alpha";\n',
    };
    const bundled = [{ file: "packages/provider-alpha/libredb-provider.json", text: '{"engines":[{"id":"alpha"}]}\n' }];
    const lists = { inward: [], exceptions: [], pathExceptions: [] };
    const without = measure({ ...tree(studio), bundled }, lists);
    const withSdk = measure(
      {
        ...tree({ ...studio, "packages/provider-sdk/src/engines.ts": 'export const E = { alpha: "alpha" };\n' }),
        bundled,
      },
      lists,
    );

    expect(Object.keys(withSdk.baseline.counters)).toEqual([
      "coreHandwritten.distinctEngineIds",
      "coreHandwritten.filesNamingAnEngine",
      "coreHandwritten.linesNamingAnEngine",
      "coreHandwritten.linesNamingASingleEngineLanguage",
      "coreGenerated.lines",
      "statementLanguages.lines",
      "legacyProviders.files",
      "agentLanguages.filesInLanguageDirs",
      "languages.files",
      "engineDeclarations.files",
      "providerDocsInCore",
      "providerIntegrationTestsInCore",
      "inwardImportPairs",
      "engineKeyedTypePositions",
      "grantRegister.legacyRows",
      "parity.openGaps",
      "coreSource.filesWithEngineInPath",
      "legacyForks.offersLegacyProvider",
      "legacyForks.legacyProviderType",
      "legacyForks.legacyConnection",
      "legacyForks.providerForm",
    ]);
    expect(withSdk.baseline.counters["coreHandwritten.linesNamingAnEngine"]).toBe(1);
    expect(withSdk.unclassified).toEqual([]);
    expect(withSdk.stale).toEqual([]);
    expect(withSdk).toEqual(without);
  });
});

describe("engine ids and packages", () => {
  test("an engine id survives its move into packages", () => {
    const moved: Files = { ...BASE };
    delete moved["src/lib/db/engine-declarations/alpha.json"];
    const measured = measureFiles({ "src/lib/k.ts": 'x = "alpha";\n' }, {}, moved, ALPHA);

    expect(measured.baseline.ids["coreHandwritten.engineIdsNamed"]).toEqual(["alpha", "postgres"]);
    expect(measured.report.engineIds).toBe(2);
  });

  /** The bundled set of one package serving alpha and beta, beta with no declaration. */
  const PAIR: readonly BundledManifest[] = [manifest("alpha", [{ id: "alpha" }, { id: "beta" }])];

  test("a bundled package serving two engines names both", () => {
    const measured = measureFiles({ "src/lib/k.ts": 'x = "beta";\n' }, {}, BASE, PAIR);

    expect(measured.baseline.counters["coreHandwritten.linesNamingAnEngine"]).toBe(2);
    expect(measured.baseline.ids["coreHandwritten.engineIdsNamed"]).toEqual(["beta", "postgres"]);
    expect(measured.report.engineIds).toBe(3);
  });

  test("a ledger row may name the second engine of a bundled package", () => {
    const row = gapRow("labels", { id: "beta/labels", engine: "beta" });
    const measured = measureFiles(ledger([row]), {}, BASE, PAIR);

    expect(measured.parity.refusals).toEqual([]);
    expect(measured.baseline.ids["parity.openGapIds"]).toEqual(["beta/labels"]);
  });

  test("a bundled manifest the ratchet cannot read, and an engine id two manifests state, are refused by name", () => {
    const file = "packages/provider-gamma/libredb-provider.json";
    const refusal = (bundled: readonly BundledManifest[]) => () => measureFiles({}, {}, BASE, bundled);

    expect(refusal([{ file, text: "{ not json\n" }])).toThrow(`${file} is not JSON: `);
    expect(refusal([{ file, text: "[]\n" }])).toThrow(`${file} is not a JSON object`);
    expect(refusal([{ file, text: "{}\n" }])).toThrow(`${file}: engines is not an array`);
    expect(refusal([{ file, text: '{"engines":[{"id":1}]}\n' }])).toThrow(
      `${file}: engine 0 is not an object with a string id`,
    );
    expect(refusal([...ALPHA, manifest("gamma", [{ id: "alpha" }])])).toThrow(
      `the engine alpha is stated twice, by packages/provider-alpha/libredb-provider.json and by ${file}`,
    );
  });

  test("a frozen copy is no engine: an id a frozen copy's manifest states, unbundled, is no engine id", () => {
    const frozen: Files = {
      "packages/provider-gamma/libredb-provider.json": '{"engines":[{"id":"gamma"}]}\n',
      "packages/provider-gamma/src/index.ts": 'export const ID = "gamma";\n',
      "src/lib/s.ts": 'x = "gamma";\n',
    };
    const measured = measureFiles(frozen);

    expect(FROZEN_COPIES).toBe("packages/provider-");
    expect(measured.baseline.counters["coreHandwritten.filesNamingAnEngine"]).toBe(1);
    expect(measured.report.engineIds).toBe(2);
    expect(measured.unclassified).toEqual([]);
  });

  test("a core source file with an engine id as a path segment counts toward coreSource.filesWithEngineInPath, and a file whose name only contains the id inside a word does not", () => {
    const counted = [
      "src/lib/explain/postgres-json.ts",
      "src/lib/alpha/x.ts",
      "scripts/generate-alpha-descriptor.mjs",
      "src/lib/x.postgres.ts",
      "src/lib/a_alpha.ts",
      "vscode-extension/src/types/alpha.d.ts",
      "src/lib/alpha.generated.ts",
    ];
    const ignored = [
      "src/lib/postgresql.ts",
      "src/lib/alphaish/x.ts",
      "src/lib/Alpha.ts",
      "src/lib/db/providers/stream/alpha.ts",
      "tests/unit/alpha.test.ts",
      "packages/provider-alpha/src/x.ts",
      "src/lib/alpha.md",
    ];
    // The planted package file is measured with alpha bundled, so its path names an engine id.
    const files = Object.fromEntries([...counted, ...ignored].map((file) => [file, ""]));

    expect(measureFiles({}).baseline.counters["coreSource.filesWithEngineInPath"]).toBe(0);
    expect(measureFiles(files, {}, BASE, ALPHA).baseline.counters["coreSource.filesWithEngineInPath"]).toBe(
      counted.length,
    );
    expect(measureFiles(files, {}, BASE, ALPHA).baseline.ids["coreSource.filesWithEngineInPathList"]).toEqual(
      [...counted].sort(),
    );
    for (const file of ignored) {
      expect({
        file,
        files: measureFiles({ [file]: "" }, {}, BASE, ALPHA).baseline.counters["coreSource.filesWithEngineInPath"],
      }).toEqual({
        file,
        files: 0,
      });
    }
  });

  test("coreSource.filesWithEngineInPath is a gate that only falls, and a path exception whose file is gone is stale", () => {
    const GATE = "coreSource.filesWithEngineInPath";
    const LIST = "coreSource.filesWithEngineInPathList";
    const storage: PathException = { file: "src/lib/storage/providers/postgres.ts", reason: "a storage backend" };
    const kept: Files = { [storage.file]: "" };

    expect(GATE_COUNTERS).toContain(GATE);
    expect(REPORT_COUNTERS as readonly string[]).not.toContain(GATE);

    // The excepted file does not count; without its entry it does.
    const before = measureFiles(kept, { pathExceptions: [storage] });
    expect(before.stale).toEqual([]);
    expect(before.baseline.counters[GATE]).toBe(0);
    expect(before.baseline.ids[LIST]).toEqual([]);
    expect(measureFiles(kept).baseline.ids[LIST]).toEqual([storage.file]);

    // A planted core file named after an engine raises the gate and is named.
    const planted = measureFiles({ ...kept, "src/lib/explain/alpha-x.ts": "" }, { pathExceptions: [storage] });
    expect(planted.baseline.counters[GATE]).toBe(1);
    expect(compareWithBaseline(before.baseline, planted.baseline)).toEqual([
      { kind: "worse", message: `${GATE}: baseline 0, now 1; it may only fall` },
      {
        kind: "worse",
        message: `${LIST}: src/lib/explain/alpha-x.ts is a core source file with an engine id in its path, and the baseline does not list it`,
      },
    ]);
    // Deleting it is an improvement the baseline must take in.
    expect(compareWithBaseline(planted.baseline, before.baseline)).toEqual([
      { kind: "better", message: `${GATE}: baseline 1, now 0, an improvement; ${REGENERATE}` },
      { kind: "better", message: `${LIST}: src/lib/explain/alpha-x.ts no longer counts; ${REGENERATE}` },
    ]);

    // An entry whose file is gone, whose path names no engine, or that is listed twice is stale.
    expect(measureFiles({}, { pathExceptions: [storage] }).stale).toEqual([
      "PATH_EXCEPTIONS: src/lib/storage/providers/postgres.ts is not a core source file of the tree",
    ]);
    const local: PathException = { file: "src/lib/storage/providers/local.ts", reason: "a storage backend" };
    expect(measureFiles({ [local.file]: "" }, { pathExceptions: [local] }).stale).toEqual([
      "PATH_EXCEPTIONS: src/lib/storage/providers/local.ts has no engine id in its path",
    ]);
    expect(measureFiles(kept, { pathExceptions: [storage, storage] }).stale).toEqual([
      "PATH_EXCEPTIONS: src/lib/storage/providers/postgres.ts is listed twice",
    ]);
  });

  test("every path exception is of a reviewed kind: a storage backend, the governance store, the product's name or the deployment platform", () => {
    const storageValue = EXCEPTIONS.find((entry) => entry.file === "src/lib/storage/factory.ts")?.reason;
    for (const entry of PATH_EXCEPTIONS) {
      const storageBackend =
        entry.reason === storageValue && /^src\/lib\/storage\/providers\/(postgres|sqlite)\.ts$/.test(entry.file);
      const governanceStore =
        entry.reason.startsWith("the governance source's PostgreSQL store") &&
        entry.file.startsWith("src/lib/query-events/");
      const productName =
        entry.reason === "the product's name in a file path, not the engine" &&
        /(^|[/_.-])libredb([/_.-]|$)/.test(entry.file);
      const platform =
        entry.reason === "the deployment platform Kubernetes in a file path, not the engine" &&
        /^src\/lib\/(kubernetes-access\/|seed\/kubernetes-discovery-)/.test(entry.file);

      expect({ entry, allowed: storageBackend || governanceStore || productName || platform }).toEqual({
        entry,
        allowed: true,
      });
    }
    expect(PATH_EXCEPTIONS.map((entry) => entry.file)).toEqual([
      "src/lib/storage/providers/postgres.ts",
      "src/lib/storage/providers/sqlite.ts",
      "src/lib/query-events/postgres-sink.ts",
      "src/components/libredb-logo.tsx",
      "src/lib/kubernetes-access/config.ts",
      "src/lib/kubernetes-access/decisions.ts",
      "src/lib/kubernetes-access/gate.ts",
      "src/lib/kubernetes-access/groups.ts",
      "src/lib/kubernetes-access/platform-check.ts",
      "src/lib/kubernetes-access/preflight.ts",
      "src/lib/kubernetes-access/review.ts",
      "src/lib/kubernetes-access/session-guard.ts",
      "src/lib/seed/kubernetes-discovery-contract.ts",
      "src/lib/seed/kubernetes-discovery-export.ts",
      "src/lib/seed/kubernetes-discovery-loader.ts",
    ]);
  });

  test("a new file with an engine in its path is refused by name at an unchanged count", () => {
    const before = measureFiles({ "src/lib/explain/alpha-x.ts": "" });
    const after = measureFiles({ "src/lib/explain/alpha-y.ts": "" });

    expect(after.baseline.counters["coreSource.filesWithEngineInPath"]).toBe(1);
    expect(compareWithBaseline(before.baseline, after.baseline)).toEqual([
      {
        kind: "worse",
        message:
          "coreSource.filesWithEngineInPathList: src/lib/explain/alpha-y.ts is a core source file with an engine id in its path, and the baseline does not list it",
      },
      {
        kind: "better",
        message: `coreSource.filesWithEngineInPathList: src/lib/explain/alpha-x.ts no longer counts; ${REGENERATE}`,
      },
    ]);
  });
});

describe("the grant register", () => {
  const LEGACY_ROWS = "grantRegister.legacyRows";
  const REGISTER_LINES = "grantRegister.linesNamingAnEngine";
  const REGISTER_IDS = "grantRegister.engineIdsNamed";
  /** An empty register, planted beside any other register file, since a register file without it is refused. */
  const EMPTY_REGISTER: Files = { [GRANT_REGISTER_FILE]: "[]\n" };

  test("a legacy row of the grant register counts toward grantRegister.legacyRows, and a package row toward no gate counter", () => {
    const before = gate({});
    const two = register([legacyRow("alpha"), legacyRow("postgres")]);
    const withPackageRow = register([legacyRow("alpha"), legacyRow("postgres"), packageRow("mqtt")]);
    const three = register([legacyRow("alpha"), legacyRow("postgres"), legacyRow("mqtt")]);
    const one = register([legacyRow("alpha")]);

    expect(GRANT_REGISTER_FILE).toBe("packages/grant-register/src/register.json");
    expect(GATE_COUNTERS).toContain(LEGACY_ROWS);
    expect(before[LEGACY_ROWS]).toBe(0);
    expect(gate(two)[LEGACY_ROWS]).toBe(2);
    const others: Record<string, number> = { ...gate(two), [LEGACY_ROWS]: 0 };
    expect(others).toEqual(before);
    expect(gate(withPackageRow)).toEqual(gate(two));
    expect(compareWithBaseline(measureFiles(two).baseline, measureFiles(withPackageRow).baseline)).toEqual([]);
    expect(compareWithBaseline(measureFiles(two).baseline, measureFiles(three).baseline)).toEqual([
      { kind: "worse", message: `${LEGACY_ROWS}: baseline 2, now 3; it may only fall` },
    ]);
    expect(compareWithBaseline(measureFiles(two).baseline, measureFiles(one).baseline)).toEqual([
      { kind: "better", message: `${LEGACY_ROWS}: baseline 2, now 1, an improvement; ${REGENERATE}` },
    ]);
  });

  test("the register's lines, bytes and review notes are printed as report counters and never compared", () => {
    const small = measureFiles({
      ...EMPTY_REGISTER,
      "packages/grant-register/src/index.ts": "// é\n",
      "packages/grant-register/tests/x.test.ts": "a\nb\nc\n",
    });
    const rows = [
      { ...legacyRow("alpha"), reasons: { writeReach: "a", sshTunnel: "b" } },
      { ...packageRow("mqtt"), reasons: { ownWords: "c" } },
      legacyRow("postgres"),
    ];
    const noted = measureFiles(register(rows));
    const renoted = measureFiles(
      register([{ ...rows[0], reasons: { writeReach: "a much longer note" } }, rows[1], rows[2]]),
    );
    const text = `${JSON.stringify(rows, null, 2)}\n`;

    expect(REPORT_COUNTERS).toContain("grantRegister.lines");
    expect(REPORT_COUNTERS).toContain("grantRegister.bytes");
    expect(REPORT_COUNTERS).toContain("grantRegister.reviewNotes");
    expect(small.report["grantRegister.lines"]).toBe(2);
    expect(small.report["grantRegister.bytes"]).toBe(9);
    expect(small.report["grantRegister.reviewNotes"]).toBe(0);
    expect(noted.report["grantRegister.lines"]).toBe(text.split("\n").length - 1);
    expect(noted.report["grantRegister.bytes"]).toBe(new TextEncoder().encode(text).length);
    expect(noted.report["grantRegister.reviewNotes"]).toBe(3);
    expect(renoted.report["grantRegister.reviewNotes"]).toBe(2);
    expect(renoted.report["grantRegister.bytes"]).not.toBe(noted.report["grantRegister.bytes"]);
    expect(compareWithBaseline(noted.baseline, renoted.baseline)).toEqual([]);
    const rendered = renderBaseline(noted.baseline);
    for (const name of ["grantRegister.lines", "grantRegister.bytes", "grantRegister.reviewNotes", REGISTER_LINES]) {
      expect(rendered).not.toContain(`"${name}"`);
    }
  });

  test("an engine newly named in the grant register changes no gate counter and shows in the report id list", () => {
    const before = measureFiles(register([legacyRow("alpha")]));
    const after = measureFiles(register([legacyRow("alpha"), packageRow("postgres")]));

    expect(REPORT_COUNTERS).toContain(REGISTER_LINES);
    expect(before.report[REGISTER_LINES]).toBe(1);
    expect(after.report[REGISTER_LINES]).toBe(2);
    expect(before.reportIds[REGISTER_IDS]).toEqual(["alpha"]);
    expect(after.reportIds[REGISTER_IDS]).toEqual(["alpha", "postgres"]);
    expect(after.baseline.counters).toEqual(before.baseline.counters);
    expect(compareWithBaseline(before.baseline, after.baseline)).toEqual([]);
    expect(Object.keys(after.baseline.ids)).not.toContain(REGISTER_IDS);
  });

  test("a file under the register's tests/ does not count, and a JSON file of the register counts like a source file", () => {
    const lines = (files: Files) => measureFiles(files).report[REGISTER_LINES];

    expect(GRANT_REGISTER_DIRECTORY).toBe("grant-register");
    expect(lines({ "packages/grant-register/tests/x.test.ts": 'x = "alpha";\n' })).toBe(0);
    expect(lines({ ...EMPTY_REGISTER, "packages/grant-register/src/tests/x.ts": 'x = "alpha";\n' })).toBe(1);
    expect(
      lines({ ...EMPTY_REGISTER, "packages/grant-register/src/register.schema.json": '"enum": ["alpha"]\n' }),
    ).toBe(1);
    expect(
      lines({ ...EMPTY_REGISTER, "packages/grant-register/package.json": '{ "description": "the `alpha` engine" }\n' }),
    ).toBe(1);
  });

  test("a grant register file without register.json, or a register.json that is not an array of rows, is refused by name", () => {
    const refusal = (files: Files) => {
      try {
        measureFiles(files);
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error("measure accepted the register");
    };
    const at = (text: string) => refusal({ [GRANT_REGISTER_FILE]: text });

    expect(refusal({ "packages/grant-register/package.json": "{}\n" })).toBe(
      `${GRANT_REGISTER_FILE} is missing, and the grant register holds other files, so its rows cannot be counted`,
    );
    expect(at("{")).toStartWith(`${GRANT_REGISTER_FILE} is not JSON: `);
    expect(at("{}\n")).toBe(`${GRANT_REGISTER_FILE} is not a JSON array of rows`);
    expect(at("[1]\n")).toBe(`${GRANT_REGISTER_FILE}: row 0 is not an object with a string engine`);
    expect(at('[{"engine":"alpha","grants":{"statementLanguage":null}},{}]\n')).toBe(
      `${GRANT_REGISTER_FILE}: row 1 is not an object with a string engine`,
    );
    expect(at('[{"engine":"alpha","reasons":[]}]\n')).toBe(
      `${GRANT_REGISTER_FILE}: row 0 (alpha) has reasons that are not an object`,
    );
    const cause = (() => {
      try {
        measureFiles({ [GRANT_REGISTER_FILE]: "{" });
      } catch (error) {
        return (error as Error).cause;
      }
      return undefined;
    })();
    expect(cause).toBeInstanceOf(SyntaxError);
    const none = measureFiles({});
    expect(none.baseline.counters[LEGACY_ROWS]).toBe(0);
    expect(none.report["grantRegister.lines"]).toBe(0);
    expect(none.report["grantRegister.bytes"]).toBe(0);
    expect(none.report["grantRegister.reviewNotes"]).toBe(0);
  });

  /** The message measure refuses a register holding `rows` with. */
  const rowRefusal = (rows: readonly unknown[]) => {
    try {
      measureFiles(register(rows));
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("measure accepted the register");
  };

  test("a register row whose grants is not an object is refused by name, never read as granting no language", () => {
    const unreadable = (index: number, engine: string) =>
      `${GRANT_REGISTER_FILE}: row ${index} (${engine}) has grants that are not an object`;

    expect(rowRefusal([legacyRow("alpha"), { ...legacyRow("postgres"), grants: "sql" }])).toBe(
      unreadable(1, "postgres"),
    );
    expect(rowRefusal([{ ...packageRow("mqtt"), grants: [] }])).toBe(unreadable(0, "mqtt"));
    expect(rowRefusal([{ legacy: "@libredb/studio", engine: "alpha" }])).toBe(unreadable(0, "alpha"));
  });

  test("a register row whose statement language is neither a string nor null is refused by name, never read as granting no language", () => {
    const unreadable = (index: number, engine: string) =>
      `${GRANT_REGISTER_FILE}: row ${index} (${engine}) has a grants.statementLanguage that is neither a string nor null`;

    expect(rowRefusal([legacyRow("alpha"), { ...legacyRow("postgres"), grants: { statementLanguage: 7 } }])).toBe(
      unreadable(1, "postgres"),
    );
    expect(rowRefusal([{ ...legacyRow("alpha"), grants: {} }])).toBe(unreadable(0, "alpha"));
  });

  test("a packages/ directory that is neither a frozen copy nor the register is refused by name", () => {
    const measured = measureFiles({
      "packages/registry/src/index.ts": 'x = "alpha";\n',
      "packages/registry/package.json": "{}\n",
      "packages/kit/package.json": "{}\n",
      "packages/README.md": "# Packages\n",
      "packages/provider-alpha/libredb-provider.json": '{"engines":[{"id":"alpha"}]}\n',
      "packages/provider-alpha/src/index.ts": "",
      "packages/grant-register/package.json": "{}\n",
      ...EMPTY_REGISTER,
    });

    expect(measured.unclassified).toEqual([
      "packages/kit/ is neither a frozen copy (packages/provider-<name>) nor the grant register, so no counter counts it",
      "packages/registry/ is neither a frozen copy (packages/provider-<name>) nor the grant register, so no counter counts it",
    ]);
    expect(measured.stale).toEqual([]);
    expect(measureFiles({}).unclassified).toEqual([]);
  });
});

describe("statement languages", () => {
  const LANGUAGE_LINES = "statementLanguages.lines";
  const SINGLE_LANGUAGE = "coreHandwritten.linesNamingASingleEngineLanguage";

  test("a line of a statement language module or a language admission module counts toward statementLanguages.lines, and toward no generated line", () => {
    const before = measureFiles({});
    const counted = [
      "src/lib/languages/x/a.ts",
      "src/lib/languages/x/notes.md",
      "src/lib/languages/x/rows.generated.ts",
      "src/lib/agent/languages/x/a.ts",
      "src/lib/agent/languages/engines/client.ts",
      "src/lib/db/operations/x-admission.ts",
    ];
    const ignored = [
      "src/lib/db/operations/descriptors.ts",
      "src/lib/db/operations/x/y-admission.ts",
      "src/lib/db/operations/x-admission.test.ts",
      "src/lib/agent/languages/pack.ts",
      "src/lib/db/engine-catalog/rows.generated.ts",
      "tests/unit/db/operations/x-admission.ts",
    ];

    expect(before.baseline.counters[LANGUAGE_LINES]).toBe(0);
    for (const file of counted) {
      const after = measureFiles({ [file]: "a\n" });

      expect({
        file,
        lines: after.baseline.counters[LANGUAGE_LINES],
        generated: after.baseline.counters["coreGenerated.lines"],
        generatedFiles: after.report["coreGenerated.files"],
      }).toEqual({ file, lines: 1, generated: 0, generatedFiles: 0 });
    }
    for (const file of ignored) {
      expect({ file, lines: measureFiles({ [file]: "a\n" }).baseline.counters[LANGUAGE_LINES] }).toEqual({
        file,
        lines: 0,
      });
    }
    const handwrittenLanguage = measureFiles({ "src/lib/languages/x/a.ts": 'x = "alpha";\n' });
    expect(handwrittenLanguage.baseline.counters["coreHandwritten.linesNamingAnEngine"]).toBe(2);
    expect(
      compareWithBaseline(before.baseline, measureFiles({ "src/lib/db/operations/x-admission.ts": "a\n" }).baseline),
    ).toEqual([{ kind: "worse", message: `${LANGUAGE_LINES}: baseline 0, now 1; it may only fall` }]);
  });

  test("every generated core module and every statement language module is counted by exactly one line gate, and a hand-written module by none", () => {
    const counted: Record<string, string> = {
      "src/lib/db/engine-catalog/rows.generated.ts": "coreGenerated.lines",
      "src/lib/languages/x/rows.generated.ts": LANGUAGE_LINES,
      "src/lib/languages/x/a.ts": LANGUAGE_LINES,
      "src/lib/agent/languages/x/a.ts": LANGUAGE_LINES,
      "src/lib/db/operations/x-admission.ts": LANGUAGE_LINES,
    };
    const handwritten = ["src/lib/x.ts", "src/lib/db/operations/descriptors.ts", "src/lib/agent/languages/pack.ts"];
    const measured = measureFiles(
      Object.fromEntries([...Object.keys(counted), ...handwritten].map((file) => [file, "a\n"])),
    );

    expect(LINE_GATES).toEqual(["coreGenerated.lines", LANGUAGE_LINES]);
    for (const [file, own] of Object.entries(counted)) {
      const gates: string[] = LINE_GATES.filter((name) => measured.lineGateFiles[name].includes(file));
      expect({ file, gates }).toEqual({ file, gates: [own] });
    }
    for (const file of [...handwritten, "src/lib/core.ts"]) {
      const gates: string[] = LINE_GATES.filter((name) => measured.lineGateFiles[name].includes(file));
      expect({ file, gates }).toEqual({ file, gates: [] });
    }
    expect(measured.lineGateFiles["coreGenerated.lines"]).toEqual(["src/lib/db/engine-catalog/rows.generated.ts"]);
    expect(measured.lineGateFiles[LANGUAGE_LINES]).toEqual(
      Object.keys(counted)
        .filter((file) => counted[file] === LANGUAGE_LINES)
        .sort(),
    );
    expect(measured.baseline.counters["coreGenerated.lines"]).toBe(1);
    expect(measured.baseline.counters[LANGUAGE_LINES]).toBe(4);
  });

  test("a generated core module that projects no engine data is read by no counter, though a word in it reads as an engine id", () => {
    expect(NON_ENGINE_GENERATED).toEqual([
      "src/lib/distribution/channels.generated.ts",
      "src/lib/editor/monaco-languages.generated.ts",
      "src/lib/yaml/yaml-entry.generated.mjs",
      "src/lib/yaml/yaml-entry.generated.d.mts",
    ]);
    const empty = measureFiles({}).baseline.counters;
    for (const listed of NON_ENGINE_GENERATED) {
      expect(readFileSync(listed, "utf8")).toContain("export ");
      const measured = measureFiles({ [listed]: 'export const group = "alpha";\n' });

      expect(LINE_GATES.filter((name) => measured.lineGateFiles[name].includes(listed))).toEqual([]);
      expect(measured.baseline.counters).toEqual(empty);
    }
    expect(
      measureFiles({ "src/lib/distribution/other.generated.ts": 'export const group = "alpha";\n' }).baseline.counters[
        "coreGenerated.lines"
      ],
    ).toBe(1);
  });

  test("a hand-written core line naming a single-engine statement language id counts toward the gate, and a language several engines speak does not", () => {
    const rows = register([
      { ...legacyRow("alpha"), grants: { statementLanguage: "alpharead" } },
      { ...legacyRow("postgres"), grants: { statementLanguage: "sql" } },
      { ...packageRow("mysql"), grants: { statementLanguage: "sql" } },
      { ...legacyRow("mqtt"), grants: { statementLanguage: null } },
      legacyRow("beta"),
    ]);
    const before = measureFiles(rows);
    const named = measureFiles({
      ...rows,
      "src/lib/x.ts": 'a = "alpharead";\nconst b = { alpharead: 1 };\nc = "sql";\nd = "alpharead-x";\n// alpharead\n',
    });

    expect(GATE_COUNTERS).toContain(SINGLE_LANGUAGE);
    expect(before.baseline.counters[SINGLE_LANGUAGE]).toBe(0);
    expect(named.baseline.counters[SINGLE_LANGUAGE]).toBe(2);
    expect(compareWithBaseline(before.baseline, named.baseline)).toEqual([
      { kind: "worse", message: `${SINGLE_LANGUAGE}: baseline 0, now 2; it may only fall` },
    ]);
    for (const file of [
      "src/lib/languages/alpharead/a.ts",
      "src/lib/agent/languages/alpharead/a.ts",
      "src/lib/agent/languages/engines/client.ts",
      "src/lib/db/operations/alpharead-admission.ts",
      "src/lib/db/engine-catalog/rows.generated.ts",
      "src/lib/db/providers/stream/alpha.ts",
      "tests/unit/x.test.ts",
      "packages/provider-sdk/src/x.ts",
    ]) {
      const measured = measureFiles({ ...rows, [file]: 'x = "alpharead";\n' });
      expect({ file, lines: measured.baseline.counters[SINGLE_LANGUAGE] }).toEqual({ file, lines: 0 });
    }
    expect(measureFiles({ "src/lib/x.ts": 'a = "alpharead";\n' }).baseline.counters[SINGLE_LANGUAGE]).toBe(0);
  });
});

describe("the language machinery report", () => {
  const MACHINERY = "statementLanguages.machineryLines";
  /** The six modules, the first with no final newline: 2 lines, then 2, 3, 4, 5 and 6, so 22 in all. */
  const MODULES: Files = Object.fromEntries(
    LANGUAGE_MACHINERY_MODULES.map((file, index) => [file, index === 0 ? "a\nb" : "a\n".repeat(index + 1)]),
  );

  test("the language machinery report counts Studio's engine-neutral language modules", () => {
    expect(LANGUAGE_MACHINERY_MODULES).toEqual([
      "src/lib/agent/languages/declared-client.ts",
      "src/lib/agent/languages/declared-registry.ts",
      "src/lib/agent/languages/declared-mcp.ts",
      "src/lib/agent/languages/declared-server.ts",
      "src/lib/db/operations/declared-language-read.ts",
      "src/lib/db/statement-language-row.ts",
    ]);
    expect(REPORT_COUNTERS.indexOf(MACHINERY)).toBe(REPORT_COUNTERS.indexOf("languages.lines") + 1);
    expect(GATE_COUNTERS as readonly string[]).not.toContain(MACHINERY);

    const measured = measureFiles(MODULES);
    expect(measured.report[MACHINERY]).toBe(22);
    // The report counts no file a gate counts, and moves no gate counter.
    expect(measured.baseline.counters["statementLanguages.lines"]).toBe(0);
    expect(compareWithBaseline(measureFiles({}).baseline, measured.baseline)).toEqual([]);

    // A planted module line moves it by one.
    const firstModule = LANGUAGE_MACHINERY_MODULES[0];
    expect(measureFiles({ ...MODULES, [firstModule]: "a\nb\nc" }).report[MACHINERY]).toBe(23);

    // A tree holding none of the six files reports 0.
    expect(measureFiles({}).report[MACHINERY]).toBe(0);
  });

  test("a tree holding only some of the language machinery files is refused by name", () => {
    const lastModule = LANGUAGE_MACHINERY_MODULES.at(-1) as string;
    const withoutLast = Object.fromEntries(Object.entries(MODULES).filter(([file]) => file !== lastModule));
    expect(() => measureFiles(withoutLast)).toThrow(
      `the language machinery files ${lastModule} are missing while the tree holds the others, so the language machinery report cannot be counted`,
    );
  });
});

describe("direction and messages", () => {
  const worse: Record<string, Files> = {
    "coreHandwritten.distinctEngineIds": { "src/lib/core.ts": 'export const DEFAULT = ["postgres", "alpha"];\n' },
    "coreHandwritten.filesNamingAnEngine": { "src/lib/x.ts": 'x = "postgres";\n' },
    "coreHandwritten.linesNamingAnEngine": { "src/lib/core.ts": 'export const DEFAULT = "postgres";\n"postgres";\n' },
    "coreHandwritten.linesNamingASingleEngineLanguage": {
      ...register([{ ...legacyRow("alpha"), grants: { statementLanguage: "alpharead" } }]),
      "src/lib/x.ts": 'x = "alpharead";\n',
    },
    "coreGenerated.lines": { "src/lib/x.generated.ts": "a\n" },
    "statementLanguages.lines": { "src/lib/db/operations/x-admission.ts": "a\n" },
    "legacyProviders.files": { "src/lib/db/providers/x.ts": "" },
    "agentLanguages.filesInLanguageDirs": { "src/lib/agent/languages/sql/x.ts": "" },
    "languages.files": { "src/lib/languages/x.ts": "" },
    "engineDeclarations.files": { "src/lib/db/engine-declarations/mqtt.json": "{}\n" },
    providerDocsInCore: { "docs/providers/alpha.md": "" },
    providerIntegrationTestsInCore: { "tests/integration/db/alpha-provider.test.ts": "" },
    inwardImportPairs: {},
    engineKeyedTypePositions: { "src/lib/k.ts": "type K = Record<DatabaseType, 1>;\n" },
    "grantRegister.legacyRows": register([legacyRow("alpha")]),
    // One open row of the bundled engine alpha, compared with no measured rows, so nothing admits it.
    "parity.openGaps": ledger([gapRow("labels")]),
    "coreSource.filesWithEngineInPath": { "src/lib/explain/alpha-x.ts": "" },
    "legacyForks.offersLegacyProvider": { "src/lib/fork.ts": "if (record.offers.legacyProvider) return;\n" },
    "legacyForks.legacyProviderType": { "src/lib/fork.ts": "const type = legacyProviderType(record);\n" },
    "legacyForks.legacyConnection": { "src/lib/fork.ts": "const connection = legacyConnection(record, input);\n" },
    "legacyForks.providerForm": { "src/lib/fork.ts": 'if (opened.form !== "session") return;\n' },
  };

  test.each([...GATE_COUNTERS])(
    "a rise of %s is refused naming the counter, the baseline and the new value",
    (name) => {
      const files = worse[name];
      if (files === undefined) throw new Error(`no scenario raises ${name}`);
      const before = measureFiles({}, { inward: [] }, BASE, ALPHA).baseline;
      const after = measureFiles(
        files,
        { inward: name === "inwardImportPairs" ? [{ modules: ["a.ts"] }] : [] },
        BASE,
        ALPHA,
      ).baseline;
      const findings = compareWithBaseline(before, after);
      const own = findings.find((finding) => finding.message.startsWith(`${name}:`));

      expect(own).toEqual({
        kind: "worse",
        message: `${name}: baseline ${before.counters[name]}, now ${after.counters[name]}; it may only fall`,
      });
    },
  );

  test("every gate counter only falls, and each has a scenario above", () => {
    expect(Object.keys(worse).sort()).toEqual([...GATE_COUNTERS].sort());
  });

  test("an id named in core that the baseline does not list is refused even at the same count", () => {
    const after = measureFiles({ "src/lib/core.ts": 'export const DEFAULT = "alpha";\n' }).baseline;

    expect(compareWithBaseline(measureFiles({}).baseline, after)).toEqual([
      {
        kind: "worse",
        message: "coreHandwritten.engineIdsNamed: alpha is named in core and the baseline does not list it",
      },
      { kind: "better", message: `coreHandwritten.engineIdsNamed: postgres is no longer named in core; ${REGENERATE}` },
    ]);
  });

  test("an improvement with a stale baseline is refused", () => {
    const before = measureFiles({ "src/lib/old.ts": 'x = "alpha";\n' }).baseline;
    const after = measureFiles({}).baseline;
    const messages = compareWithBaseline(before, after).map((finding) => finding.message);

    expect(REGENERATE_SENTENCE).toBe(REGENERATE);
    expect(messages).toEqual([
      `coreHandwritten.distinctEngineIds: baseline 2, now 1, an improvement; ${REGENERATE}`,
      `coreHandwritten.filesNamingAnEngine: baseline 2, now 1, an improvement; ${REGENERATE}`,
      `coreHandwritten.linesNamingAnEngine: baseline 2, now 1, an improvement; ${REGENERATE}`,
      `coreHandwritten.engineIdsNamed: alpha is no longer named in core; ${REGENERATE}`,
    ]);
    for (const message of messages) expect(message.endsWith(REGENERATE)).toBe(true);
  });

  test("a newly bundled engine moves no gate counter, and equal measurements yield nothing", () => {
    const after = measureFiles({}, {}, BASE, [manifest("gamma", [{ id: "gamma" }])]);

    expect(after.report.engineIds).toBe(3);
    expect(compareWithBaseline(measureFiles({}).baseline, after.baseline)).toEqual([]);
    expect(compareWithBaseline(after.baseline, after.baseline)).toEqual([]);
  });

  test("a rise and an improvement in one change are reported together", () => {
    const before = measureFiles({ "src/lib/db/providers/x.ts": "" }).baseline;
    const after = measureFiles({ "src/lib/languages/x.ts": "" }).baseline;

    expect(compareWithBaseline(before, after).map((finding) => finding.kind)).toEqual(["better", "worse"]);
  });
});

describe("exceptions", () => {
  const storageLine = 'case "postgres": {';
  const storage: Exception = {
    file: "src/lib/storage/factory.ts",
    ids: ["postgres"],
    line: storageLine,
    reason: "the STORAGE_PROVIDER value",
  };

  test("an exception that matches no line is refused", () => {
    const measured = measureFiles({}, { exceptions: [storage] });

    expect(measured.stale).toEqual([
      'EXCEPTIONS: src/lib/storage/factory.ts names postgres on no line that reads exactly: case "postgres": {',
    ]);
  });

  test("an exception whose line does not name each of its ids is refused", () => {
    const measured = measureFiles(
      { "src/lib/storage/factory.ts": `  ${storageLine}\n` },
      { exceptions: [{ ...storage, ids: ["postgres", "alpha"] }] },
    );

    expect(measured.stale).toEqual([
      'EXCEPTIONS: src/lib/storage/factory.ts names postgres, alpha on no line that reads exactly: case "postgres": {',
    ]);
  });

  test("an exception removes only its ids, only on its lines, only in its file", () => {
    const measured = measureFiles(
      {
        "src/lib/storage/factory.ts": `  ${storageLine}\n  ${storageLine}\n  case "postgres": { // alpha: too\n`,
        "src/lib/storage/other.ts": `${storageLine}\n`,
      },
      { exceptions: [storage] },
    );

    expect(measured.stale).toEqual([]);
    expect(measured.baseline.counters["coreHandwritten.filesNamingAnEngine"]).toBe(3);
    expect(measured.baseline.counters["coreHandwritten.linesNamingAnEngine"]).toBe(3);

    const twoIds = measureFiles(
      { "src/lib/storage/factory.ts": 'type T = "alpha" | "postgres";\n' },
      { exceptions: [{ ...storage, line: 'type T = "alpha" | "postgres";' }] },
    );

    expect(twoIds.stale).toEqual([]);
    expect(twoIds.baseline.counters["coreHandwritten.linesNamingAnEngine"]).toBe(2);
    expect(twoIds.baseline.ids["coreHandwritten.engineIdsNamed"]).toEqual(["alpha", "postgres"]);
  });

  test("an excepted line in a generated or legacy provider file excepts nothing", () => {
    const measured = measureFiles(
      { "src/lib/storage/factory.generated.ts": `${storageLine}\n` },
      { exceptions: [{ ...storage, file: "src/lib/storage/factory.generated.ts" }] },
    );

    expect(measured.stale.length).toBe(1);
  });

  /**
   * The closed table of reviewed exception kinds: the ids an entry of the kind may name, the files it may sit in and,
   * where the kind has one, its reason. A line that names an engine for any other cause is engine knowledge in core and
   * leaves core; it is never a new row here without review.
   */
  const EXCEPTION_KINDS: readonly { kind: string; ids: readonly string[]; files: RegExp; reason?: string }[] = [
    {
      kind: "a STORAGE_PROVIDER value",
      ids: ["postgres", "sqlite"],
      files: /^(src\/lib\/storage\/|src\/lib\/config\/auth-preflight\.ts$|src\/lib\/passkey\/config\.ts$)/,
      reason: "a STORAGE_PROVIDER value naming the storage backend, not the engine",
    },
    { kind: "the product name", ids: ["libredb"], files: /./ },
    {
      kind: "the deployment platform",
      ids: ["kubernetes"],
      files:
        /^(scripts\/distribution-check\.mjs|scripts\/generate-channel-showcase\.mjs|src\/components\/login\/hero-proof\.tsx|src\/lib\/distribution\/deploy-groups\.ts|src\/lib\/seed\/kubernetes-discovery-export\.ts|src\/lib\/seed\/vault-client\.ts)$/,
      reason: "the deployment platform Kubernetes, a distribution channel or a discovery source, not the engine",
    },
    {
      kind: "the agent run ledger's backend",
      ids: ["postgres"],
      files: /^src\/lib\/agent\/config\.ts$/,
      reason:
        "the agent run ledger's durable backend (WORKFLOW_TARGET_WORLD), a store Studio writes its runs to, not the engine",
    },
    {
      kind: "the governance source",
      ids: ["postgres"],
      files: /^src\/lib\/governance\/config\.ts$/,
      reason: "the governance source's PostgreSQL store, a backend Studio writes its own events to, not the engine",
    },
    {
      kind: "frozen governance sample data",
      ids: ["postgres", "mysql", "mssql", "oracle", "mongodb"],
      files: /^scripts\/generate-governance-(manifest|vectors)\.ts$/,
      reason:
        "a sample value of the engine column in the published governance contract, frozen by its pinned SHA-256 and lsb1 vectors, not engine knowledge",
    },
    {
      kind: "the preview registry of the branch guard",
      ids: ["postgres", "mysql", "mongodb", "redis", "cassandra", "elasticsearch", "clickhouse"],
      files: /^src\/components\/admin\/tabs\/OverviewTab\.tsx$/,
      reason:
        "DB_TYPES_PREVIEW, the display order of the overview card's preview, the one registry the branch guard allows (no-engine-branches.test.ts)",
    },
    {
      kind: "the stored tab type",
      ids: ["mongodb"],
      files: /^src\/lib\/db\/engine-catalog\/projection\.ts$/,
      reason:
        "the tab type Studio stores for the JSON query language, a stored name only a migration renames (backlog PP465)",
    },
    {
      kind: "the VS Code channel's packing policy",
      ids: ["duckdb", "db2"],
      files: /^vscode-extension\/src\/backend\/channel\.ts$/,
      reason: "HELD_BACK, the VS Code channel's packing policy for the packages a VSIX cannot carry (#3257, scope 3)",
    },
  ];

  test("every exception is of a reviewed kind of the closed table", () => {
    for (const entry of EXCEPTIONS) {
      const kinds = EXCEPTION_KINDS.filter(
        (kind) =>
          entry.ids.length > 0 &&
          entry.ids.every((id) => kind.ids.includes(id)) &&
          kind.files.test(entry.file) &&
          (kind.reason === undefined || entry.reason === kind.reason),
      ).map((kind) => kind.kind);

      expect({ entry, kinds: kinds.length }).toEqual({ entry, kinds: 1 });
      expect(entry.reason.length).toBeGreaterThan(0);
      expect(entry.line).toBe(entry.line.trim());
    }
  });

  test("each kind of the closed table excepts a line of the working tree", () => {
    const used = EXCEPTION_KINDS.filter((kind) =>
      EXCEPTIONS.some(
        (entry) =>
          entry.ids.every((id) => kind.ids.includes(id)) &&
          kind.files.test(entry.file) &&
          (kind.reason === undefined || entry.reason === kind.reason),
      ),
    ).map((kind) => kind.kind);

    expect(used).toEqual(EXCEPTION_KINDS.map((kind) => kind.kind));
  });
});

/** The four legacy-or-package fork gate counters, in the order the script prints them. */
const FORK_COUNTERS = [
  "legacyForks.offersLegacyProvider",
  "legacyForks.legacyProviderType",
  "legacyForks.legacyConnection",
  "legacyForks.providerForm",
] as const;

/** One line of each fork pattern, the four counted by the report. */
const ONE_OF_EACH_FORK = [
  "if (record.offers.legacyProvider) return open(record);",
  "const type = legacyProviderType(record);",
  "const connection = legacyConnection(record, input);",
  'if (opened.form === "provider") return opened.provider;',
].join("\n");

/** A planted tree of no engine at all, so no engine id of Studio's appears in it, measured with no list. */
function measureForks(files: Files): Measurement {
  return measure(tree(files), { inward: [], exceptions: [], pathExceptions: [] });
}

function forkCounts(measured: Measurement): Record<string, number> {
  return Object.fromEntries(FORK_COUNTERS.map((name) => [name, measured.baseline.counters[name]]));
}

describe("the legacy-or-package forks", () => {
  test("the gates count each legacy-or-package fork pattern in hand-written core source, one per line, the form fork in every spelling", () => {
    const measured = measureForks({
      "src/lib/route.ts": [
        "if (record.offers.legacyProvider) return open(record);",
        "const type = legacyProviderType(record) ?? legacyProviderType(other);",
        "const connection = legacyConnection(record, input);",
        'if (opened.form === "provider") return opened.provider;',
        "return record.offers.legacyProvider ? legacyConnection(record, input) : undefined;",
        "// a comment naming legacyProviderType( counts too",
        'if (opened.form !== "provider") return;',
        'if (opened.form === "session") return opened.session;',
        'if (opened.form !== "session") return;',
        'if (opened.form == "provider") return;',
        "isLegacyProviderType(record)",
        // The record's type guard reads offers.legacyProvider, so a call of it is a fork; its definition is not.
        "if (offersLegacyProvider(record, connection)) return open(connection);",
        "export function offersLegacyProvider(",
        "",
      ].join("\n"),
      "vscode-extension/src/backend/route.ts": "const target = legacyConnection(record, input);\n",
    });

    expect(forkCounts(measured)).toEqual({
      "legacyForks.offersLegacyProvider": 3,
      "legacyForks.legacyProviderType": 2,
      "legacyForks.legacyConnection": 3,
      "legacyForks.providerForm": 4,
    });
  });

  test("the legacy-or-package forks may only fall", () => {
    const before = measureForks({}).baseline;
    for (const name of FORK_COUNTERS) {
      expect(GATE_COUNTERS as readonly string[]).toContain(name);
      expect(REPORT_COUNTERS as readonly string[]).not.toContain(name);
    }
    const after = measureForks({ "src/lib/route.ts": ONE_OF_EACH_FORK }).baseline;
    expect(compareWithBaseline(before, after)).toEqual(
      FORK_COUNTERS.map((name) => ({ kind: "worse", message: `${name}: baseline 0, now 1; it may only fall` })),
    );
    expect(compareWithBaseline(after, before)).toEqual(
      FORK_COUNTERS.map((name) => ({
        kind: "better",
        message: `${name}: baseline 1, now 0, an improvement; ${REGENERATE}`,
      })),
    );
  });

  test("a fork in a test file or a generated module is not counted", () => {
    const measured = measureForks({
      "tests/unit/route.test.ts": ONE_OF_EACH_FORK,
      "tests/helpers/route.ts": ONE_OF_EACH_FORK,
      "e2e/route.spec.ts": ONE_OF_EACH_FORK,
      "vscode-extension/test/route.test.ts": ONE_OF_EACH_FORK,
      "src/lib/db/engine-catalog/route.generated.ts": ONE_OF_EACH_FORK,
    });

    for (const name of FORK_COUNTERS) {
      expect({ name, count: forkCounts(measured)[name] }).toEqual({ name, count: 0 });
      expect({ name, files: measured.legacyForkFiles[name] }).toEqual({ name, files: {} });
    }
  });

  test("a fork in a legacy provider file or in the ratchet script itself is not counted", () => {
    const measured = measureForks({
      "src/lib/db/providers/family/route.ts": ONE_OF_EACH_FORK,
      "scripts/isolation-ratchet.ts": ONE_OF_EACH_FORK,
    });

    expect(forkCounts(measured)).toEqual(Object.fromEntries(FORK_COUNTERS.map((name) => [name, 0])));
  });

  test("the report lists each counted file of a fork gate with its lines", () => {
    const files: Files = {
      "src/lib/b.ts": "legacyConnection(a);\nlegacyConnection(b);\n",
      "src/lib/a.ts": "legacyConnection(c);\n",
    };
    const measured = measureForks(files);
    const listed = measured.legacyForkFiles["legacyForks.legacyConnection"];

    expect(listed).toEqual({ "src/lib/a.ts": 1, "src/lib/b.ts": 2 });
    expect(Object.keys(listed)).toEqual(["src/lib/a.ts", "src/lib/b.ts"]);
    expect(forkCounts(measured)["legacyForks.legacyConnection"]).toBe(3);
    expect(measured.legacyForkFiles["legacyForks.offersLegacyProvider"]).toEqual({});

    const log: string[] = [];
    const io: Io = {
      list: () => Object.keys(files),
      read: tree(files).read,
      bundled: () => [],
      readBaseline: () => null,
      writeBaseline: () => {
        throw new Error("printing writes no baseline");
      },
      log: (line) => log.push(line),
      error: (line) => log.push(`error ${line}`),
    };

    expect(main([], io)).toBe(0);
    const idList = log.indexOf("report grantRegister.engineIdsNamed []");
    expect(idList).toBeGreaterThan(-1);
    expect(log.slice(idList + 1)).toEqual([
      "report legacyForks.offersLegacyProvider.files {}",
      "report legacyForks.legacyProviderType.files {}",
      'report legacyForks.legacyConnection.files {"src/lib/a.ts":1,"src/lib/b.ts":2}',
      "report legacyForks.providerForm.files {}",
    ]);
  });
});

describe("the baseline file", () => {
  test("the baseline holds every gate counter, the fork gates among them, every id list and no report counter", () => {
    const measured = measureFiles({});
    const parsed = JSON.parse(renderBaseline(measured.baseline)) as Record<string, unknown>;

    expect(Object.keys(parsed)).toEqual(["//", "counters", "ids"]);
    expect(parsed["//"]).toBe(
      "Generated by bun run isolation:baseline from scripts/isolation-ratchet.ts; never edit by hand.",
    );
    expect(Object.keys(parsed.counters as object)).toEqual([...GATE_COUNTERS]);
    expect(Object.keys(parsed.ids as object)).toEqual([
      "coreHandwritten.engineIdsNamed",
      "parity.openGapIds",
      "parity.closedGapIds",
      "coreSource.filesWithEngineInPathList",
    ]);
    expect(GATE_COUNTERS.slice(-FORK_COUNTERS.length)).toEqual([...FORK_COUNTERS]);
    for (const name of REPORT_COUNTERS) expect(JSON.stringify(parsed)).not.toContain(`"${name}"`);
    expect(JSON.stringify(parsed)).not.toContain('"grantRegister.engineIdsNamed"');
    expect(renderBaseline(measured.baseline).endsWith("}\n")).toBe(true);
    expect(parseBaseline(renderBaseline(measured.baseline))).toEqual(measured.baseline);
  });

  test("a baseline missing a counter, or holding an unknown one, is refused by name", () => {
    const valid = JSON.parse(renderBaseline(measureFiles({}).baseline)) as {
      counters: Record<string, unknown>;
      ids: Record<string, unknown>;
    };
    const variant = (change: (copy: typeof valid) => void) => {
      const copy = structuredClone(valid);
      change(copy);
      return JSON.stringify(copy);
    };
    const refusal = (text: string) => {
      try {
        parseBaseline(text);
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error("parseBaseline accepted the text");
    };
    const suffix = "; the file is generated by bun run isolation:baseline and never edited by hand";

    expect(refusal(variant((copy) => delete copy.counters["languages.files"]))).toBe(
      `${BASELINE_FILE}: counter languages.files is missing${suffix}`,
    );
    expect(refusal(variant((copy) => Object.assign(copy.counters, { extra: 1 })))).toBe(
      `${BASELINE_FILE}: counter extra is not a gate counter${suffix}`,
    );
    expect(refusal(variant((copy) => Object.assign(copy.counters, { "languages.files": "39" })))).toBe(
      `${BASELINE_FILE}: counter languages.files is not a non-negative integer${suffix}`,
    );
    expect(refusal(variant((copy) => Object.assign(copy.counters, { "languages.files": -1 })))).toBe(
      `${BASELINE_FILE}: counter languages.files is not a non-negative integer${suffix}`,
    );
    expect(refusal(variant((copy) => delete copy.ids["parity.openGapIds"]))).toBe(
      `${BASELINE_FILE}: id list parity.openGapIds is missing${suffix}`,
    );
    expect(refusal(variant((copy) => delete copy.ids["coreSource.filesWithEngineInPathList"]))).toBe(
      `${BASELINE_FILE}: id list coreSource.filesWithEngineInPathList is missing${suffix}`,
    );
    expect(refusal(variant((copy) => delete copy.counters["grantRegister.legacyRows"]))).toBe(
      `${BASELINE_FILE}: counter grantRegister.legacyRows is missing${suffix}`,
    );
    expect(refusal(variant((copy) => Object.assign(copy.counters, { "grantRegister.linesNamingAnEngine": 44 })))).toBe(
      `${BASELINE_FILE}: counter grantRegister.linesNamingAnEngine is not a gate counter${suffix}`,
    );
    expect(refusal(variant((copy) => Object.assign(copy.ids, { "grantRegister.engineIdsNamed": [] })))).toBe(
      `${BASELINE_FILE}: id list grantRegister.engineIdsNamed is not a baseline id list${suffix}`,
    );
    expect(refusal(variant((copy) => Object.assign(copy.ids, { "parity.closedGapIds": [1] })))).toBe(
      `${BASELINE_FILE}: id list parity.closedGapIds is not a list of strings${suffix}`,
    );
    expect(refusal(variant((copy) => Object.assign(copy.ids, { other: [] })))).toBe(
      `${BASELINE_FILE}: id list other is not a baseline id list${suffix}`,
    );
    expect(refusal("[]")).toBe(`${BASELINE_FILE}: the file is not an object with counters and ids${suffix}`);
    expect(refusal('{"counters": 1, "ids": {}}')).toBe(
      `${BASELINE_FILE}: the file is not an object with counters and ids${suffix}`,
    );
  });
});

describe("the parity ledger", () => {
  test("parity.openGaps counts the ledger's open rows and may only fall", () => {
    const planted = measureLedger([gapRow("labels"), gapRow("icon"), closedRow("colour")]);

    expect(planted.parity.refusals).toEqual([]);
    expect(planted.baseline.counters["parity.openGaps"]).toBe(2);
    expect(planted.baseline.ids["parity.openGapIds"]).toEqual(["alpha/icon", "alpha/labels"]);
    expect(planted.baseline.ids["parity.closedGapIds"]).toEqual(["alpha/colour"]);
    const none = measureFiles({});
    expect(none.baseline.counters["parity.openGaps"]).toBe(0);
    expect(none.baseline.ids["parity.openGapIds"]).toEqual([]);
    expect(none.baseline.ids["parity.closedGapIds"]).toEqual([]);

    const one = measureLedger([gapRow("labels")]).baseline;
    const two = measureLedger([gapRow("labels"), gapRow("icon")]).baseline;
    expect(compareWithBaseline(one, two)).toEqual([
      { kind: "worse", message: "parity.openGaps: baseline 1, now 2; it may only fall" },
      {
        kind: "worse",
        message: "parity.openGapIds: alpha/icon is a new open gap and the baseline does not list it",
      },
    ]);

    const closed = measureLedger([closedRow("labels"), gapRow("icon")]);
    expect(closed.parity.refusals).toEqual([]);
    expect(compareWithBaseline(two, closed.baseline)).toEqual([
      { kind: "better", message: `parity.openGaps: baseline 2, now 1, an improvement; ${REGENERATE}` },
      { kind: "better", message: `parity.openGapIds: alpha/labels is closed; ${REGENERATE}` },
      { kind: "better", message: `parity.closedGapIds: alpha/labels is a new closed gap; ${REGENERATE}` },
    ]);
  });

  test("a ledger row is refused by name for an unknown surface, an engine no bundled package serves, an open row with no closing item, or a closed row whose heldBy test is not in its file", () => {
    const measured = measureLedger([
      gapRow("weight"),
      gapRow("labels", { id: "beta/labels", engine: "beta" }),
      gapRow("icon", { closingItem: "" }),
      closedRow("colour", { heldBy: { file: HELD_FILE, test: "alpha draws" } }),
    ]);

    expect(measured.parity.refusals).toEqual([
      `${LEDGER}: gap alpha/weight names the surface weight, which the ledger's surfaces do not list`,
      `${LEDGER}: gap beta/labels names the engine beta, which no bundled package serves`,
      `${LEDGER}: gap alpha/icon has no closingItem`,
      `${LEDGER}: gap alpha/colour is held by the test "alpha draws", which ${HELD_FILE} holds as no whole quoted literal`,
    ]);
  });

  test("a ledger row is refused by name for a duplicate id, an id that is not its engine and surface, a found row with no foundIn, a closed row with no closedBy or no heldBy, a heldBy file the tree does not hold or that is not test code, or a legacy answer that names no path at a commit", () => {
    const measured = measureLedger(
      [
        gapRow("labels"),
        gapRow("labels"),
        gapRow("icon", { id: "alpha/colour" }),
        gapRow("colour", { kind: "found" }),
        gapRow("icon", { foundIn: "#20" }),
        gapRow("icon", { id: "alpha/icon2", kind: "later" }),
        closedRow("icon", { id: "alpha/icon3", closedBy: null }),
        closedRow("icon", { id: "alpha/icon4", heldBy: null }),
        closedRow("icon", { id: "alpha/icon5", heldBy: { file: "tests/unit/gone.test.ts", test: HELD_TITLE } }),
        gapRow("icon", { id: "alpha/icon6", legacy: "the alpha row of src/lib/alpha-ui.ts" }),
        gapRow("icon", { id: "alpha/icon7", state: "parked", openedBy: "2737" }),
        gapRow("icon", { id: "alpha/icon8", closedBy: "#13", heldBy: { file: HELD_FILE, test: HELD_TITLE } }),
        // The ledger holds its own heldBy titles as quoted literals, and any source file holds string literals, so
        // neither may hold a row: only test code under a test root may.
        closedRow("icon", { id: "alpha/icon9", heldBy: { file: LEDGER, test: HELD_TITLE } }),
        closedRow("icon", { id: "alpha/icon10", heldBy: { file: "src/lib/alpha-ui.ts", test: HELD_TITLE } }),
        closedRow("icon", {
          id: "alpha/icon11",
          heldBy: { file: "packages/provider-alpha/src/labels.ts", test: HELD_TITLE },
        }),
        closedRow("icon", {
          id: "alpha/icon12",
          heldBy: { file: "tests/fixtures/alpha-labels.json", test: HELD_TITLE },
        }),
        closedRow("labels", { id: "alpha/labels", heldBy: { file: PACKAGE_HELD_FILE, test: HELD_TITLE } }),
      ],
      [answerRow("codeGeneration"), answerRow("codeGeneration", { why: "" }), answerRow("port", { engine: "beta" })],
      {
        "src/lib/alpha-ui.ts": `export const title = "${HELD_TITLE}";\n`,
        "packages/provider-alpha/src/labels.ts": `export const title = "${HELD_TITLE}";\n`,
        "tests/fixtures/alpha-labels.json": `["${HELD_TITLE}"]\n`,
        [PACKAGE_HELD_FILE]: `test("${HELD_TITLE}", () => {});\n`,
      },
    );

    expect(measured.parity.refusals).toEqual([
      `${LEDGER}: gap alpha/labels is listed twice`,
      `${LEDGER}: gap alpha/colour is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/colour is listed twice`,
      `${LEDGER}: gap alpha/colour is a found gap with no foundIn`,
      `${LEDGER}: gap alpha/icon is a switch gap with a foundIn, which only a found gap has`,
      `${LEDGER}: gap alpha/icon2 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon2 has the kind later, which is neither switch nor found`,
      `${LEDGER}: gap alpha/icon3 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon3 is closed with no closedBy`,
      `${LEDGER}: gap alpha/icon4 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon4 is closed with no heldBy`,
      `${LEDGER}: gap alpha/icon5 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon5 is held by tests/unit/gone.test.ts, which the tree does not hold`,
      `${LEDGER}: gap alpha/icon6 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon6 has a legacy answer that names no path at a commit (<path>@<sha>)`,
      `${LEDGER}: gap alpha/icon7 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon7 has the state parked, which is neither open nor closed`,
      `${LEDGER}: gap alpha/icon7 has an openedBy that is not #<number>: 2737`,
      `${LEDGER}: gap alpha/icon8 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon8 is open and has a closedBy`,
      `${LEDGER}: gap alpha/icon8 is open and has a heldBy`,
      `${LEDGER}: gap alpha/icon9 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon9 is held by ${LEDGER}, which is no test code file`,
      `${LEDGER}: gap alpha/icon10 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon10 is held by src/lib/alpha-ui.ts, which is no test code file`,
      `${LEDGER}: gap alpha/icon11 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon11 is held by packages/provider-alpha/src/labels.ts, which is no test code file`,
      `${LEDGER}: gap alpha/icon12 is not its engine and surface, alpha/icon`,
      `${LEDGER}: gap alpha/icon12 is held by tests/fixtures/alpha-labels.json, which is no test code file`,
      `${LEDGER}: gap alpha/labels is listed twice`,
      `${LEDGER}: answer change alpha/codeGeneration is listed twice`,
      `${LEDGER}: answer change alpha/codeGeneration has an empty why`,
      `${LEDGER}: answer change alpha/port names the engine beta, which no bundled package serves`,
      `${LEDGER}: answer change alpha/port is not its engine and surface, beta/port`,
    ]);
    // A row in neither state counts in neither list.
    expect(measured.baseline.ids["parity.openGapIds"]).not.toContain("alpha/icon7");
    expect(measured.baseline.ids["parity.closedGapIds"]).not.toContain("alpha/icon7");
  });

  test("a ledger that is not JSON, or whose rows are not of the ledger's shape, is refused by name", () => {
    const text = (value: unknown) => `${JSON.stringify(value)}\n`;
    const whole = (members: Record<string, unknown>) =>
      text({ "//": ["The rule."], surfaces: PARITY_SURFACES, gaps: [], answerChanges: [], ...members });
    const gaps = (...rows: unknown[]) => whole({ gaps: rows });
    const noHeldBy = Object.fromEntries(Object.entries(gapRow("labels")).filter(([member]) => member !== "heldBy"));

    expect(ledgerRefusal("{")).toStartWith(`${LEDGER} is not JSON: `);
    expect(ledgerRefusal("[]\n")).toBe(`${LEDGER}: the ledger is not a JSON object`);
    expect(ledgerRefusal(whole({ extra: 1 }))).toBe(`${LEDGER}: the ledger has the unknown member extra`);
    expect(ledgerRefusal(text({ "//": [], surfaces: {}, gaps: [] }))).toBe(
      `${LEDGER}: the ledger lacks the member answerChanges`,
    );
    expect(ledgerRefusal(whole({ "//": "The rule." }))).toBe(`${LEDGER}: // is not a list of strings`);
    expect(ledgerRefusal(whole({ surfaces: { labels: 1 } }))).toBe(`${LEDGER}: surfaces is not an object of sentences`);
    expect(ledgerRefusal(whole({ gaps: {} }))).toBe(`${LEDGER}: gaps is not a list of rows`);
    expect(ledgerRefusal(gaps(1))).toBe(`${LEDGER}: gaps row 0 is not an object`);
    expect(ledgerRefusal(gaps(gapRow("labels"), noHeldBy))).toBe(
      `${LEDGER}: gaps row 1 (alpha/labels) lacks the member heldBy`,
    );
    expect(ledgerRefusal(gaps(gapRow("labels", { colour: "green" })))).toBe(
      `${LEDGER}: gaps row 0 (alpha/labels) has the unknown member colour`,
    );
    expect(ledgerRefusal(gaps(gapRow("labels", { closedBy: 12 })))).toBe(
      `${LEDGER}: gaps row 0 (alpha/labels) has a closedBy that is neither a string nor null`,
    );
    expect(ledgerRefusal(gaps(gapRow("labels", { id: 1 })))).toBe(
      `${LEDGER}: gaps row 0 has an id that is not a string`,
    );
    expect(ledgerRefusal(gaps(gapRow("labels", { heldBy: { file: HELD_FILE } })))).toBe(
      `${LEDGER}: gaps row 0 (alpha/labels) has a heldBy that is neither null nor an object of exactly a string file and a string test`,
    );
    expect(ledgerRefusal(whole({ answerChanges: [answerRow("port", { why: null })] }))).toBe(
      `${LEDGER}: answerChanges row 0 (alpha/port) has a why that is not a string`,
    );
    expect(ledgerRefusal(whole({ answerChanges: [answerRow("port", { kind: "found" })] }))).toBe(
      `${LEDGER}: answerChanges row 0 (alpha/port) has the unknown member kind`,
    );
    const cause = (() => {
      try {
        measureFiles({ [LEDGER]: "{" }, {}, PACKAGED);
      } catch (error) {
        return (error as Error).cause;
      }
      return undefined;
    })();
    expect(cause).toBeInstanceOf(SyntaxError);
  });

  test("a gap that leaves the ledger without being closed, or a closed row that leaves it, is refused", () => {
    const both = measureLedger([gapRow("labels"), closedRow("colour")]).baseline;

    expect(compareWithBaseline(both, measureLedger([closedRow("colour")]).baseline)).toEqual([
      { kind: "better", message: `parity.openGaps: baseline 1, now 0, an improvement; ${REGENERATE}` },
      { kind: "worse", message: "parity.openGapIds: alpha/labels left the ledger without being closed" },
    ]);
    expect(compareWithBaseline(both, measureLedger([gapRow("labels")]).baseline)).toEqual([
      { kind: "worse", message: "parity.closedGapIds: alpha/colour is no longer a closed row of the ledger" },
    ]);
    // Reopening a closed row: the counter rises, the id is new to the open list and gone from the closed one.
    expect(
      compareWithBaseline(both, measureLedger([gapRow("labels"), gapRow("colour")]).baseline).map(
        (finding) => finding.kind,
      ),
    ).toEqual(["worse", "worse", "worse"]);
    // Without a ledger file the deleted rows are refused all the same.
    expect(compareWithBaseline(both, measureFiles({}, {}, PACKAGED).baseline)).toEqual([
      { kind: "better", message: `parity.openGaps: baseline 1, now 0, an improvement; ${REGENERATE}` },
      { kind: "worse", message: "parity.openGapIds: alpha/labels left the ledger without being closed" },
      { kind: "worse", message: "parity.closedGapIds: alpha/colour is no longer a closed row of the ledger" },
    ]);
  });

  test("a new found row is admitted only when nothing else changes, and a new switch row never", () => {
    const before = measureLedger([gapRow("labels")]).baseline;
    const found = measureLedger([gapRow("labels"), gapRow("icon", { kind: "found", foundIn: "#20" })]);

    expect(compareWithBaseline(before, found.baseline, found.parity.openRows)).toEqual([
      { kind: "admitted", message: `parity.openGaps: baseline 1, now 2, admitted for alpha/icon; ${REGENERATE}` },
      {
        kind: "admitted",
        message: `parity.openGapIds: alpha/icon is a new found gap the ledger admits; ${REGENERATE}`,
      },
    ]);
    // With no rows passed nothing is admitted.
    expect(compareWithBaseline(before, found.baseline).map((finding) => finding.kind)).toEqual(["worse", "worse"]);

    const withMore = measureLedger([gapRow("labels"), gapRow("icon", { kind: "found", foundIn: "#20" })], [], {
      "src/lib/x.ts": 'x = "postgres";\n',
    });
    expect(compareWithBaseline(before, withMore.baseline, withMore.parity.openRows)).toEqual([
      { kind: "worse", message: "coreHandwritten.filesNamingAnEngine: baseline 1, now 2; it may only fall" },
      { kind: "worse", message: "coreHandwritten.linesNamingAnEngine: baseline 1, now 2; it may only fall" },
      { kind: "worse", message: "parity.openGaps: baseline 1, now 2; it may only fall" },
      {
        kind: "worse",
        message: "parity.openGapIds: alpha/icon is a new open gap and the baseline does not list it",
      },
    ]);

    const switched = measureLedger([gapRow("labels")]);
    const empty = measureLedger([]).baseline;
    expect(compareWithBaseline(empty, switched.baseline, switched.parity.openRows)).toEqual([
      { kind: "worse", message: "parity.openGaps: baseline 0, now 1; it may only fall" },
      {
        kind: "worse",
        message: "parity.openGapIds: alpha/labels is a new open gap and the baseline does not list it",
      },
    ]);

    // A closed row reopened as a found one is not new, so it is never admitted.
    const closed = measureLedger([closedRow("labels")]).baseline;
    const reopened = measureLedger([gapRow("labels", { kind: "found", foundIn: "#20" })]);
    expect(
      compareWithBaseline(closed, reopened.baseline, reopened.parity.openRows).map((finding) => finding.kind),
    ).toEqual(["worse", "worse", "worse"]);
  });
});

describe("the command line", () => {
  /**
   * The bundled set of the command line's cases: alpha, and each engine the real exceptions name, since an exception
   * excepts only an engine's id.
   */
  const CLI_BUNDLED: readonly BundledManifest[] = [
    ...ALPHA,
    ...[...new Set(EXCEPTIONS.flatMap((entry) => entry.ids))].sort().map((id) => manifest(id, [{ id }])),
  ];
  function fakeIo(files: Files, committed: string | null) {
    const out = { written: [] as string[], log: [] as string[], error: [] as string[] };
    const io: Io = {
      list: () => Object.keys(files),
      read: tree(files).read,
      bundled: () => CLI_BUNDLED,
      readBaseline: () => committed,
      writeBaseline: (text) => out.written.push(text),
      log: (line) => out.log.push(line),
      error: (line) => out.error.push(line),
    };
    return { io, out };
  }
  const SDK_ONLY: Files = { "packages/provider-sdk/src/index.ts": "" };
  /** Every real exception's line planted in its file, and every real path exception's file. */
  function withExceptionLines(): Files {
    const files: Files = { ...SDK_ONLY };
    for (const entry of EXCEPTIONS) files[entry.file] = `${files[entry.file] ?? ""}${entry.line}\n`;
    for (const entry of PATH_EXCEPTIONS) files[entry.file] = files[entry.file] ?? "";
    return files;
  }
  /** The test file a closed planted row is held by. */
  const PACKAGED_CLI: Files = { [HELD_FILE]: `test("${HELD_TITLE}", () => {});\n` };
  const measureForCli = (files: Files) => measure(tree(files, CLI_BUNDLED), REAL_LISTS);

  test("--write writes the measured baseline", () => {
    const files = withExceptionLines();
    const first = fakeIo(files, null);

    expect(main(["--write"], first.io)).toBe(0);
    expect(first.out.written).toEqual([renderBaseline(measureForCli(files).baseline)]);
    expect(first.out.log).toEqual([`Wrote ${BASELINE_FILE}`]);

    const better = { ...files, "src/lib/db/providers/gone.ts": "" };
    const second = fakeIo(files, renderBaseline(measureForCli(better).baseline));

    expect(main(["--write"], second.io)).toBe(0);
    expect(second.out.written).toEqual(first.out.written);
  });

  test("--write refuses a measurement worse than the committed baseline and writes nothing", () => {
    const files = withExceptionLines();
    const worse = { ...files, "src/lib/db/providers/new.ts": "" };
    const { io, out } = fakeIo(worse, renderBaseline(measureForCli(files).baseline));

    expect(main(["--write"], io)).toBe(1);
    expect(out.written).toEqual([]);
    expect(out.error).toEqual([
      "legacyProviders.files: baseline 0, now 1; it may only fall",
      "The baseline is not rewritten: --write never raises a counter.",
    ]);
    for (const line of out.error) expect(line).not.toContain("isolation:baseline");
  });

  test("--write refuses an unclassified packages/ directory and writes nothing", () => {
    const files = { ...withExceptionLines(), "packages/registry/package.json": "{}\n" };
    const { io, out } = fakeIo(files, null);

    expect(main(["--write"], io)).toBe(1);
    expect(out.written).toEqual([]);
    expect(out.error).toEqual([
      "packages/registry/ is neither a frozen copy (packages/provider-<name>) nor the grant register, so no counter counts it",
      "The baseline is not rewritten: classify each packages/ directory above.",
    ]);
  });

  test("--write refuses a stale exception and writes nothing", () => {
    const { io, out } = fakeIo(SDK_ONLY, null);

    expect(main(["--write"], io)).toBe(1);
    expect(out.written).toEqual([]);
    expect(out.error.length).toBe(EXCEPTIONS.length + PATH_EXCEPTIONS.length + 1);
    expect(out.error.at(-1)).toBe("The baseline is not rewritten: remove or correct each stale entry above.");
  });

  test("--write refuses a rise of a fork gate and takes its fall", () => {
    const without = withExceptionLines();
    const withFork = { ...without, "src/lib/fork.ts": "if (record.offers.legacyProvider) return;\n" };

    const rise = fakeIo(withFork, renderBaseline(measureForCli(without).baseline));
    expect(main(["--write"], rise.io)).toBe(1);
    expect(rise.out.written).toEqual([]);
    expect(rise.out.error).toEqual([
      "legacyForks.offersLegacyProvider: baseline 0, now 1; it may only fall",
      "The baseline is not rewritten: --write never raises a counter.",
    ]);

    const fall = fakeIo(without, renderBaseline(measureForCli(withFork).baseline));
    expect(main(["--write"], fall.io)).toBe(0);
    expect(fall.out.error).toEqual([]);
    expect(fall.out.written).toEqual([renderBaseline(measureForCli(without).baseline)]);
  });

  test("with no argument it prints every counter; any other argument prints the usage", () => {
    const { io, out } = fakeIo({ ...BASE }, null);

    expect(main([], io)).toBe(0);
    const names = out.log.map((line) => line.split(" ")[1]);
    expect(names).toEqual([
      ...GATE_COUNTERS,
      ...REPORT_COUNTERS,
      "grantRegister.engineIdsNamed",
      "legacyForks.offersLegacyProvider.files",
      "legacyForks.legacyProviderType.files",
      "legacyForks.legacyConnection.files",
      "legacyForks.providerForm.files",
    ]);
    for (const line of out.log) expect(line.split(" ").length).toBe(3);
    expect(out.log[0]).toBe("gate coreHandwritten.distinctEngineIds 1");
    const registerIds = (log: readonly string[]) =>
      log.find((line) => line.startsWith("report grantRegister.engineIdsNamed "));
    expect(registerIds(out.log)).toBe("report grantRegister.engineIdsNamed []");

    const listed = fakeIo({ ...BASE, ...register([legacyRow("postgres"), legacyRow("alpha")]) }, null);
    expect(main([], listed.io)).toBe(0);
    expect(registerIds(listed.out.log)).toBe('report grantRegister.engineIdsNamed ["alpha","postgres"]');

    for (const argv of [["--check"], ["--write", "x"], ["x"], ["--parity", "x"], ["--write", "--parity"]]) {
      const usage = fakeIo({ ...BASE }, null);
      expect(main(argv, usage.io)).toBe(2);
      expect(usage.out.error).toEqual(["Usage: bun scripts/isolation-ratchet.ts [--write | --parity]"]);
    }
  });

  test("--write takes in a rise of parity.openGaps the ledger admits, and refuses a ledger with a refused row, writing nothing", () => {
    const files = { ...withExceptionLines(), ...PACKAGED_CLI, ...ledger([gapRow("labels")]) };
    const found = { ...files, ...ledger([gapRow("labels"), gapRow("icon", { kind: "found", foundIn: "#20" })]) };
    const admitted = fakeIo(found, renderBaseline(measureForCli(files).baseline));

    expect(main(["--write"], admitted.io)).toBe(0);
    expect(admitted.out.error).toEqual([]);
    expect(admitted.out.written).toEqual([renderBaseline(measureForCli(found).baseline)]);
    expect(JSON.parse(admitted.out.written[0] as string).counters["parity.openGaps"]).toBe(2);

    const refused = { ...files, ...ledger([gapRow("labels"), gapRow("weight")]) };
    const rejected = fakeIo(refused, renderBaseline(measureForCli(files).baseline));
    expect(main(["--write"], rejected.io)).toBe(1);
    expect(rejected.out.written).toEqual([]);
    expect(rejected.out.error).toEqual([
      `${LEDGER}: gap alpha/weight names the surface weight, which the ledger's surfaces do not list`,
      "The baseline is not rewritten: correct each refused ledger row above.",
    ]);
  });

  test("--parity lists the open rows grouped by closing item, and refuses a ledger with a refused row", () => {
    const files = {
      ...BASE,
      ...PACKAGED_CLI,
      ...ledger([
        gapRow("labels", { closingItem: "m1-02 (#14)" }),
        closedRow("colour"),
        gapRow("icon", { kind: "found", foundIn: "#20" }),
      ]),
    };
    const listed = fakeIo(files, null);

    expect(main(["--parity"], listed.io)).toBe(0);
    expect(listed.out.error).toEqual([]);
    expect(listed.out.log).toEqual([
      "parity open gaps 2",
      "closing m1-01 (#11): 1",
      "  alpha/icon found, opened by #10",
      "closing m1-02 (#14): 1",
      "  alpha/labels switch, opened by #10",
    ]);

    const refused = fakeIo({ ...files, ...ledger([gapRow("weight")]) }, null);
    expect(main(["--parity"], refused.io)).toBe(1);
    expect(refused.out.log).toEqual([]);
    expect(refused.out.error).toEqual([
      `${LEDGER}: gap alpha/weight names the surface weight, which the ledger's surfaces do not list`,
    ]);
  });

  test("package.json runs the script with --write as isolation:baseline", () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };

    expect(pkg.scripts["isolation:baseline"]).toBe("bun scripts/isolation-ratchet.ts --write");
  });

  test("the required CI job prints the counters", () => {
    const ci = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const start = ci.indexOf("\n  lint-and-build:\n");
    const end = ci.indexOf("\n  test:\n", start);
    const job = ci.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(job).toContain("name: Lint, Typecheck and Build");
    expect(job).toMatch(
      /\n {6}- name: Isolation ratchet counters \(report only\)\n(?: {8}#.*\n)* {8}run: bun scripts\/isolation-ratchet\.ts\n/,
    );
  });

  test("the real io reads a missing baseline as null, writes the baseline file, and rethrows other read errors", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "isolation-ratchet-"));
    try {
      const file = path.join(dir, "baseline.json");
      const io = realIo(ROOT, file);

      expect(io.readBaseline()).toBeNull();
      io.writeBaseline("{}\n");
      expect(io.readBaseline()).toBe("{}\n");
      expect(readFileSync(file, "utf8")).toBe("{}\n");
      expect(() => realIo(ROOT, dir).readBaseline()).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the working tree", () => {
  test("the working tree holds no more provider knowledge in core than the committed baseline, and the baseline is exact", () => {
    const io = realIo(ROOT, path.join(ROOT, BASELINE_FILE));
    const measured = measure({ files: io.list(), read: io.read, bundled: io.bundled() }, REAL_LISTS);
    const committedText = io.readBaseline();
    if (committedText === null) throw new Error(`${BASELINE_FILE} is missing; ${REGENERATE}`);
    const committed = parseBaseline(committedText);

    for (const name of GATE_COUNTERS) {
      console.log(
        `gate ${name}: ${measured.baseline.counters[name]} (baseline ${committed.counters[name]}, only falls)`,
      );
    }
    for (const name of REPORT_COUNTERS) console.log(`report ${name}: ${measured.report[name]}`);
    console.log(
      `report grantRegister.engineIdsNamed: ${JSON.stringify(measured.reportIds["grantRegister.engineIdsNamed"])}`,
    );

    expect(measured.stale).toEqual([]);
    expect(measured.unclassified).toEqual([]);
    expect(compareWithBaseline(committed, measured.baseline)).toEqual([]);
    expect(committedText === renderBaseline(measured.baseline) ? "exact" : `not exact: ${REGENERATE}`).toBe("exact");
  }, 10_000);

  test("hand-written core names no engine id outside the reviewed exceptions, and no core file carries one in its path outside the reviewed path exceptions", () => {
    const io = realIo(ROOT, path.join(ROOT, BASELINE_FILE));
    const measured = measure({ files: io.list(), read: io.read, bundled: io.bundled() }, REAL_LISTS);

    // The floor, held here and not only by the baseline, which a write in review may raise.
    expect({
      lines: measured.baseline.counters["coreHandwritten.linesNamingAnEngine"],
      files: measured.baseline.counters["coreHandwritten.filesNamingAnEngine"],
      ids: measured.baseline.counters["coreHandwritten.distinctEngineIds"],
      paths: measured.baseline.counters["coreSource.filesWithEngineInPath"],
    }).toEqual({ lines: 0, files: 0, ids: 0, paths: 0 });
  }, 10_000);

  test("the committed ledger's rows each name a bundled engine", () => {
    const io = realIo(ROOT, path.join(ROOT, BASELINE_FILE));
    const measured = measure({ files: io.list(), read: io.read, bundled: io.bundled() }, REAL_LISTS);
    const committed = JSON.parse(io.read(LEDGER)) as {
      gaps: { id: string; engine: string; state: string }[];
      answerChanges: { engine: string }[];
    };
    const packaged = shippedEngineIds(ROOT);

    expect(measured.parity.refusals).toEqual([]);
    expect(committed.gaps.length).toBeGreaterThan(0);
    for (const row of [...committed.gaps, ...committed.answerChanges]) {
      expect({ engine: row.engine, packaged: packaged.includes(row.engine) }).toEqual({
        engine: row.engine,
        packaged: true,
      });
    }
    const open = committed.gaps.filter((row) => row.state === "open").map((row) => row.id);
    expect(measured.baseline.counters["parity.openGaps"]).toBe(open.length);
    expect(measured.baseline.ids["parity.openGapIds"]).toEqual([...open].sort());
  }, 10_000);

  test("every generated and statement language module of the working tree but the non-engine ones is counted by exactly one line gate", () => {
    const io = realIo(ROOT, path.join(ROOT, BASELINE_FILE));
    const files = io.list();
    const measured = measure({ files, read: io.read, bundled: io.bundled() }, REAL_LISTS);
    const coreGenerated = (file: string) =>
      ["src/", "bin/", "scripts/", "vscode-extension/src/"].some((root) => file.startsWith(root)) &&
      /\.(c|m)?(t|j)sx?$/.test(file) &&
      !file.startsWith("src/lib/db/providers/") &&
      !NON_ENGINE_GENERATED.includes(file) &&
      path.posix.basename(file).includes(".generated.");
    const statementLanguage = (file: string) =>
      file.startsWith("src/lib/languages/") ||
      /^src\/lib\/agent\/languages\/[^/]+\/./.test(file) ||
      /^src\/lib\/db\/operations\/[^/]+-admission\.ts$/.test(file);
    const expected = files.filter((file) => coreGenerated(file) || statementLanguage(file)).sort();
    const counted = LINE_GATES.flatMap((name) => measured.lineGateFiles[name]);

    expect(counted.length).toBe(new Set(counted).size);
    expect([...counted].sort()).toEqual(expected);
    for (const name of LINE_GATES) {
      const lines = measured.lineGateFiles[name].reduce((sum, file) => {
        const text = io.read(file);
        return sum + (text.match(/\n/g)?.length ?? 0) + (text !== "" && !text.endsWith("\n") ? 1 : 0);
      }, 0);
      expect({ name, lines }).toEqual({ name, lines: measured.baseline.counters[name] });
    }
  }, 10_000);

  test("the working tree's fork gates count only hand-written core files, each count the sum of its listed files, and the baseline records each count", () => {
    const io = realIo(ROOT, path.join(ROOT, BASELINE_FILE));
    const measured = measure({ files: io.list(), read: io.read, bundled: io.bundled() }, REAL_LISTS);
    const committedText = io.readBaseline();
    if (committedText === null) throw new Error(`${BASELINE_FILE} is missing; ${REGENERATE}`);
    const committed = parseBaseline(committedText);
    const handwrittenCore = (file: string) =>
      ["src/", "bin/", "scripts/", "vscode-extension/src/"].some((root) => file.startsWith(root)) &&
      /\.(c|m)?(t|j)sx?$/.test(file) &&
      !file.startsWith("src/lib/db/providers/") &&
      file !== "scripts/isolation-ratchet.ts" &&
      !path.posix.basename(file).includes(".generated.");

    for (const name of FORK_COUNTERS) {
      const files = measured.legacyForkFiles[name];
      const count = measured.baseline.counters[name];
      console.log(`gate ${name}: ${count} (baseline ${committed.counters[name]}) ${JSON.stringify(files)}`);

      expect({ name, sum: Object.values(files).reduce((sum, lines) => sum + lines, 0) }).toEqual({ name, sum: count });
      expect({ name, outsideCore: Object.keys(files).filter((file) => !handwrittenCore(file)) }).toEqual({
        name,
        outsideCore: [],
      });
      expect({ name, recorded: committed.counters[name] }).toEqual({ name, recorded: count });
    }
  }, 60_000);
});
