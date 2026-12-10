/**
 * The isolation ratchet: counters of provider knowledge in core that may only fall, and of engines in packages that
 * may only rise, held to the committed baseline `tests/unit/isolation-ratchet.baseline.json`.
 *
 * `scripts/isolation-ratchet.ts` defines every counter and is a pure function over a file list and a reader, so most
 * cases here plant a small tree in memory; the last describe block measures the working tree and prints every counter,
 * report-only ones included.
 * The parity ledger `tests/unit/isolation-parity-ledger.json` (#2777) is read through the same tree: the planted cases
 * plant a ledger beside a planted provider package, and the working tree's ledger is validated and counted by
 * `parity.openGaps`.
 * The legacy-or-package forks (#2671) are four gate counters under `legacyForks.*` that only fall, held to the baseline
 * like every other gate counter.
 * The single-consumer contract members (#2778) are read from a planted manifest schema; a planted tree holding the
 * schema also holds the eight language machinery modules, since the language machinery report refuses a tree holding
 * some of its nine files but not all (`contractTree`).
 * The stamped required members (#3247), with the reviewed `STAMPED_MEMBERS` and `NEVER_CONVERTED_SEGMENTS` lists, are
 * read from the same planted schema; the planted lists default to empty, as the pending list does.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  BASELINE_FILE,
  type Baseline,
  compareWithBaseline,
  EXCEPTIONS,
  type Exception,
  GATE_COUNTERS,
  GRANT_REGISTER_DIRECTORY,
  GRANT_REGISTER_FILE,
  type Io,
  LANGUAGE_MACHINERY_MODULES,
  LANGUAGE_SCHEMA_FILE,
  LINE_GATES,
  main,
  type Measurement,
  measure,
  NEVER_CONVERTED_SEGMENTS,
  type NeverConvertedSegment,
  NON_ENGINE_GENERATED,
  NON_ENGINE_PACKAGES,
  type NonEnginePackage,
  PARITY_LEDGER_FILE,
  PATH_EXCEPTIONS,
  type PathException,
  parseBaseline,
  REGENERATE_SENTENCE,
  REPORT_COUNTERS,
  realIo,
  renderBaseline,
  SECOND_CONSUMER_PENDING,
  SMALLEST_MANIFEST_FILE,
  STAMPED_MEMBERS,
  type SecondConsumerPending,
  type StampedMember,
} from "../../scripts/isolation-ratchet";
import { INWARD_IMPORTS } from "./lib/db/provider-imports/inward-allowlist";

const ROOT = path.resolve(import.meta.dir, "../..");
const REGENERATE = "run bun run isolation:baseline and commit the result";

type Files = Record<string, string>;

/** Two declared engines, one hand-written core file naming one of them, and the SDK package. */
const BASE: Files = {
  "src/lib/db/engine-declarations/alpha.json": "{}\n",
  "src/lib/db/engine-declarations/postgres.json": "{}\n",
  "src/lib/core.ts": 'export const DEFAULT = "postgres";\n',
  "packages/provider-sdk/src/index.ts": "export {};\n",
};

interface Lists {
  readonly inward?: readonly { readonly modules: readonly string[] }[];
  readonly exceptions?: readonly Exception[];
  readonly nonEnginePackages?: readonly NonEnginePackage[];
  readonly pathExceptions?: readonly PathException[];
  readonly secondConsumerPending?: readonly SecondConsumerPending[];
  readonly stampedMembers?: readonly StampedMember[];
  readonly neverConvertedSegments?: readonly NeverConvertedSegment[];
}

function tree(files: Files) {
  return {
    files: Object.keys(files),
    read: (file: string) => {
      const text = files[file];
      if (text === undefined) throw new Error(`fixture has no file ${file}`);
      return text;
    },
  };
}

function measureFiles(extra: Files, lists: Lists = {}, base: Files = BASE): Measurement {
  return measure(tree({ ...base, ...extra }), {
    inward: lists.inward ?? [],
    exceptions: lists.exceptions ?? [],
    nonEnginePackages: lists.nonEnginePackages ?? NON_ENGINE_PACKAGES,
    pathExceptions: lists.pathExceptions ?? [],
    secondConsumerPending: lists.secondConsumerPending ?? [],
    stampedMembers: lists.stampedMembers ?? [],
    neverConvertedSegments: lists.neverConvertedSegments ?? [],
  });
}

function gate(extra: Files, lists: Lists = {}, base: Files = BASE): Baseline["counters"] {
  return measureFiles(extra, lists, base).baseline.counters;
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

/** The base tree with alpha served by a provider package and the test file a closed row is held by. */
const PACKAGED: Files = {
  ...BASE,
  ...manifest("alpha", [{ id: "alpha" }]),
  "packages/provider-alpha/src/index.ts": "export {};\n",
  [HELD_FILE]: `test("${HELD_TITLE}", () => {});\n`,
};

/** The packaged tree holding a ledger of `gaps` and `answerChanges`, measured. */
function measureLedger(gaps: readonly unknown[], answerChanges: readonly unknown[] = [], extra: Files = {}) {
  return measureFiles({ ...ledger(gaps, answerChanges), ...extra }, {}, PACKAGED);
}

/** The message measure refuses a ledger file holding `text` with. */
function ledgerRefusal(text: string): string {
  try {
    measureFiles({ [LEDGER]: text }, {}, PACKAGED);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("measure accepted the ledger");
}

/**
 * A planted manifest schema for the contract member walk: the root's `engines` lists planted engine declarations, whose
 * `connection.fields` hold names of the planted `fieldName` enum, whose `objects` and `objects.keyScan` are optional,
 * and whose `grants` is the planted `engineGrant` form with two optional reasons; the root's optional `calls` holds an
 * optional `sessions`. It also holds `$defs.engineDeclaration.properties.statementLanguageData`, which the language
 * machinery report requires of a schema. Its `$id` is what the walk compiles a `oneOf` or `anyOf` branch and each
 * schema at a required member under. Its `engines` refuses an empty list by `minItems: 1`, as the real schema's does,
 * since a required list admitting an empty one is itself a counted member.
 */
const CONTRACT_SCHEMA = {
  $id: "urn:test:provider-manifest",
  type: "object",
  properties: {
    engines: { type: "array", items: { $ref: "#/$defs/engineDeclaration" }, minItems: 1 },
    calls: { type: "object", properties: { sessions: { type: "boolean" } } },
  },
  required: ["engines"],
  $defs: {
    engineDeclaration: {
      type: "object",
      properties: {
        id: { type: "string" },
        connection: {
          type: "object",
          properties: { fields: { type: "array", items: { $ref: "#/$defs/fieldName" } } },
          required: ["fields"],
        },
        objects: { type: "object", properties: { keyScan: { type: "string" } } },
        grants: { $ref: "#/$defs/engineGrant" },
        statementLanguageData: { type: "null" },
      },
      required: ["id", "connection", "statementLanguageData"],
    },
    fieldName: { type: "string", enum: ["host", "region", "zone"] },
    engineGrant: {
      type: "object",
      properties: {
        grants: { type: "object" },
        reasons: { type: "object", properties: { x: { type: "string" }, y: { type: "string" } } },
      },
      required: ["grants"],
    },
  },
};

/** The contract reading's single-consumer gate and its member list. */
const SINGLE = "contract.singleConsumerMembers";
const SINGLE_NAMES = "contract.singleConsumerMemberNames";

/** An engine declaration's members: its connection fields and any other member, `objects` stated empty by default. */
function engineMembers(fields: readonly string[], members: Record<string, unknown> = {}): Record<string, unknown> {
  return { connection: { fields }, objects: {}, ...members };
}

/** The legacy engine declaration file of `id`. */
function declaration(id: string, fields: readonly string[], members: Record<string, unknown> = {}): Files {
  return { [`src/lib/db/engine-declarations/${id}.json`]: `${JSON.stringify(engineMembers(fields, members))}\n` };
}

/** The provider package `id`'s manifest, serving `engines` and holding `members` at its root. */
function manifest(id: string, engines: readonly unknown[], members: Record<string, unknown> = {}): Files {
  return { [`packages/provider-${id}/libredb-provider.json`]: `${JSON.stringify({ engines, ...members })}\n` };
}

/** An engine of a package manifest. */
function packagedEngine(id: string, fields: readonly string[], members: Record<string, unknown> = {}) {
  return { id, ...engineMembers(fields, members) };
}

/**
 * A tree for the contract reading: the SDK package, the eight language machinery modules and `schema` (a tree holding
 * the schema must hold every machinery module, or the language machinery report refuses it), and `extra`.
 */
function contractTree(extra: Files, schema: unknown = CONTRACT_SCHEMA): Files {
  return {
    "packages/provider-sdk/src/index.ts": "export {};\n",
    ...Object.fromEntries(LANGUAGE_MACHINERY_MODULES.map((file) => [file, ""])),
    [LANGUAGE_SCHEMA_FILE]: `${JSON.stringify(schema, null, 2)}\n`,
    ...extra,
  };
}

/** The contract tree of `extra`, measured with `pending` as the pending list. */
function measureContract(extra: Files, pending: readonly SecondConsumerPending[] = []): Measurement {
  return measureFiles({}, { secondConsumerPending: pending }, contractTree(extra));
}

/** The message measure refuses the contract tree of `extra` (and `schema`) with. */
function contractRefusal(extra: Files, schema: unknown = CONTRACT_SCHEMA): string {
  try {
    measureFiles({}, {}, contractTree(extra, schema));
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("measure accepted the contract tree");
}

/**
 * The planted schema with `properties` added to the engine declaration, `required` added to its required members,
 * and `definitions` added to its `$defs`: `fn` names a function, `form` is a form of its own, neither with a `kind`.
 */
const withEngineMembers = (
  properties: Record<string, unknown>,
  required: readonly string[] = [],
  definitions: Record<string, unknown> = {},
) => ({
  ...CONTRACT_SCHEMA,
  $defs: {
    ...CONTRACT_SCHEMA.$defs,
    fn: {
      type: "object",
      properties: { functionName: { type: "string" } },
      required: ["functionName"],
      additionalProperties: false,
    },
    form: {
      type: "object",
      properties: { columns: { type: "integer" } },
      required: ["columns"],
      additionalProperties: false,
    },
    ...definitions,
    engineDeclaration: {
      ...CONTRACT_SCHEMA.$defs.engineDeclaration,
      properties: { ...CONTRACT_SCHEMA.$defs.engineDeclaration.properties, ...properties },
      required: [...CONTRACT_SCHEMA.$defs.engineDeclaration.required, ...required],
    },
  },
});
/** A required `slot` that is a function or a form, the shape of a migration DDL slot. */
const SLOT_SCHEMA = withEngineMembers({ slot: { oneOf: [{ $ref: "#/$defs/fn" }, { $ref: "#/$defs/form" }] } }, [
  "slot",
]);
const FN = { functionName: "writeIt" };
const FORM = { columns: 2 };
/** The committed lists, as the command line and the working tree tests measure with them. */
const REAL_LISTS = {
  inward: INWARD_IMPORTS,
  exceptions: EXCEPTIONS,
  nonEnginePackages: NON_ENGINE_PACKAGES,
  pathExceptions: PATH_EXCEPTIONS,
  secondConsumerPending: SECOND_CONSUMER_PENDING,
  stampedMembers: STAMPED_MEMBERS,
  neverConvertedSegments: NEVER_CONVERTED_SEGMENTS,
};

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
    // The planted package file is measured with its package's manifest, the one source of a package's engines.
    const served = manifest("alpha", [{ id: "alpha" }]);
    for (const file of ignored) {
      expect({ file, files: gate({ ...served, [file]: line })["coreHandwritten.filesNamingAnEngine"] }).toEqual({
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

describe("engine ids and packages", () => {
  test("an engine id survives its move into packages", () => {
    const moved: Files = {
      ...BASE,
      ...manifest("alpha", [{ id: "alpha" }]),
      "packages/provider-alpha/src/index.ts": "export {};\n",
    };
    delete moved["src/lib/db/engine-declarations/alpha.json"];
    const measured = measure(tree({ ...moved, "src/lib/k.ts": 'x = "alpha";\n' }), {
      inward: [],
      exceptions: [],
      nonEnginePackages: NON_ENGINE_PACKAGES,
      pathExceptions: [],
      secondConsumerPending: [],
      stampedMembers: [],
      neverConvertedSegments: [],
    });

    expect(measured.baseline.counters.enginesInPackages).toBe(1);
    expect(measured.baseline.ids["enginesInPackages.ids"]).toEqual(["alpha"]);
    expect(measured.baseline.ids["coreHandwritten.engineIdsNamed"]).toEqual(["alpha", "postgres"]);
    expect(measured.report.engineIds).toBe(2);
  });

  /** The base tree with no declaration of beta and `packages/provider-alpha` declaring alpha and beta. */
  const PAIR: Files = {
    ...BASE,
    ...manifest("alpha", [{ id: "alpha" }, { id: "beta" }]),
    "packages/provider-alpha/src/index.ts": "export {};\n",
  };

  test("a package declaring two engines counts two in enginesInPackages", () => {
    const measured = measureFiles({}, {}, PAIR).baseline;

    expect(measured.counters.enginesInPackages).toBe(2);
    expect(measured.ids["enginesInPackages.ids"]).toEqual(["alpha", "beta"]);
  });

  test("a packaged engine id without a declaration is still named", () => {
    const measured = measureFiles({ "src/lib/k.ts": 'x = "beta";\n' }, {}, PAIR).baseline;

    expect(measured.counters["coreHandwritten.linesNamingAnEngine"]).toBe(2);
    expect(measured.ids["coreHandwritten.engineIdsNamed"]).toEqual(["beta", "postgres"]);
  });

  test("a ledger row may name the second engine of a package, and its switch row is admitted when the engine is new", () => {
    const row = gapRow("labels", { id: "beta/labels", engine: "beta" });
    const before = measureFiles(
      ledger([]),
      {},
      { ...BASE, ...manifest("alpha", [{ id: "alpha" }]), "packages/provider-alpha/src/index.ts": "" },
    );
    const after = measureFiles(ledger([row]), {}, PAIR);

    expect(after.parity.refusals).toEqual([]);
    expect(compareWithBaseline(before.baseline, after.baseline, after.parity.openRows)).toContainEqual({
      kind: "admitted",
      message: `parity.openGapIds: beta/labels is a new switch gap the ledger admits; ${REGENERATE}`,
    });
  });

  test("an engine package with no manifest is refused in a tree without the schema", () => {
    expect(() => measureFiles({ "packages/provider-gamma/src/index.ts": "" })).toThrow(
      "packages/provider-gamma/ holds no libredb-provider.json, so the engines it serves cannot be read",
    );
  });

  test("the SDK package is not an engine", () => {
    const measured = measureFiles({ "src/lib/s.ts": 'x = "sdk";\n' });

    expect(measured.baseline.counters.enginesInPackages).toBe(0);
    expect(measured.baseline.counters["coreHandwritten.filesNamingAnEngine"]).toBe(1);
    expect(measured.report.engineIds).toBe(2);
    expect(NON_ENGINE_PACKAGES.map((entry) => entry.directory)).toEqual(["provider-sdk"]);
  });

  test("a non-engine package entry that names no directory is refused", () => {
    const measured = measureFiles(
      {},
      { nonEnginePackages: [...NON_ENGINE_PACKAGES, { directory: "provider-kit", reason: "a kit" }] },
    );

    expect(measured.stale).toEqual(["NON_ENGINE_PACKAGES: provider-kit names no directory under packages/"]);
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
    // The planted package file is measured with its package's manifest, the one source of a package's engines.
    const served = manifest("alpha", [{ id: "alpha" }]);
    const files = { ...served, ...Object.fromEntries([...counted, ...ignored].map((file) => [file, ""])) };

    expect(measureFiles({}).baseline.counters["coreSource.filesWithEngineInPath"]).toBe(0);
    expect(measureFiles(files).baseline.counters["coreSource.filesWithEngineInPath"]).toBe(counted.length);
    expect(measureFiles(files).baseline.ids["coreSource.filesWithEngineInPathList"]).toEqual([...counted].sort());
    for (const file of ignored) {
      expect({
        file,
        files: measureFiles({ ...served, [file]: "" }).baseline.counters["coreSource.filesWithEngineInPath"],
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

    expect(GATE_COUNTERS).toContainEqual({ name: GATE, direction: "falls" });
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

  test("a new single-consumer member or a new file with an engine in its path is refused by name at an unchanged count", () => {
    const before = measureContract({
      "src/lib/explain/alpha-x.ts": "",
      ...declaration("alpha", ["host", "region"]),
      ...declaration("gamma", ["host"]),
    });
    const after = measureContract({
      "src/lib/explain/alpha-y.ts": "",
      ...declaration("alpha", ["host", "zone"]),
      ...declaration("gamma", ["host"]),
    });

    expect(after.baseline.counters["coreSource.filesWithEngineInPath"]).toBe(1);
    expect(after.baseline.counters[SINGLE]).toBe(1);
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
      {
        kind: "worse",
        message: `${SINGLE_NAMES}: engines[].connection.fields=zone is a contract member only one shipped engine or package states, and the baseline does not list it`,
      },
      {
        kind: "better",
        message: `${SINGLE_NAMES}: engines[].connection.fields=region is no longer a single-consumer member; ${REGENERATE}`,
      },
    ]);
  });
});

describe("single-consumer contract members", () => {
  test("a connection field name or an optional manifest member stated by exactly one shipped engine is a single-consumer member, unless a pending entry names the legacy engines that will state it", () => {
    expect(GATE_COUNTERS).toContainEqual({ name: SINGLE, direction: "falls" });
    const engines: Files = {
      ...declaration("alpha", ["host", "region"], { objects: { keyScan: null } }),
      ...declaration("gamma", ["host"]),
      ...manifest("beta", [packagedEngine("beta", ["host", "zone"], { objects: { keyScan: "offered" } })]),
    };
    const measured = measureContract(engines);

    // region (alpha), zone (beta) and the key scan beta states; host has three consumers, and a null states nothing.
    expect(measured.singleConsumers).toEqual({
      "engines[].connection.fields=region": "alpha",
      "engines[].connection.fields=zone": "beta",
      "engines[].objects.keyScan": "beta",
    });
    expect(measured.baseline.counters[SINGLE]).toBe(3);
    expect(measured.baseline.ids[SINGLE_NAMES]).toEqual([
      "engines[].connection.fields=region",
      "engines[].connection.fields=zone",
      "engines[].objects.keyScan",
    ]);
    expect(measured.pendingConsumers).toEqual({});
    expect(measured.stale).toEqual([]);

    // A pending entry naming the legacy engine gamma excuses the key scan, and says which engine states it now.
    const pending: SecondConsumerPending = {
      member: "engines[].objects.keyScan",
      engines: ["gamma"],
      reason: "gamma's legacy provider holds a key scan",
    };
    const excused = measureContract(engines, [pending]);
    expect(excused.stale).toEqual([]);
    expect(excused.baseline.counters[SINGLE]).toBe(2);
    expect(excused.baseline.ids[SINGLE_NAMES]).not.toContain("engines[].objects.keyScan");
    expect(excused.pendingConsumers).toEqual({ "engines[].objects.keyScan": "beta" });

    // A refusing value still states the member, and a name two engines state is no single.
    const both = measureContract({
      ...engines,
      ...declaration("alpha", ["host", "region", "zone"], { objects: { keyScan: "not-offered" } }),
    });
    expect(both.singleConsumers).toEqual({ "engines[].connection.fields=region": "alpha" });

    // A tree without the manifest schema reads no contract member.
    expect(measureFiles(engines).baseline.counters[SINGLE]).toBe(0);
  });

  test("an engine-level member both engines of one package state has two consumers", () => {
    const measured = measureContract({
      ...declaration("gamma", ["host"]),
      ...manifest("alpha", [packagedEngine("alpha", ["host", "zone"]), packagedEngine("beta", ["host", "zone"])]),
    });

    expect(measured.singleConsumers).toEqual({});
    expect(measured.baseline.counters[SINGLE]).toBe(0);
  });

  test("a package-level member counts packages, and a legacy engine's grants are its register row", () => {
    const measured = measureContract({
      ...declaration("alpha", ["host"]),
      ...declaration("gamma", ["host"]),
      ...register([
        { ...legacyRow("alpha"), reasons: { x: "alpha's review note" } },
        { ...legacyRow("gamma"), reasons: { y: "gamma's review note" } },
      ]),
      ...manifest(
        "beta",
        [packagedEngine("beta", ["host"], { grants: { grants: {}, reasons: { x: "beta's note" } } })],
        {
          calls: {},
        },
      ),
      // One package serving two engines states calls.sessions once.
      ...manifest("delta", [packagedEngine("delta", ["host"]), packagedEngine("epsilon", ["host"])], {
        calls: { sessions: true },
      }),
    });

    // reasons.x has two consumers, alpha's register row and beta's manifest; reasons.y one, gamma's register row.
    expect(measured.singleConsumers).toEqual({
      "calls.sessions": "delta",
      "engines[].grants.reasons.y": "gamma",
    });
    expect(measured.baseline.counters[SINGLE]).toBe(2);
  });

  test("a SECOND_CONSUMER_PENDING entry naming a moved engine that does not state the member, an id that is no shipped engine, or a member that is not single is stale", () => {
    const engines: Files = {
      ...declaration("alpha", ["host", "region"], { objects: { keyScan: "offered" } }),
      ...declaration("gamma", ["host"]),
      ...manifest("beta", [packagedEngine("beta", ["host", "zone"])]),
    };
    const entry = (member: string, named: readonly string[]): SecondConsumerPending => ({
      member,
      engines: named,
      reason: "a reviewed claim",
    });

    // The spec's case: beta has moved into a package and does not state the key scan, and the reason cites no issue.
    expect(measureContract(engines, [entry("engines[].objects.keyScan", ["gamma", "beta"])]).stale).toEqual([
      "SECOND_CONSUMER_PENDING: engines[].objects.keyScan names beta, which a provider package serves and which does not state it, and its reason cites no issue as #<number> for beta's statement of it",
    ]);
    // A moved engine that states the member is its consumer, no second one to wait for.
    expect(measureContract(engines, [entry("engines[].connection.fields=zone", ["beta"])]).stale).toEqual([
      "SECOND_CONSUMER_PENDING: engines[].connection.fields=zone names beta, which a provider package serves and which states it, so it is no second consumer to wait for",
    ]);
    expect(measureContract(engines, [entry("engines[].objects.keyScan", ["omega"])]).stale).toEqual([
      "SECOND_CONSUMER_PENDING: engines[].objects.keyScan names omega, which is no shipped engine",
    ]);
    expect(
      measureContract(engines, [
        entry("engines[].connection.fields=host", ["gamma"]),
        entry("engines[].connection.fields=absent", ["gamma"]),
      ]).stale,
    ).toEqual([
      "SECOND_CONSUMER_PENDING: engines[].connection.fields=host is stated by 3 shipped engines or packages, not one",
      "SECOND_CONSUMER_PENDING: engines[].connection.fields=absent is stated by 0 shipped engines or packages, not one",
    ]);
    const keyScan = entry("engines[].objects.keyScan", ["gamma"]);
    expect(measureContract(engines, [entry("engines[].objects.keyScan", [])]).stale).toEqual([
      "SECOND_CONSUMER_PENDING: engines[].objects.keyScan names no engine",
    ]);
    expect(measureContract(engines, [keyScan, keyScan]).stale).toEqual([
      "SECOND_CONSUMER_PENDING: engines[].objects.keyScan is listed twice",
    ]);
    // A stale entry excuses nothing.
    const stale = measureContract(engines, [entry("engines[].objects.keyScan", ["omega"])]);
    expect(stale.baseline.ids[SINGLE_NAMES]).toContain("engines[].objects.keyScan");
    expect(stale.pendingConsumers).toEqual({});
    // A tree without the manifest schema reads no pending entry.
    expect(measureFiles(engines, { secondConsumerPending: [keyScan, keyScan] }).stale).toEqual([]);
  });

  describe("a SECOND_CONSUMER_PENDING entry naming an engine a provider package serves", () => {
    const packaged: Files = {
      ...manifest("beta", [packagedEngine("beta", ["host"], { objects: { keyScan: "offered" } })]),
      ...manifest("delta", [packagedEngine("delta", ["host"])]),
    };
    const cited: SecondConsumerPending = {
      member: "engines[].objects.keyScan",
      engines: ["delta"],
      reason: "delta states its key scan through its own listing call (#3225).",
    };

    test("excuses its member while the engine does not state it, when its reason cites the engine's issue as #<number>, and the gate counter does not rise", () => {
      const without = measureContract(packaged);
      expect(without.baseline.counters[SINGLE]).toBe(1);
      expect(without.baseline.ids[SINGLE_NAMES]).toEqual(["engines[].objects.keyScan"]);

      const excused = measureContract(packaged, [cited]);
      expect(excused.stale).toEqual([]);
      expect(excused.baseline.counters[SINGLE]).toBe(0);
      expect(excused.report[`${SINGLE}.raw`]).toBe(1);
      expect(excused.baseline.ids[SINGLE_NAMES]).toEqual([]);
      expect(excused.pendingConsumers).toEqual({ "engines[].objects.keyScan": "beta" });
    });

    test("is stale, excusing nothing, when its reason cites no issue as #<number>", () => {
      for (const reason of ["delta states its key scan through its own listing call.", "see issue 3225", "#", "#x1"]) {
        const measured = measureContract(packaged, [{ ...cited, reason }]);
        expect(measured.stale).toEqual([
          "SECOND_CONSUMER_PENDING: engines[].objects.keyScan names delta, which a provider package serves and which does not state it, and its reason cites no issue as #<number> for delta's statement of it",
        ]);
        expect(measured.pendingConsumers).toEqual({});
        expect(measured.baseline.counters[SINGLE]).toBe(1);
      }
    });

    test("is stale once the named engine states the member", () => {
      const measured = measureContract(
        {
          ...packaged,
          ...manifest("delta", [packagedEngine("delta", ["host"], { objects: { keyScan: "offered" } })]),
        },
        [cited],
      );
      expect(measured.stale).toEqual([
        "SECOND_CONSUMER_PENDING: engines[].objects.keyScan is stated by 2 shipped engines or packages, not one",
        "SECOND_CONSUMER_PENDING: engines[].objects.keyScan names delta, which a provider package serves and which states it, so it is no second consumer to wait for",
      ]);
      expect(measured.pendingConsumers).toEqual({});
      expect(measured.baseline.counters[SINGLE]).toBe(0);
    });
  });

  test("a SECOND_CONSUMER_PENDING entry naming the legacy engine that is its member's one consumer is stale", () => {
    const engines: Files = {
      ...declaration("alpha", ["host"], { objects: { keyScan: "offered" } }),
      ...declaration("gamma", ["host"]),
    };
    const pending: SecondConsumerPending = {
      member: "engines[].objects.keyScan",
      engines: ["alpha", "gamma"],
      reason: "a reviewed claim",
    };
    const measured = measureContract(engines, [pending]);
    expect(measured.stale).toEqual([
      "SECOND_CONSUMER_PENDING: engines[].objects.keyScan names alpha, a legacy engine that states it already, so it is no second consumer to wait for",
    ]);
    expect(measured.pendingConsumers).toEqual({});
    expect(measured.singleConsumers).toEqual({ "engines[].objects.keyScan": "alpha" });
  });

  test("a declaration, register row or package manifest the contract reading cannot read is refused by name", () => {
    const alpha = "src/lib/db/engine-declarations/alpha.json";
    const beta = "packages/provider-beta/libredb-provider.json";
    expect(contractRefusal({ [alpha]: "{ not json\n" })).toStartWith(`${alpha} is not JSON: `);
    expect(contractRefusal({ [alpha]: "[]\n" })).toBe(`${alpha} is not a JSON object`);
    expect(contractRefusal({ [beta]: "{ not json\n" })).toStartWith(`${beta} is not JSON: `);
    expect(contractRefusal({ "packages/provider-beta/src/index.ts": "" })).toBe(
      "packages/provider-beta/ holds no libredb-provider.json, so the engines it serves cannot be read",
    );
    expect(contractRefusal({ [beta]: '{ "engines": {} }\n' })).toBe(`${beta}: engines is not an array`);
    expect(contractRefusal({ [beta]: '{ "engines": [{ "id": 1 }] }\n' })).toBe(
      `${beta}: engine 0 is not an object with a string id`,
    );
    expect(
      contractRefusal({ ...declaration("alpha", ["host"]), ...manifest("beta", [packagedEngine("alpha", [])]) }),
    ).toBe(`the engine alpha is stated twice, by ${alpha} and by ${beta}`);
    expect(contractRefusal({ [alpha]: `${JSON.stringify({ connection: { fields: "host" } })}\n` })).toBe(
      `${alpha}: the engine alpha has a connection.fields that is not an array of strings`,
    );
    expect(
      contractRefusal({
        ...declaration("alpha", ["host"], { grants: { grants: {} } }),
        ...register([legacyRow("alpha")]),
      }),
    ).toBe(`${alpha} holds its own grants, and the grant register's legacy row for alpha states them`);
    expect(contractRefusal({ ...declaration("alpha", ["host"]), ...register([legacyRow("gamma")]) })).toBe(
      `${alpha} has no legacy row in ${GRANT_REGISTER_FILE}, so its grants cannot be read`,
    );
  });

  test("the contract member walk refuses by name a recursive definition, a reference of another form and a keyword it does not read", () => {
    const declarationNode = CONTRACT_SCHEMA.$defs.engineDeclaration;
    const withDeclaration = (properties: Record<string, unknown>) => ({
      ...CONTRACT_SCHEMA,
      $defs: {
        ...CONTRACT_SCHEMA.$defs,
        engineDeclaration: { ...declarationNode, properties: { ...declarationNode.properties, ...properties } },
      },
    });
    const withTree = withDeclaration({ tree: { $ref: "#/$defs/node" } });
    const recursive = {
      ...withTree,
      $defs: { ...withTree.$defs, node: { type: "object", properties: { child: { $ref: "#/$defs/node" } } } },
    };
    expect(contractRefusal({}, recursive)).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk reaches #/$defs/node inside itself at engines[].tree.child, and a recursive definition has no finite member list`,
    );
    expect(contractRefusal({}, withDeclaration({ other: { $ref: "other.json#/x" } }))).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk holds the reference "other.json#/x" at engines[].other, not one of the form #/$defs/<name>`,
    );
    expect(contractRefusal({}, withDeclaration({ other: { $ref: "#/$defs/absent" } }))).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk references #/$defs/absent at engines[].other, which the schema does not define`,
    );
    expect(contractRefusal({}, withDeclaration({ other: { allOf: [{ type: "string" }] } }))).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk does not read the keyword allOf, at engines[].other`,
    );
    const noEnum = { ...CONTRACT_SCHEMA, $defs: { ...CONTRACT_SCHEMA.$defs, fieldName: { type: "string" } } };
    expect(contractRefusal({}, noEnum)).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk reaches engines[].connection.fields[] and finds no string enum of field names there`,
    );
  });

  test("the contract member walk refuses by name a schema that moves engines[] or engines[].connection.fields[], or a oneOf branch there with no string enum, and reads every branch's field names", () => {
    const { connection, ...otherProperties } = CONTRACT_SCHEMA.$defs.engineDeclaration.properties;
    const movedFields = {
      ...CONTRACT_SCHEMA,
      $defs: {
        ...CONTRACT_SCHEMA.$defs,
        engineDeclaration: {
          ...CONTRACT_SCHEMA.$defs.engineDeclaration,
          properties: { ...otherProperties, link: connection },
        },
      },
    };
    expect(contractRefusal({}, movedFields)).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk does not reach engines[].connection.fields[], where it reads the connection field names; a manifest schema change that moves it updates the walk in the same pull request`,
    );
    const { engines, ...otherRoot } = CONTRACT_SCHEMA.properties;
    const movedEngines = {
      ...CONTRACT_SCHEMA,
      properties: { ...otherRoot, services: engines },
      required: ["services"],
    };
    expect(contractRefusal({}, movedEngines)).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk does not reach engines[], the root of the engine members it counts; a manifest schema change that moves it updates the walk in the same pull request`,
    );

    const withFieldName = (fieldName: unknown) => ({
      ...CONTRACT_SCHEMA,
      $defs: { ...CONTRACT_SCHEMA.$defs, fieldName },
    });
    const freeBranch = withFieldName({ oneOf: [{ type: "string", enum: ["host", "region"] }, { type: "string" }] });
    expect(contractRefusal({}, freeBranch)).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk reaches engines[].connection.fields[] and finds no string enum of field names there`,
    );

    // Two branches each holding an enum: every name of each counts.
    const twoEnums = withFieldName({ oneOf: [{ enum: ["host", "region"] }, { enum: ["zone"] }] });
    const measured = measureFiles(
      {},
      {},
      contractTree(
        { ...declaration("alpha", ["host", "region"]), ...declaration("gamma", ["host", "zone"]) },
        twoEnums,
      ),
    );
    expect(measured.singleConsumers).toEqual({
      "engines[].connection.fields=region": "alpha",
      "engines[].connection.fields=zone": "gamma",
    });
  });

  test("the walk reads a declared name branch at the fields and at a dialog list's field as no contract member", () => {
    const connectionNode = CONTRACT_SCHEMA.$defs.engineDeclaration.properties.connection;
    const declaredName = { type: "string", pattern: "^[a-z][A-Za-z0-9]{0,63}$" };
    const DECLARED = { $ref: "#/$defs/declaredFieldName" };
    /** The contract schema with `items` at the connection's fields and `label` at a dialog label's field. */
    const withConnection = (items: unknown, label: unknown, defs: Record<string, unknown> = {}) => ({
      ...CONTRACT_SCHEMA,
      $defs: {
        ...CONTRACT_SCHEMA.$defs,
        declaredFieldName: declaredName,
        ...defs,
        engineDeclaration: {
          ...CONTRACT_SCHEMA.$defs.engineDeclaration,
          properties: {
            ...CONTRACT_SCHEMA.$defs.engineDeclaration.properties,
            connection: {
              ...connectionNode,
              properties: {
                fields: { type: "array", items },
                dialog: {
                  type: "object",
                  properties: {
                    labels: {
                      type: "array",
                      items: { type: "object", properties: { field: label }, required: ["field"] },
                    },
                  },
                  required: ["labels"],
                },
              },
            },
          },
        },
      },
    });
    const either = { anyOf: [{ $ref: "#/$defs/fieldName" }, DECLARED] };
    const declaring = withConnection(either, either);

    // A name an engine declares for itself is no contract member: only the closed vocabulary's names count, at the
    // fields and at a dialog list's field alike, and the branch adds no optional member.
    const measured = measureFiles(
      {},
      {},
      contractTree(
        { ...declaration("alpha", ["host", "region", "brokerMode"]), ...declaration("gamma", ["host", "tenantNote"]) },
        declaring,
      ),
    );
    expect(measured.singleConsumers).toEqual({ "engines[].connection.fields=region": "alpha" });
    expect(measured.branchForms).toEqual({});
    const plain = measureFiles(
      {},
      {},
      contractTree(
        { ...declaration("alpha", ["host", "region", "brokerMode"]), ...declaration("gamma", ["host", "tenantNote"]) },
        withConnection({ $ref: "#/$defs/fieldName" }, { $ref: "#/$defs/fieldName" }),
      ),
    );
    expect(measured.baseline).toEqual(plain.baseline);

    const LABEL = "engines[].connection.dialog.labels[].field";
    const FIELDS = "engines[].connection.fields[]";

    // At the fields, any other free-string branch is refused, inline or behind a reference of another name, and so is
    // an empty anyOf, which reaches no name; the branch beside the declared name is still read.
    const noEnum = `${LANGUAGE_SCHEMA_FILE}: the contract member walk reaches ${FIELDS} and finds no string enum of field names there`;
    const freeStrings: unknown[] = [
      { anyOf: [{ $ref: "#/$defs/fieldName" }, { type: "string" }] },
      { anyOf: [{ $ref: "#/$defs/fieldName" }, { $ref: "#/$defs/otherName" }] },
      { anyOf: [] },
      { anyOf: [{ $ref: "#/$defs/otherName" }, DECLARED] },
    ];
    for (const other of freeStrings) {
      expect({ other, at: contractRefusal({}, withConnection(other, either, { otherName: declaredName })) }).toEqual({
        other,
        at: noEnum,
      });
    }

    // At a dialog list's field, any other anyOf holds branch forms, named as every other branching node's are.
    const forms = measureFiles(
      {},
      {},
      contractTree(
        { ...declaration("alpha", ["host", "region", "brokerMode"]), ...declaration("gamma", ["host", "tenantNote"]) },
        withConnection(
          either,
          { anyOf: [{ $ref: "#/$defs/fieldName" }, { $ref: "#/$defs/otherName" }] },
          {
            otherName: declaredName,
          },
        ),
      ),
    );
    expect(Object.keys(forms.branchForms)).toEqual([`${LABEL}|fieldName`, `${LABEL}|otherName`]);

    // A declared name beside a branch that is not a reference alone is refused by name, at the fields and at a dialog
    // list's field, in a oneOf as in an anyOf, since a branch form there would go uncounted.
    const refusedAt = (keyword: string, at: string) =>
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk holds a ${keyword} at ${at} with a branch beside #/$defs/declaredFieldName that is not a reference alone, so a branch form there would go uncounted`;
    for (const keyword of ["oneOf", "anyOf"]) {
      for (const beside of [{ type: "string" }, { $ref: "#/$defs/fieldName", description: "a core name" }]) {
        const node = { [keyword]: [DECLARED, beside] };
        expect({ node, at: contractRefusal({}, withConnection(either, node)) }).toEqual({
          node,
          at: refusedAt(keyword, LABEL),
        });
        expect({ node, at: contractRefusal({}, withConnection(node, either)) }).toEqual({
          node,
          at: refusedAt(keyword, FIELDS),
        });
      }
    }
  });

  const measureSchema = (extra: Files, schema: unknown, pending: readonly SecondConsumerPending[] = []) =>
    measureFiles({}, { secondConsumerPending: pending }, contractTree(extra, schema));

  test("a oneOf branch form stated by one engine is a single-consumer member", () => {
    const measured = measureSchema(
      {
        ...declaration("alpha", ["host"], { slot: FORM }),
        ...declaration("gamma", ["host"]),
        ...manifest("beta", [packagedEngine("beta", ["host"], { slot: FN })]),
      },
      SLOT_SCHEMA,
    );

    // A required member is no optional one, so the slot counts only by its branches: each branch one engine states.
    expect(measured.singleConsumers).toEqual({ "engines[].slot|fn": "beta", "engines[].slot|form": "alpha" });
    expect(measured.baseline.counters[SINGLE]).toBe(2);
    expect(measured.branchForms).toEqual({ "engines[].slot|fn": ["beta"], "engines[].slot|form": ["alpha"] });
    expect(measured.report["contract.singleConsumerMembers.raw"]).toBe(2);
  });

  test("a oneOf branch form stated by two engines is no single-consumer member", () => {
    const measured = measureSchema(
      {
        ...declaration("alpha", ["host"], { slot: FORM }),
        ...manifest("beta", [packagedEngine("beta", ["host"], { slot: { columns: 3 } })]),
      },
      SLOT_SCHEMA,
    );

    expect(measured.singleConsumers).toEqual({});
    expect(measured.branchForms).toEqual({ "engines[].slot|fn": [], "engines[].slot|form": ["alpha", "beta"] });
  });

  test("a SECOND_CONSUMER_PENDING entry excuses a branch form while it has one consumer and is stale once it has two", () => {
    const entry: SecondConsumerPending = {
      member: "engines[].slot|form",
      engines: ["gamma"],
      reason: "gamma's legacy provider writes the same form",
    };
    const one = {
      ...declaration("alpha", ["host"], { slot: FORM }),
      ...declaration("gamma", ["host"]),
    };
    const excused = measureSchema(one, SLOT_SCHEMA, [entry]);
    expect(excused.stale).toEqual([]);
    expect(excused.singleConsumers).toEqual({});
    expect(excused.pendingConsumers).toEqual({ "engines[].slot|form": "alpha" });
    // The raw count holds the excused member too.
    expect(excused.report["contract.singleConsumerMembers.raw"]).toBe(1);

    const two = measureSchema(
      { ...one, ...manifest("beta", [packagedEngine("beta", ["host"], { slot: FORM })]) },
      SLOT_SCHEMA,
      [entry],
    );
    expect(two.stale).toEqual([
      "SECOND_CONSUMER_PENDING: engines[].slot|form is stated by 2 shipped engines or packages, not one",
    ]);
  });

  test("an anyOf declared-name branch at the field name path counts once", () => {
    const connectionNode = CONTRACT_SCHEMA.$defs.engineDeclaration.properties.connection;
    const schema = withEngineMembers(
      {
        connection: {
          ...connectionNode,
          properties: {
            fields: {
              type: "array",
              items: { anyOf: [{ $ref: "#/$defs/fieldName" }, { $ref: "#/$defs/declaredFieldName" }] },
            },
          },
        },
        // Elsewhere, a core name beside a declared one counts nothing either.
        dialogField: { anyOf: [{ $ref: "#/$defs/fieldName" }, { $ref: "#/$defs/declaredFieldName" }] },
      },
      [],
      { declaredFieldName: { type: "string", pattern: "^[a-z][A-Za-z0-9]{0,63}$" } },
    );
    const measured = measureSchema(
      {
        ...declaration("alpha", ["host", "region", "brokerMode"], { dialogField: "host" }),
        ...declaration("gamma", ["host", "tenantNote"], { dialogField: "tenantNote" }),
      },
      schema,
    );

    expect(measured.singleConsumers).toEqual({ "engines[].connection.fields=region": "alpha" });
    expect(measured.branchForms).toEqual({});
    // The two-enum oneOf at the field items counts its field names only.
    const twoEnums = {
      ...SLOT_SCHEMA,
      $defs: { ...SLOT_SCHEMA.$defs, fieldName: { oneOf: [{ enum: ["host"] }, { enum: ["zone"] }] } },
    };
    const names = measureSchema(
      { ...declaration("alpha", ["host", "zone"]), ...declaration("gamma", ["host"]) },
      twoEnums,
    );
    expect(names.singleConsumers).toEqual({ "engines[].connection.fields=zone": "alpha" });
    expect(Object.keys(names.branchForms)).toEqual(["engines[].slot|fn", "engines[].slot|form"]);
  });

  test("a branch form is named by its kind const, else its definition, else its index", () => {
    const schema = withEngineMembers(
      {
        estimate: {
          oneOf: [
            { $ref: "#/$defs/prefixForm" },
            { $ref: "#/$defs/sessionAlias" },
            { $ref: "#/$defs/fn" },
            { type: "integer" },
          ],
        },
      },
      ["estimate"],
      {
        prefixForm: {
          type: "object",
          properties: { kind: { const: "prefix" }, prefix: { type: "string" } },
          required: ["kind", "prefix"],
        },
        sessionAlias: { $ref: "#/$defs/sessionForm" },
        sessionForm: {
          type: "object",
          properties: { kind: { const: "session-mode" } },
          required: ["kind"],
        },
      },
    );
    const measured = measureSchema(
      {
        ...declaration("alpha", ["host"], { estimate: { kind: "prefix", prefix: "EXPLAIN" } }),
        ...declaration("gamma", ["host"], { estimate: { kind: "session-mode" } }),
        ...declaration("delta", ["host"], { estimate: FN }),
        ...declaration("omega", ["host"], { estimate: 3 }),
      },
      schema,
    );

    expect(measured.branchForms).toEqual({
      "engines[].estimate|#3": ["omega"],
      "engines[].estimate|fn": ["delta"],
      "engines[].estimate|prefix": ["alpha"],
      "engines[].estimate|session-mode": ["gamma"],
    });
  });

  test("a oneOf of one form and null is the member at its path, counted once", () => {
    const nullable = { oneOf: [{ $ref: "#/$defs/form" }, { type: "null" }] };
    const schema = withEngineMembers({ optionalHint: nullable, requiredHint: nullable }, ["requiredHint"]);
    const measured = measureSchema(
      {
        ...declaration("alpha", ["host"], { optionalHint: FORM, requiredHint: FORM }),
        // A null states nothing.
        ...declaration("gamma", ["host"], { optionalHint: null, requiredHint: null }),
      },
      schema,
    );

    expect(measured.singleConsumers).toEqual({
      "engines[].optionalHint": "alpha",
      "engines[].requiredHint": "alpha",
    });
    expect(measured.branchForms).toEqual({});
  });

  test("the contract member walk refuses by name a stated value no branch accepts, and a schema with no $id", () => {
    const alpha = "src/lib/db/engine-declarations/alpha.json";
    const beta = "packages/provider-beta/libredb-provider.json";
    const pointer = "/$defs/engineDeclaration/properties/slot";
    expect(contractRefusal(declaration("alpha", ["host"], { slot: { other: 1 } }), SLOT_SCHEMA)).toBe(
      `${alpha}: the engine alpha states engines[].slot with a value no branch of the oneOf at ${pointer} accepts`,
    );
    // A value two branches of a oneOf accept is refused too; an anyOf counts it for each.
    const overlapping = (keyword: "oneOf" | "anyOf") =>
      withEngineMembers({ slot: { [keyword]: [{ type: "integer" }, { type: "number" }] } }, ["slot"]);
    expect(contractRefusal(declaration("alpha", ["host"], { slot: 2 }), overlapping("oneOf"))).toBe(
      `${alpha}: the engine alpha states engines[].slot with a value 2 branches of the oneOf at ${pointer} accept, where a oneOf admits exactly one`,
    );
    expect(measureSchema(declaration("alpha", ["host"], { slot: 2 }), overlapping("anyOf")).branchForms).toEqual({
      "engines[].slot|#0": ["alpha"],
      "engines[].slot|#1": ["alpha"],
    });
    expect(contractRefusal(declaration("alpha", ["host"], { slot: "x" }), overlapping("anyOf"))).toBe(
      `${alpha}: the engine alpha states engines[].slot with a value no branch of the anyOf at ${pointer} accepts`,
    );
    // A package-level branch form counts packages, and is refused naming the package.
    const rooted = {
      ...SLOT_SCHEMA,
      properties: { ...SLOT_SCHEMA.properties, runtime: { oneOf: [{ $ref: "#/$defs/fn" }, { $ref: "#/$defs/form" }] } },
    };
    expect(contractRefusal(manifest("beta", [], { runtime: { other: 1 } }), rooted)).toBe(
      `${beta}: the package beta states runtime with a value no branch of the oneOf at /properties/runtime accepts`,
    );
    // An optional member that is a oneOf is the optional member and each branch form.
    expect(measureSchema(manifest("beta", [], { runtime: FN }), rooted).singleConsumers).toEqual({
      runtime: "beta",
      "runtime|fn": "beta",
    });

    const { $id, ...noId } = SLOT_SCHEMA;
    expect($id).toBe("urn:test:provider-manifest");
    expect(contractRefusal({}, noId)).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk reaches a oneOf or anyOf branch form at engines[].slot in a schema with no string $id, under which it compiles each branch form and each required member's schema`,
    );
    // A schema ajv refuses to compile is refused with ajv's message.
    const unknownKeyword = withEngineMembers({
      slot: { oneOf: [{ $ref: "#/$defs/fn" }, { type: "string", madeUp: 1 }] },
    });
    expect(contractRefusal({}, unknownKeyword)).toStartWith(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk cannot compile the schema with ajv: `,
    );
  });

  test("the contract member walk reads anyOf and refuses by name two branches of one node with the same name, or two branching nodes at one path", () => {
    const twice = withEngineMembers({ slot: { anyOf: [{ $ref: "#/$defs/fn" }, { $ref: "#/$defs/fn" }] } });
    expect(contractRefusal({}, twice)).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk names two branches of the anyOf at /$defs/engineDeclaration/properties/slot engines[].slot|fn, so it cannot tell their consumers apart`,
    );
    const nested = withEngineMembers({ slot: { oneOf: [{ $ref: "#/$defs/inner" }, { $ref: "#/$defs/form" }] } }, [], {
      inner: { oneOf: [{ $ref: "#/$defs/fn" }, { type: "string" }] },
    });
    expect(contractRefusal({}, nested)).toBe(
      `${LANGUAGE_SCHEMA_FILE}: the contract member walk reaches two oneOf or anyOf nodes at engines[].slot, /$defs/engineDeclaration/properties/slot and /$defs/inner, so it cannot tell which one a stated value entered`,
    );
  });

  /** A required boolean and a required nullable record, each stated by alpha alone, beside a list of heads. */
  const NONE_MEMBERS = { flag: { type: "boolean" }, record: { type: ["object", "null"] } };
  /** Alpha states heads, flag and record; beta and gamma hold each at its none value, or leave heads out. */
  const statedByAlpha = (none: Record<string, unknown>): Files => ({
    ...declaration("alpha", ["host"], { heads: ["top"], flag: true, record: {} }),
    ...declaration("gamma", ["host"], { ...none, flag: false, record: null }),
    ...manifest("beta", [packagedEngine("beta", ["host"], { ...none, flag: false, record: null })]),
  });

  test("a required member with exactly one none value is stated by holding another value, so a required list one engine states non-empty is a single-consumer member", () => {
    const schema = withEngineMembers({ heads: { type: "array", items: { type: "string" } }, ...NONE_MEMBERS }, [
      "heads",
      "flag",
      "record",
    ]);
    const measured = measureSchema(statedByAlpha({ heads: [] }), schema);

    // An empty list, false and null are each member's one none value, so beta and gamma state none of them.
    expect(measured.singleConsumers).toEqual({
      "engines[].flag": "alpha",
      "engines[].heads": "alpha",
      "engines[].record": "alpha",
    });
    expect(measured.baseline.counters[SINGLE]).toBe(3);
  });

  test("making that member optional, its empty list refused by minItems 1 and left out where the engine has none, leaves the single-consumer count and names unchanged", () => {
    const required = withEngineMembers({ heads: { type: "array", items: { type: "string" } }, ...NONE_MEMBERS }, [
      "heads",
      "flag",
      "record",
    ]);
    const optional = withEngineMembers(
      { heads: { type: "array", items: { type: "string" }, minItems: 1 }, ...NONE_MEMBERS },
      ["flag", "record"],
    );
    const stamped = measureSchema(statedByAlpha({ heads: [] }), required);
    const leftOut = measureSchema(statedByAlpha({}), optional);

    expect(leftOut.baseline.counters[SINGLE]).toBe(stamped.baseline.counters[SINGLE] as number);
    expect(leftOut.baseline.ids[SINGLE_NAMES]).toEqual(stamped.baseline.ids[SINGLE_NAMES] as string[]);
    expect(leftOut.singleConsumers).toEqual(stamped.singleConsumers);
  });

  test("a required member whose schemas admit null has null as its none value, and one with two none values and no null, with none, or whose schemas at one path admit different none values is not counted", () => {
    const schema = withEngineMembers(
      {
        // Admits null and an empty list: null is its none value, so an empty list states it.
        arrayOrNull: { type: ["array", "null"], items: { type: "string" } },
        // Admits false and an empty list and no null: no single none value.
        falseOrEmpty: { enum: [false, [], "on"] },
        // Admits none of null, false and an empty list.
        mode: { enum: ["fast", "slow"] },
        // Its offered member is const true in one branch and const false in the other.
        tunnel: { oneOf: [{ $ref: "#/$defs/on" }, { $ref: "#/$defs/off" }] },
      },
      ["arrayOrNull", "falseOrEmpty", "mode", "tunnel"],
      {
        on: {
          type: "object",
          properties: { offered: { const: true }, port: { type: "integer" } },
          required: ["offered", "port"],
          additionalProperties: false,
        },
        off: {
          type: "object",
          properties: { offered: { const: false } },
          required: ["offered"],
          additionalProperties: false,
        },
      },
    );
    const none = { arrayOrNull: null, falseOrEmpty: false, mode: "slow", tunnel: { offered: false } };
    const measured = measureSchema(
      {
        ...declaration("alpha", ["host"], {
          arrayOrNull: [],
          falseOrEmpty: "on",
          mode: "fast",
          tunnel: { offered: true, port: 22 },
        }),
        ...declaration("gamma", ["host"], none),
        ...manifest("beta", [packagedEngine("beta", ["host"], { ...none, falseOrEmpty: [] })]),
      },
      schema,
    );

    // The tunnel's branch forms count as before; its offered member, its port, the two enums and falseOrEmpty do not.
    expect(measured.singleConsumers).toEqual({
      "engines[].arrayOrNull": "alpha",
      "engines[].tunnel|on": "alpha",
    });
    expect(measured.branchForms).toEqual({
      "engines[].tunnel|off": ["beta", "gamma"],
      "engines[].tunnel|on": ["alpha"],
    });
  });
});

describe("stamped required members", () => {
  /** A required list of heads, each engine's none value an empty list. */
  const HEADS_SCHEMA = withEngineMembers({ heads: { type: "array", items: { type: "string" } } }, ["heads"]);
  /** The planted schema's required statementLanguageData admits only null, so every planted engine stamps it. */
  const LANGUAGE_SEGMENT: NeverConvertedSegment = {
    segment: "engines[].statementLanguageData",
    reason: "pinned by the language digest",
  };
  const PROBE_FILE = "tests/unit/heads.test.ts";
  const PROBE_TITLE = "a statement of heads refuses more";
  /** Alpha, gamma and beta (a package) each holding heads at the given value. */
  const holding = (alpha: unknown, gamma: unknown, beta: unknown): Files => ({
    ...declaration("alpha", ["host"], { heads: alpha }),
    ...declaration("gamma", ["host"], { heads: gamma }),
    ...manifest("beta", [packagedEngine("beta", ["host"], { heads: beta })]),
    [PROBE_FILE]: `test("${PROBE_TITLE}", () => {});\n`,
  });
  const measureStamped = (
    extra: Files,
    entries: readonly StampedMember[] = [],
    schema: unknown = HEADS_SCHEMA,
    segments: readonly NeverConvertedSegment[] = [LANGUAGE_SEGMENT],
  ) => measureFiles({}, { stampedMembers: entries, neverConvertedSegments: segments }, contractTree(extra, schema));
  const UNCLASSIFIED: StampedMember = { member: "engines[].heads", fails: "unclassified", reason: "not yet read" };
  const CLASSIFIED: StampedMember = {
    member: "engines[].heads",
    fails: "direction",
    probe: { file: PROBE_FILE, test: PROBE_TITLE },
    reason: "a stated head refuses a statement the empty list resolves",
  };
  const refusal = (holders: number, consumers: number) =>
    `STAMPED_MEMBERS: engines[].heads is a required member ${holders} shipped engines or packages hold only at its none value [], and ${consumers} state it; no entry names it: make it optional under the rule in $defs/engineDeclaration's description, or name it in STAMPED_MEMBERS with the rule test it fails and its probe`;

  test("a required member one engine states, held by another at its none value only, is refused unless STAMPED_MEMBERS names it", () => {
    const one = holding(["top"], [], []);

    expect(measureStamped(one).stamped).toEqual([refusal(2, 1)]);
    expect(measureStamped(holding([], [], [])).stamped).toEqual([refusal(3, 0)]);
    for (const entry of [UNCLASSIFIED, CLASSIFIED]) {
      const named = measureStamped(one, [entry]);
      expect({ entry: entry.fails, stamped: named.stamped, stale: named.stale }).toEqual({
        entry: entry.fails,
        stamped: [],
        stale: [],
      });
    }
  });

  test("a planted required member that two engines state and a third holds at its none value is refused until an entry names it", () => {
    const two = holding(["top"], ["top"], []);

    expect(measureStamped(two).stamped).toEqual([refusal(1, 2)]);
    for (const entry of [UNCLASSIFIED, CLASSIFIED]) {
      const named = measureStamped(two, [entry]);
      expect({ entry: entry.fails, stamped: named.stamped, stale: named.stale }).toEqual({
        entry: entry.fails,
        stamped: [],
        stale: [],
      });
    }
    // Every holder states it: no engine stamps it, so nothing is refused.
    expect(measureStamped(holding(["top"], ["top"], ["top"])).stamped).toEqual([]);
  });

  test("an entry for a member with two consumers is not stale", () => {
    const named = measureStamped(holding(["top"], ["top"], []), [UNCLASSIFIED]);

    expect({ stamped: named.stamped, stale: named.stale }).toEqual({ stamped: [], stale: [] });
    expect(named.baseline.counters["contract.unclassifiedStampedMembers"]).toBe(1);
    expect(named.baseline.ids["contract.unclassifiedStampedMemberNames"]).toEqual(["engines[].heads"]);
  });

  test("a STAMPED_MEMBERS entry is stale when its member is no required member with a none value, lies under a never-converted segment, or is listed twice, and may name a member with one holder", () => {
    const optional = withEngineMembers({ heads: { type: "array", items: { type: "string" }, minItems: 1 } });
    expect(measureStamped(holding(["top"], ["a"], ["b"]), [UNCLASSIFIED], optional).stale).toEqual([
      "STAMPED_MEMBERS: engines[].heads is no required member with a none value",
    ]);
    const nothing = { ...UNCLASSIFIED, member: "engines[].nothing" };
    expect(measureStamped(holding(["top"], [], []), [UNCLASSIFIED, nothing]).stale).toEqual([
      "STAMPED_MEMBERS: engines[].nothing is no required member with a none value",
    ]);

    const language = { ...UNCLASSIFIED, member: "engines[].statementLanguageData" };
    expect(measureStamped(holding(["top"], [], []), [UNCLASSIFIED, language]).stale).toEqual([
      "STAMPED_MEMBERS: engines[].statementLanguageData lies under the never-converted segment engines[].statementLanguageData",
    ]);

    const twice = measureStamped(holding(["top"], [], []), [UNCLASSIFIED, UNCLASSIFIED]);
    expect(twice.stale).toEqual(["STAMPED_MEMBERS: engines[].heads is listed twice"]);
    expect(twice.stamped).toEqual([]);

    // Only alpha holds heads: it is not stamped, and an entry may still record its verdict.
    const alone = measureStamped(
      {
        ...declaration("alpha", ["host"], { heads: ["top"] }),
        ...declaration("gamma", ["host"]),
        [PROBE_FILE]: `test("${PROBE_TITLE}", () => {});\n`,
      },
      [CLASSIFIED],
    );
    expect({ stamped: alone.stamped, stale: alone.stale }).toEqual({ stamped: [], stale: [] });
  });

  test("a classified entry names a probe the tree holds as a test title, and an unclassified one names none", () => {
    const one = holding(["top"], [], []);
    const staleOf = (entry: StampedMember, files: Files = one) => measureStamped(files, [entry]).stale;
    const noProbe: StampedMember = { member: CLASSIFIED.member, fails: CLASSIFIED.fails, reason: CLASSIFIED.reason };

    expect(staleOf(noProbe)).toEqual(["STAMPED_MEMBERS: engines[].heads is classified and names no probe"]);
    const elsewhere = { ...CLASSIFIED, probe: { file: "tests/unit/other.test.ts", test: PROBE_TITLE } };
    expect(staleOf(elsewhere)).toEqual([
      "STAMPED_MEMBERS: engines[].heads names the probe tests/unit/other.test.ts, which the tree does not hold",
    ]);
    const source = { ...CLASSIFIED, probe: { file: "src/lib/heads.ts", test: PROBE_TITLE } };
    expect(staleOf(source, { ...one, "src/lib/heads.ts": `"${PROBE_TITLE}";\n` })).toEqual([
      "STAMPED_MEMBERS: engines[].heads names the probe src/lib/heads.ts, which is no test code file",
    ]);
    const unquoted = { ...CLASSIFIED, probe: { file: PROBE_FILE, test: "heads" } };
    expect(staleOf(unquoted)).toEqual([
      `STAMPED_MEMBERS: engines[].heads names the probe the test "heads", which ${PROBE_FILE} holds as no whole quoted literal`,
    ]);
    expect(staleOf({ ...UNCLASSIFIED, probe: CLASSIFIED.probe })).toEqual([
      "STAMPED_MEMBERS: engines[].heads is unclassified and names a probe, which only a classified entry has",
    ]);
    expect(staleOf({ ...CLASSIFIED, reason: "" })).toEqual(["STAMPED_MEMBERS: engines[].heads has an empty reason"]);
  });

  test("a stamped member under a never-converted segment is not refused, and a segment the walk does not reach is stale", () => {
    const POLICY: NeverConvertedSegment = {
      segment: "engines[].policy",
      reason: "claims read at their restrictive value",
    };
    const schema = withEngineMembers(
      {
        heads: { type: "array", items: { type: "string" } },
        policy: { type: "object", properties: { x: { type: "boolean" } }, required: ["x"] },
      },
      ["heads", "policy"],
    );
    const files = {
      ...declaration("alpha", ["host"], { heads: ["top"], policy: { x: true } }),
      ...declaration("gamma", ["host"], { heads: ["top"], policy: { x: false } }),
      ...manifest("beta", [packagedEngine("beta", ["host"], { heads: ["top"], policy: { x: false } })]),
    };

    const under = measureStamped(files, [], schema, [LANGUAGE_SEGMENT, POLICY]);
    expect({ stamped: under.stamped, stale: under.stale }).toEqual({ stamped: [], stale: [] });
    expect(measureStamped(files, [], schema).stamped).toEqual([
      "STAMPED_MEMBERS: engines[].policy.x is a required member 2 shipped engines or packages hold only at its none value false, and 1 state it; no entry names it: make it optional under the rule in $defs/engineDeclaration's description, or name it in STAMPED_MEMBERS with the rule test it fails and its probe",
    ]);
    expect(
      measureStamped(holding(["top"], ["top"], ["top"]), [], HEADS_SCHEMA, [LANGUAGE_SEGMENT, POLICY]).stale,
    ).toEqual(["NEVER_CONVERTED_SEGMENTS: engines[].policy is no member the contract member walk reaches"]);
  });

  test("contract.unclassifiedStampedMembers counts the unclassified entries and their names, and classifying one is an improvement", () => {
    const one = holding(["top"], [], []);
    const unclassified = measureStamped(one, [UNCLASSIFIED]).baseline;
    const classified = measureStamped(one, [CLASSIFIED]).baseline;

    expect(unclassified.counters["contract.unclassifiedStampedMembers"]).toBe(1);
    expect(unclassified.ids["contract.unclassifiedStampedMemberNames"]).toEqual(["engines[].heads"]);
    expect(classified.counters["contract.unclassifiedStampedMembers"]).toBe(0);
    expect(classified.ids["contract.unclassifiedStampedMemberNames"]).toEqual([]);
    // A stale entry counts nothing.
    expect(
      measureStamped(one, [{ ...UNCLASSIFIED, member: "engines[].nothing" }]).baseline.counters[
        "contract.unclassifiedStampedMembers"
      ],
    ).toBe(0);

    expect(compareWithBaseline(unclassified, classified)).toEqual([
      {
        kind: "better",
        message: `contract.unclassifiedStampedMembers: baseline 1, now 0, an improvement; ${REGENERATE}`,
      },
      {
        kind: "better",
        message: `contract.unclassifiedStampedMemberNames: engines[].heads is no longer an unclassified stamped member; ${REGENERATE}`,
      },
    ]);
    expect(compareWithBaseline(classified, unclassified)).toEqual([
      {
        kind: "worse",
        message: "contract.unclassifiedStampedMembers: baseline 0, now 1; it may only fall",
      },
      {
        kind: "worse",
        message:
          "contract.unclassifiedStampedMemberNames: engines[].heads is an unclassified STAMPED_MEMBERS entry, and the baseline does not list it",
      },
    ]);
  });
});

describe("the smallest manifest", () => {
  /** The SDK's smallest manifest holding `engines`, in an envelope the ratchet does not read. */
  const smallest = (engines: unknown): Files => ({
    [SMALLEST_MANIFEST_FILE]: `${JSON.stringify({ contract: "0.1", engines }, null, 2)}\n`,
  });
  /** Eight members: two maintenance specs state one name, `engines[].facets.maintenanceSpecs[].title`, once. */
  const ENGINE = {
    id: "exampledb",
    connection: { fields: [], tls: { modes: [] } },
    facets: { maintenanceSpecs: [{ title: null }, { title: null }] },
  };
  const COUNTER = "contract.smallestEngineMembers";
  const NAMES = "contract.smallestEngineMemberNames";

  test("the smallest engine counter is the member count of the SDK's smallest manifest, and a planted member raises it", () => {
    expect(SMALLEST_MANIFEST_FILE).toBe("packages/provider-sdk/src/manifest/smallest-manifest.json");
    const before = measureFiles(smallest([ENGINE])).baseline;

    expect(before.counters[COUNTER]).toBe(8);
    expect(before.ids[NAMES]).toEqual([
      "engines[].connection",
      "engines[].connection.fields",
      "engines[].connection.tls",
      "engines[].connection.tls.modes",
      "engines[].facets",
      "engines[].facets.maintenanceSpecs",
      "engines[].facets.maintenanceSpecs[].title",
      "engines[].id",
    ]);
    expect(GATE_COUNTERS).toContainEqual({ name: COUNTER, direction: "falls" });

    const planted = measureFiles(smallest([{ ...ENGINE, connection: { ...ENGINE.connection, refused: [] } }])).baseline;
    expect(planted.counters[COUNTER]).toBe(9);
    expect(compareWithBaseline(before, planted)).toEqual([
      { kind: "worse", message: `${COUNTER}: baseline 8, now 9; it may only fall` },
      {
        kind: "worse",
        message: `${NAMES}: engines[].connection.refused is a member the SDK's smallest manifest states, and the baseline does not list it`,
      },
    ]);

    const fewer = measureFiles(smallest([{ ...ENGINE, facets: undefined }])).baseline;
    expect(fewer.counters[COUNTER]).toBe(5);
    expect(compareWithBaseline(before, fewer).map((finding) => finding.kind)).toEqual([
      "better",
      "better",
      "better",
      "better",
    ]);
    expect(compareWithBaseline(before, fewer)[1]).toEqual({
      kind: "better",
      message: `${NAMES}: engines[].facets is no longer a member the SDK's smallest manifest states; ${REGENERATE}`,
    });
  });

  test("a tree without the smallest manifest counts none, and one stating no engine, two engines or a non-object engine is refused by name", () => {
    expect(gate({})[COUNTER]).toBe(0);
    expect(measureFiles({}).baseline.ids[NAMES]).toEqual([]);

    expect(() => measureFiles(smallest([]))).toThrow(
      `${SMALLEST_MANIFEST_FILE} states 0 engines, not one, so the smallest engine's members cannot be counted`,
    );
    expect(() => measureFiles(smallest([ENGINE, ENGINE]))).toThrow(
      `${SMALLEST_MANIFEST_FILE} states 2 engines, not one, so the smallest engine's members cannot be counted`,
    );
    expect(() => measureFiles(smallest({ id: "exampledb" }))).toThrow(
      `${SMALLEST_MANIFEST_FILE}: engines is not an array`,
    );
    expect(() => measureFiles(smallest(["exampledb"]))).toThrow(
      `${SMALLEST_MANIFEST_FILE}: its engine is not an object`,
    );
    expect(() => measureFiles({ [SMALLEST_MANIFEST_FILE]: "[]\n" })).toThrow(
      `${SMALLEST_MANIFEST_FILE} is not a JSON object`,
    );
  });
});

describe("non-engine packages", () => {
  const SDK_LINES = "nonEnginePackages.linesNamingAnEngine";
  const SDK_IDS = "nonEnginePackages.engineIdsNamed";

  test("a line naming an engine in a non-engine package's source counts toward nonEnginePackages.linesNamingAnEngine", () => {
    const before = gate({});
    const measured = measureFiles({
      "packages/provider-sdk/src/x.ts":
        'export type D = "alpha" | "postgres";\nconst k = { alpha: 1 };\nconst n = 1;\n',
    }).baseline;

    expect(before[SDK_LINES]).toBe(0);
    expect(measured.counters[SDK_LINES]).toBe(2);
    expect(measured.ids[SDK_IDS]).toEqual(["alpha", "postgres"]);
    const core: Record<string, number> = { ...measured.counters, [SDK_LINES]: 0 };
    expect(core).toEqual(before);
  });

  test("a file under a non-engine package's tests/ does not count", () => {
    expect(gate({ "packages/provider-sdk/tests/x.test.ts": 'x = "alpha";\n' })[SDK_LINES]).toBe(0);
    expect(gate({ "packages/provider-sdk/src/tests/x.ts": 'x = "alpha";\n' })[SDK_LINES]).toBe(1);
  });

  test("a JSON file of a non-engine package counts like a source file", () => {
    expect(gate({ "packages/provider-sdk/src/manifest/schema.json": '"enum": ["alpha"]\n' })[SDK_LINES]).toBe(1);
    expect(gate({ "packages/provider-sdk/README.md": "the `alpha` engine\n" })[SDK_LINES]).toBe(1);
  });

  test("a packages/provider-<id>/ directory of an engine counts toward engines in packages, not toward non-engine packages", () => {
    const measured = measureFiles({
      ...manifest("alpha", [{ id: "alpha" }]),
      "packages/provider-alpha/src/x.ts": 'export const ID = "alpha";\n',
    }).baseline;

    expect(measured.counters[SDK_LINES]).toBe(0);
    expect(measured.ids[SDK_IDS]).toEqual([]);
    expect(measured.counters.enginesInPackages).toBe(1);
  });

  test("an engine id newly named in a non-engine package is refused at an unchanged line count", () => {
    const file = "packages/provider-sdk/src/x.ts";
    const before = measureFiles({ [file]: 'x = "alpha";\n' }).baseline;
    const after = measureFiles({ [file]: 'x = "postgres";\n' }).baseline;

    expect(after.counters[SDK_LINES]).toBe(before.counters[SDK_LINES]);
    expect(compareWithBaseline(before, after)).toEqual([
      {
        kind: "worse",
        message: `${SDK_IDS}: postgres is named in a non-engine package and the baseline does not list it`,
      },
      {
        kind: "better",
        message: `${SDK_IDS}: alpha is no longer named in a non-engine package; ${REGENERATE}`,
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
    expect(GATE_COUNTERS).toContainEqual({ name: LEGACY_ROWS, direction: "falls" });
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

  test("a packages/ directory that is neither an engine package, a non-engine package nor the register is refused by name", () => {
    const measured = measureFiles({
      "packages/registry/src/index.ts": 'x = "alpha";\n',
      "packages/registry/package.json": "{}\n",
      "packages/kit/package.json": "{}\n",
      "packages/README.md": "# Packages\n",
      ...manifest("alpha", [{ id: "alpha" }]),
      "packages/provider-alpha/src/index.ts": "",
      "packages/grant-register/package.json": "{}\n",
      ...EMPTY_REGISTER,
    });

    expect(measured.unclassified).toEqual([
      "packages/kit/ is neither an engine package (provider-<id>), a NON_ENGINE_PACKAGES entry nor the grant register, so no counter counts it",
      "packages/registry/ is neither an engine package (provider-<id>), a NON_ENGINE_PACKAGES entry nor the grant register, so no counter counts it",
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

    expect(GATE_COUNTERS).toContainEqual({ name: SINGLE_LANGUAGE, direction: "falls" });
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
  /** The seven modules, the first with no final newline: 2 lines, then 2, 3, 4, 5, 6 and 7, so 29 in all. */
  const MODULES: Files = Object.fromEntries(
    LANGUAGE_MACHINERY_MODULES.map((file, index) => [file, index === 0 ? "a\nb" : "a\n".repeat(index + 1)]),
  );
  /**
   * The language root references `statementLanguageData`, which references `a` and `b`; `b` references `a` and itself;
   * `c` is referenced only by another member of the engine declaration, so it is no language definition.
   */
  const DEFINITIONS = {
    engineDeclaration: {
      type: "object",
      properties: {
        statementLanguageData: { $ref: "#/$defs/statementLanguageData" },
        id: { $ref: "#/$defs/c" },
      },
    },
    statementLanguageData: { anyOf: [{ type: "null" }, { $ref: "#/$defs/a" }, { $ref: "#/$defs/b" }] },
    a: { type: "string" },
    b: { type: "object", properties: { x: { $ref: "#/$defs/a" }, self: { $ref: "#/$defs/b" } } },
    c: { type: "integer" },
  };
  /**
   * The schema file of `definitions`, with a root whose `engines` reach a planted `manifestEngine`'s connection field
   * names, so the contract member walk reads it; no language definition references `manifestEngine`.
   */
  const schema = (definitions: Record<string, unknown>, space: number | undefined = 2): Files => ({
    [LANGUAGE_SCHEMA_FILE]: `${JSON.stringify(
      {
        properties: { engines: { type: "array", items: { $ref: "#/$defs/manifestEngine" } } },
        $defs: {
          ...definitions,
          manifestEngine: {
            type: "object",
            properties: {
              connection: { type: "object", properties: { fields: { type: "array", items: { enum: ["host"] } } } },
            },
          },
        },
      },
      null,
      space,
    )}\n`,
  });
  /** The lines of a definition as the report counts them: printed by JSON.stringify at indent 2. */
  const printed = (value: unknown): number => JSON.stringify(value, null, 2).split("\n").length;

  test("the language machinery report counts the engine-neutral language modules and the SDK's language schema", () => {
    expect(LANGUAGE_MACHINERY_MODULES).toEqual([
      "src/lib/agent/languages/declared-client.ts",
      "src/lib/agent/languages/declared-registry.ts",
      "src/lib/agent/languages/declared-mcp.ts",
      "src/lib/agent/languages/declared-server.ts",
      "packages/provider-sdk/src/manifest/declared-request-form.ts",
      "src/lib/db/operations/declared-language-read.ts",
      "src/lib/db/statement-language-row.ts",
      "packages/provider-sdk/src/manifest/digests.ts",
    ]);
    expect(LANGUAGE_SCHEMA_FILE).toBe("packages/provider-sdk/src/manifest/manifest.schema.json");
    expect(REPORT_COUNTERS.indexOf(MACHINERY)).toBe(REPORT_COUNTERS.indexOf("languages.lines") + 1);
    expect(GATE_COUNTERS.map((counter) => counter.name)).not.toContain(MACHINERY);

    const measured = measureFiles({ ...MODULES, ...schema(DEFINITIONS) });
    // The three reachable definitions print as 13, 3 and 11 lines; the modules hold 37.
    expect([printed(DEFINITIONS.statementLanguageData), printed(DEFINITIONS.a), printed(DEFINITIONS.b)]).toEqual([
      13, 3, 11,
    ]);
    expect(measured.report[MACHINERY]).toBe(37 + 13 + 3 + 11);
    // The schema file's own layout does not count: its definitions are counted as printed at indent 2.
    expect(measureFiles({ ...MODULES, ...schema(DEFINITIONS, undefined) }).report[MACHINERY]).toBe(64);
    // The report counts no file a gate counts, and moves no gate counter.
    expect(measured.baseline.counters["statementLanguages.lines"]).toBe(0);
    expect(compareWithBaseline(measureFiles({}).baseline, measured.baseline)).toEqual([]);

    // A planted module line moves it by one.
    const firstModule = LANGUAGE_MACHINERY_MODULES[0];
    const planted = measureFiles({ ...MODULES, [firstModule]: "a\nb\nc", ...schema(DEFINITIONS) });
    expect(planted.report[MACHINERY]).toBe(65);
    // A planted line in a reachable definition moves it; a change to an unreachable one does not.
    const reachable = { ...DEFINITIONS, a: { type: "string", description: "x" } };
    expect(measureFiles({ ...MODULES, ...schema(reachable) }).report[MACHINERY]).toBe(65);
    const unreachable = { ...DEFINITIONS, c: { type: "integer", minimum: 0, description: "y" } };
    expect(measureFiles({ ...MODULES, ...schema(unreachable) }).report[MACHINERY]).toBe(64);

    // A tree holding none of the nine files reports 0.
    expect(measureFiles({}).report[MACHINERY]).toBe(0);
  });

  test("a tree holding only some of the language machinery files, or a schema whose language root or a reference is missing, is refused by name", () => {
    const lastModule = LANGUAGE_MACHINERY_MODULES.at(-1) as string;
    const withoutLast = Object.fromEntries(Object.entries(MODULES).filter(([file]) => file !== lastModule));
    expect(() => measureFiles({ ...withoutLast, ...schema(DEFINITIONS) })).toThrow(
      `the language machinery files ${lastModule} are missing while the tree holds the others, so the language machinery report cannot be counted`,
    );
    expect(() => measureFiles(MODULES)).toThrow(
      `the language machinery files ${LANGUAGE_SCHEMA_FILE} are missing while the tree holds the others, so the language machinery report cannot be counted`,
    );
    expect(() => measureFiles({ ...MODULES, [LANGUAGE_SCHEMA_FILE]: "{ not json\n" })).toThrow(
      `${LANGUAGE_SCHEMA_FILE} is not JSON: `,
    );
    const noRoot = {
      ...DEFINITIONS,
      engineDeclaration: { type: "object", properties: { id: { $ref: "#/$defs/c" } } },
    };
    expect(() => measureFiles({ ...MODULES, ...schema(noRoot) })).toThrow(
      `${LANGUAGE_SCHEMA_FILE} holds no $defs.engineDeclaration.properties.statementLanguageData, the root of the language definitions`,
    );
    const absent = { ...DEFINITIONS, b: { type: "object", properties: { x: { $ref: "#/$defs/absent" } } } };
    expect(() => measureFiles({ ...MODULES, ...schema(absent) })).toThrow(
      `${LANGUAGE_SCHEMA_FILE}: the language definitions reference #/$defs/absent, which the schema does not define`,
    );
    const otherForm = { ...DEFINITIONS, a: { $ref: "other.json#/x" } };
    expect(() => measureFiles({ ...MODULES, ...schema(otherForm) })).toThrow(
      `${LANGUAGE_SCHEMA_FILE}: the language definitions hold the reference "other.json#/x", not one of the form #/$defs/<name>`,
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
    "nonEnginePackages.linesNamingAnEngine": { "packages/provider-sdk/src/x.ts": 'x = "postgres";\n' },
    "grantRegister.legacyRows": register([legacyRow("alpha")]),
    // One open row of a packaged engine, compared with no measured rows, so nothing admits it.
    "parity.openGaps": {
      ...manifest("alpha", [{ id: "alpha" }]),
      "packages/provider-alpha/src/index.ts": "export {};\n",
      ...ledger([gapRow("labels")]),
    },
    "coreSource.filesWithEngineInPath": { "src/lib/explain/alpha-x.ts": "" },
    // One planted declaration states a planted field name no other engine states.
    "contract.singleConsumerMembers": contractTree(declaration("alpha", ["region"])),
    // A planted required list alpha states and gamma stamps empty, named by an unclassified entry.
    "contract.unclassifiedStampedMembers": contractTree(
      { ...declaration("alpha", ["host"], { heads: ["top"] }), ...declaration("gamma", ["host"], { heads: [] }) },
      withEngineMembers({ heads: { type: "array", items: { type: "string" } } }, ["heads"]),
    ),
    // The SDK's smallest manifest, whose engine states one member, where the base tree holds none.
    "contract.smallestEngineMembers": {
      "packages/provider-sdk/src/manifest/smallest-manifest.json": `${JSON.stringify({ engines: [{ id: "exampledb" }] })}\n`,
    },
    "legacyForks.offersLegacyProvider": { "src/lib/fork.ts": "if (record.offers.legacyProvider) return;\n" },
    "legacyForks.legacyProviderType": { "src/lib/fork.ts": "const type = legacyProviderType(record);\n" },
    "legacyForks.legacyConnection": { "src/lib/fork.ts": "const connection = legacyConnection(record, input);\n" },
    "legacyForks.providerForm": { "src/lib/fork.ts": 'if (opened.form !== "session") return;\n' },
  };

  test.each(GATE_COUNTERS.filter((counter) => counter.direction === "falls").map((counter) => counter.name))(
    "a rise of %s is refused naming the counter, the baseline and the new value",
    (name) => {
      const files = worse[name];
      if (files === undefined) throw new Error(`no scenario raises ${name}`);
      const before = measureFiles({}, { inward: [] }).baseline;
      const after = measureFiles(files, {
        inward: name === "inwardImportPairs" ? [{ modules: ["a.ts"] }] : [],
        stampedMembers:
          name === "contract.unclassifiedStampedMembers"
            ? [{ member: "engines[].heads", fails: "unclassified", reason: "not yet read" }]
            : [],
      }).baseline;
      const findings = compareWithBaseline(before, after);
      const own = findings.find((finding) => finding.message.startsWith(`${name}:`));

      expect(own).toEqual({
        kind: "worse",
        message: `${name}: baseline ${before.counters[name]}, now ${after.counters[name]}; it may only fall`,
      });
    },
  );

  test("every only-falls counter has a scenario above, and engines in packages is the only one that rises", () => {
    expect(Object.keys(worse).sort()).toEqual(
      GATE_COUNTERS.filter((counter) => counter.direction === "falls")
        .map((counter) => counter.name)
        .sort(),
    );
    expect(GATE_COUNTERS.filter((counter) => counter.direction === "rises").map((counter) => counter.name)).toEqual([
      "enginesInPackages",
    ]);
  });

  test("a fall of engines in packages is refused", () => {
    const packaged = { ...BASE, ...manifest("alpha", [{ id: "alpha" }]), "packages/provider-alpha/src/index.ts": "" };
    const before = measureFiles({}, {}, packaged).baseline;
    const after = measureFiles({}, {}, BASE).baseline;

    expect(compareWithBaseline(before, after).filter((finding) => finding.kind === "worse")).toEqual([
      { kind: "worse", message: "enginesInPackages: baseline 1, now 0; it may only rise" },
      {
        kind: "worse",
        message: "enginesInPackages.ids: alpha is in the baseline and no provider package serves it now",
      },
    ]);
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

  test("a new package is an improvement the baseline must take in, and equal measurements yield nothing", () => {
    const after = measureFiles({
      ...manifest("alpha", [{ id: "alpha" }]),
      "packages/provider-alpha/src/index.ts": "",
    }).baseline;

    expect(compareWithBaseline(measureFiles({}).baseline, after)).toEqual([
      { kind: "better", message: `enginesInPackages: baseline 0, now 1, an improvement; ${REGENERATE}` },
      { kind: "better", message: `enginesInPackages.ids: alpha is newly served by a provider package; ${REGENERATE}` },
    ]);
    expect(compareWithBaseline(after, after)).toEqual([]);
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
  return measure(tree(files), {
    inward: [],
    exceptions: [],
    nonEnginePackages: [],
    pathExceptions: [],
    secondConsumerPending: [],
    stampedMembers: [],
    neverConvertedSegments: [],
  });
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
      expect(GATE_COUNTERS.find((counter) => counter.name === name)?.direction).toBe("falls");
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
      "report contract.singleConsumerMembers.consumers {}",
      "report contract.secondConsumerPending.members {}",
      "report contract.branchForms.consumers {}",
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
    expect(Object.keys(parsed.counters as object)).toEqual(GATE_COUNTERS.map((counter) => counter.name));
    expect(Object.keys(parsed.ids as object)).toEqual([
      "coreHandwritten.engineIdsNamed",
      "enginesInPackages.ids",
      "nonEnginePackages.engineIdsNamed",
      "parity.openGapIds",
      "parity.closedGapIds",
      "coreSource.filesWithEngineInPathList",
      "contract.singleConsumerMemberNames",
      "contract.unclassifiedStampedMemberNames",
      "contract.smallestEngineMemberNames",
    ]);
    expect(GATE_COUNTERS.slice(-FORK_COUNTERS.length).map((counter) => counter.name)).toEqual([...FORK_COUNTERS]);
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
    expect(refusal(variant((copy) => delete copy.ids["enginesInPackages.ids"]))).toBe(
      `${BASELINE_FILE}: id list enginesInPackages.ids is missing${suffix}`,
    );
    expect(refusal(variant((copy) => delete copy.ids["nonEnginePackages.engineIdsNamed"]))).toBe(
      `${BASELINE_FILE}: id list nonEnginePackages.engineIdsNamed is missing${suffix}`,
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
    expect(refusal(variant((copy) => Object.assign(copy.ids, { "enginesInPackages.ids": [1] })))).toBe(
      `${BASELINE_FILE}: id list enginesInPackages.ids is not a list of strings${suffix}`,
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

  test("a ledger row is refused by name for an unknown surface, an engine not in a package, an open row with no closing item, or a closed row whose heldBy test is not in its file", () => {
    const measured = measureLedger([
      gapRow("weight"),
      gapRow("labels", { id: "beta/labels", engine: "beta" }),
      gapRow("icon", { closingItem: "" }),
      closedRow("colour", { heldBy: { file: HELD_FILE, test: "alpha draws" } }),
    ]);

    expect(measured.parity.refusals).toEqual([
      `${LEDGER}: gap alpha/weight names the surface weight, which the ledger's surfaces do not list`,
      `${LEDGER}: gap beta/labels names the engine beta, which no provider package of the tree serves`,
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
      `${LEDGER}: answer change alpha/port names the engine beta, which no provider package of the tree serves`,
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

  test("a new found row is admitted only when nothing else changes, and a new switch row only with its engine's first package", () => {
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

    const unpackaged = measureFiles(ledger([]), {}, { ...BASE, [HELD_FILE]: PACKAGED[HELD_FILE] as string }).baseline;
    const switched = measureLedger([gapRow("labels")]);
    expect(compareWithBaseline(unpackaged, switched.baseline, switched.parity.openRows)).toEqual([
      { kind: "better", message: `enginesInPackages: baseline 0, now 1, an improvement; ${REGENERATE}` },
      { kind: "admitted", message: `parity.openGaps: baseline 0, now 1, admitted for alpha/labels; ${REGENERATE}` },
      { kind: "better", message: `enginesInPackages.ids: alpha is newly served by a provider package; ${REGENERATE}` },
      {
        kind: "admitted",
        message: `parity.openGapIds: alpha/labels is a new switch gap the ledger admits; ${REGENERATE}`,
      },
    ]);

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
  function fakeIo(files: Files, committed: string | null) {
    const out = { written: [] as string[], log: [] as string[], error: [] as string[] };
    const io: Io = {
      list: () => Object.keys(files),
      read: tree(files).read,
      readBaseline: () => committed,
      writeBaseline: (text) => out.written.push(text),
      log: (line) => out.log.push(line),
      error: (line) => out.error.push(line),
    };
    return { io, out };
  }
  const SDK_ONLY: Files = { "packages/provider-sdk/src/index.ts": "" };
  /**
   * The engines the real exceptions name, declared or served by a provider package as the tree serves them, every real
   * exception's line planted in its file, and every real path exception's file.
   */
  function withExceptionLines(): Files {
    const files: Files = { ...SDK_ONLY };
    for (const entry of EXCEPTIONS) {
      files[entry.file] = `${files[entry.file] ?? ""}${entry.line}\n`;
      // An exception excepts only an engine's id, so each id it names is served by a provider package, as the tree
      // serves it.
      for (const id of entry.ids)
        Object.assign(files, manifest(id, [{ id }]), { [`packages/provider-${id}/src/index.ts`]: "" });
    }
    for (const entry of PATH_EXCEPTIONS) files[entry.file] = files[entry.file] ?? "";
    return files;
  }
  /** The engine alpha served by a provider package, and the test file a closed planted row is held by. */
  const PACKAGED_CLI: Files = {
    ...manifest("alpha", [{ id: "alpha" }]),
    "packages/provider-alpha/src/index.ts": "export {};\n",
    [HELD_FILE]: `test("${HELD_TITLE}", () => {});\n`,
  };
  const measureForCli = (files: Files) => measure(tree(files), REAL_LISTS);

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
      "packages/registry/ is neither an engine package (provider-<id>), a NON_ENGINE_PACKAGES entry nor the grant register, so no counter counts it",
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

  test("--write refuses a stamped member no entry names, after any stale entry, each list with its own closing sentence", () => {
    const schema = withEngineMembers({ heads: { type: "array", items: { type: "string" } } }, ["heads"]);
    const files = contractTree(
      { ...declaration("alpha", ["host"], { heads: ["top"] }), ...declaration("gamma", ["host"], { heads: [] }) },
      schema,
    );
    const { io, out } = fakeIo(files, null);

    expect(main(["--write"], io)).toBe(1);
    expect(out.written).toEqual([]);
    const stale = measureForCli(files).stale;
    expect(stale.length).toBeGreaterThan(0);
    expect(out.error).toEqual([
      ...stale,
      "The baseline is not rewritten: remove or correct each stale entry above.",
      ...measureForCli(files).stamped,
      "The baseline is not rewritten: make each stamped member above optional under the rule, or name it in STAMPED_MEMBERS.",
    ]);
    expect(out.error).toContain(
      "STAMPED_MEMBERS: engines[].heads is a required member 1 shipped engines or packages hold only at its none value [], and 1 state it; no entry names it: make it optional under the rule in $defs/engineDeclaration's description, or name it in STAMPED_MEMBERS with the rule test it fails and its probe",
    );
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
      ...GATE_COUNTERS.map((counter) => counter.name),
      ...REPORT_COUNTERS,
      "grantRegister.engineIdsNamed",
      "legacyForks.offersLegacyProvider.files",
      "legacyForks.legacyProviderType.files",
      "legacyForks.legacyConnection.files",
      "legacyForks.providerForm.files",
      "contract.singleConsumerMembers.consumers",
      "contract.secondConsumerPending.members",
      "contract.branchForms.consumers",
    ]);
    for (const line of out.log) expect(line.split(" ").length).toBe(3);
    expect(out.log[0]).toBe("gate enginesInPackages 0");
    const registerIds = (log: readonly string[]) =>
      log.find((line) => line.startsWith("report grantRegister.engineIdsNamed "));
    expect(registerIds(out.log)).toBe("report grantRegister.engineIdsNamed []");

    const listed = fakeIo({ ...BASE, ...register([legacyRow("postgres"), legacyRow("alpha")]) }, null);
    expect(main([], listed.io)).toBe(0);
    expect(registerIds(listed.out.log)).toBe('report grantRegister.engineIdsNamed ["alpha","postgres"]');

    // A planted branch form one engine states: the raw count, its single and every branch form with its consumers.
    const planted = fakeIo(
      contractTree(
        {
          ...declaration("libredb", ["host"]),
          ...declaration("postgres", ["host"], { slot: FORM }),
        },
        SLOT_SCHEMA,
      ),
      null,
    );
    expect(main([], planted.io)).toBe(0);
    expect(planted.out.log).toContain("report contract.singleConsumerMembers.raw 1");
    expect(planted.out.log).toContain(
      'report contract.singleConsumerMembers.consumers {"engines[].slot|form":"postgres"}',
    );
    expect(planted.out.log.at(-1)).toBe(
      'report contract.branchForms.consumers {"engines[].slot|fn":[],"engines[].slot|form":["postgres"]}',
    );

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
    const measured = measure({ files: io.list(), read: io.read }, REAL_LISTS);
    const committedText = io.readBaseline();
    if (committedText === null) throw new Error(`${BASELINE_FILE} is missing; ${REGENERATE}`);
    const committed = parseBaseline(committedText);

    for (const counter of GATE_COUNTERS) {
      console.log(
        `gate ${counter.name}: ${measured.baseline.counters[counter.name]} (baseline ${committed.counters[counter.name]}, ${counter.direction === "falls" ? "only falls" : "only rises"})`,
      );
    }
    for (const name of REPORT_COUNTERS) console.log(`report ${name}: ${measured.report[name]}`);
    console.log(
      `report grantRegister.engineIdsNamed: ${JSON.stringify(measured.reportIds["grantRegister.engineIdsNamed"])}`,
    );

    expect(measured.stale).toEqual([]);
    expect(measured.stamped).toEqual([]);
    expect(measured.unclassified).toEqual([]);
    expect(compareWithBaseline(committed, measured.baseline)).toEqual([]);
    expect(committedText === renderBaseline(measured.baseline) ? "exact" : `not exact: ${REGENERATE}`).toBe("exact");
  }, 10_000);

  test("hand-written core names no engine id outside the reviewed exceptions, and no core file carries one in its path outside the reviewed path exceptions", () => {
    const io = realIo(ROOT, path.join(ROOT, BASELINE_FILE));
    const measured = measure({ files: io.list(), read: io.read }, REAL_LISTS);

    // The floor, held here and not only by the baseline, which a write in review may raise.
    expect({
      lines: measured.baseline.counters["coreHandwritten.linesNamingAnEngine"],
      files: measured.baseline.counters["coreHandwritten.filesNamingAnEngine"],
      ids: measured.baseline.counters["coreHandwritten.distinctEngineIds"],
      paths: measured.baseline.counters["coreSource.filesWithEngineInPath"],
    }).toEqual({ lines: 0, files: 0, ids: 0, paths: 0 });
  }, 10_000);

  test("the committed ledger's rows each name an engine in enginesInPackages.ids", () => {
    const io = realIo(ROOT, path.join(ROOT, BASELINE_FILE));
    const measured = measure({ files: io.list(), read: io.read }, REAL_LISTS);
    const committed = JSON.parse(io.read(LEDGER)) as {
      gaps: { id: string; engine: string; state: string }[];
      answerChanges: { engine: string }[];
    };
    const packaged = measured.baseline.ids["enginesInPackages.ids"];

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
    const measured = measure({ files, read: io.read }, REAL_LISTS);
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
    const measured = measure({ files: io.list(), read: io.read }, REAL_LISTS);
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
