/**
 * The legacy adapter's open (src/lib/provider-host/legacy-adapter/open.ts), which builds a legacy provider through the
 * generated legacy provider index (src/lib/db/engine-catalog/legacy-providers.generated.ts), and each legacy engine's
 * build, declared in its entry module, which constructs its class with the arguments the open passed it before the
 * index.
 *
 * The open module is read with the TypeScript parser for the modules it imports. The index's rows and each row's build
 * are read with tests/helpers/legacy-provider-builds.ts; every entry module the index names is replaced by a module of
 * recording builds, so an open reads which build it called and with what, and no driver loads. Each record opens the
 * census connection of its engine (tests/helpers/census-connection.ts). The core scan lists files with git and parses
 * each candidate, so a `new` of a legacy class anywhere in core fails here. No file mode, link or line ending is relied
 * on: the same step is reached on every platform.
 */
// oxlint-disable no-await-in-loop -- each open is read from the calls it alone recorded, so the opens run one at a time.
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { censusConnection } from "../../../helpers/census-connection";
import { censusOf } from "../../../helpers/engine-census";
import {
  exportedNames,
  legacyProviderBuild,
  legacyProviderRows,
  LEGACY_PROVIDERS_INDEX,
} from "../../../helpers/legacy-provider-builds";
import { legacyEngineIds } from "../../../helpers/shipped-engines";
import { admittedFor, admittedManifest } from "../../../helpers/package-catalog";
import {
  isCorePath,
  isProviderPath,
  isSourcePath,
  moduleSpecifiers,
  resolveSpecifier,
  SCANNED_ROOTS,
} from "../db/provider-imports/scan";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");
const OPEN_MODULE = "src/lib/provider-host/legacy-adapter/open.ts";

const ROWS = legacyProviderRows();

/** A call a recording build saw: the export it stands in for, its arguments and what it answered. */
interface BuildCall {
  readonly exportName: string;
  readonly args: readonly unknown[];
  readonly built: object;
}

const calls: BuildCall[] = [];

/** A build standing in for `exportName` that records each call and answers a fresh object. */
function recordingBuild(exportName: string): (...args: unknown[]) => object {
  return (...args: unknown[]) => {
    const built = { exportName };
    calls.push({ exportName, args, built });
    return built;
  };
}

const namesBySpecifier = new Map<string, Set<string>>();
for (const { specifier, exportName } of ROWS) {
  namesBySpecifier.set(specifier, (namesBySpecifier.get(specifier) ?? new Set<string>()).add(exportName));
}
for (const [specifier, names] of namesBySpecifier) {
  mock.module(specifier, () => Object.fromEntries([...names].map((name) => [name, recordingBuild(name)])));
}

const { openLegacyEngine } = await import("@/lib/provider-host/legacy-adapter/open");
const { LEGACY_ENGINES } = await import("@/lib/provider-host/legacy-adapter/records");
const { LEGACY_ENGINE_IDS } = await import("@/lib/provider-host/legacy-adapter/identity");
const { egressDecision } = await import("@/lib/db/egress-decision");
const { trustMaterial } = await import("@/lib/db/trust-material");
const { stateDirectoryRoot } = await import("@/lib/db/provider-files");
const { STUDIO_GRANT_REGISTER } = await import("@/lib/db/claim-grants");
const { composeServerCatalog } = await import("@/lib/db/server-catalog-compose");
const { quoteTypeId } = await import("@/lib/db/type-id");
type EngineRecord = import("@/lib/db/server-catalog").EngineRecord;
type DatabaseConnection = import("@/lib/types").DatabaseConnection;
type DatabaseType = import("@/lib/types").DatabaseType;

/**
 * A state directory planted on a legacy record for the open's host root: the open reads the record it is handed, so a
 * copy of a legacy record carrying this declaration holds the step whether or not a shipped legacy record declares one.
 */
const PLANTED_STATE_DIRECTORY = Object.freeze({ name: "acme-legacy-state", environment: "ACME_LEGACY_STATE_ROOT" });

/** Every listed file of the working tree: tracked, and untracked but not ignored. */
function listedFiles(): string[] {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file !== "" && existsSync(path.join(ROOT, file)));
}

afterEach(() => {
  calls.length = 0;
});

describe("the legacy adapter's open", () => {
  test("the open imports no provider module and names no engine: it builds through the generated legacy provider index", () => {
    const text = readFileSync(path.join(ROOT, OPEN_MODULE), "utf8");
    const listed = new Set(listedFiles());
    const resolved = moduleSpecifiers(text).map((specifier) => resolveSpecifier(OPEN_MODULE, specifier, listed));
    expect(resolved.filter((resolution) => resolution.kind === "file" && isProviderPath(resolution.path))).toEqual([]);
    expect(resolved).toContainEqual({ kind: "file", path: LEGACY_PROVIDERS_INDEX });

    const source = ts.createSourceFile(OPEN_MODULE, text, ts.ScriptTarget.Latest, true);
    const cases: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCaseClause(node)) cases.push(node.getText(source));
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(cases).toEqual([]);
  });

  test("the open loads each legacy engine's build from the module the index names and calls it with the connection's copy, the options, the build context and the host, answering what it builds", async () => {
    expect(ROWS.map(({ id }) => id)).toEqual([...LEGACY_ENGINE_IDS].sort());
    const exportOf = new Map(ROWS.map(({ id, exportName }) => [id, exportName]));

    for (const [id, engine] of LEGACY_ENGINES) {
      for (const owner of [undefined, "owner-a"]) {
        calls.length = 0;
        const connection = { ...censusConnection(id as DatabaseType), queryTimeout: 4321 } as DatabaseConnection;
        const execution = {
          allowExternalFileAccess: true,
          readOnly: false,
          ...(owner !== undefined && { owner, ownerPoolMax: 2 }),
        };
        const options = { pool: { min: 1, max: 9 } };
        const provider = await openLegacyEngine(engine, connection, execution, options);

        expect(calls.map(({ exportName }) => exportName)).toEqual([exportOf.get(id) as string]);
        const [call] = calls as [BuildCall];
        expect(provider).toBe(call.built as never);
        expect(call.args).toHaveLength(4);
        const copy = call.args[0] as DatabaseConnection;
        expect(copy).not.toBe(connection);
        expect([copy.id, copy.type, copy.queryTimeout]).toEqual([connection.id, connection.type, 4321]);
        expect(call.args[1]).toEqual({
          pool: owner === undefined ? { min: 1, max: 9 } : { min: 0, max: 2 },
          queryTimeout: 4321,
        });
        const context = call.args[2] as Record<string, unknown>;
        expect(context).not.toBe(execution);
        expect(Object.keys(context).sort()).toEqual([...Object.keys(execution), "egress", "trust"].sort());
        expect(context).toMatchObject(execution);
        expect(context.egress).toBe(egressDecision());
        expect(context.trust).toBe(engine.connection.readsTrustMaterial ? trustMaterial() : undefined);
        // The host: frozen, holding the root of the state directory the record declares, or undefined where it
        // declares none.
        const host = call.args[3] as Record<string, unknown>;
        expect(Object.isFrozen(host)).toBe(true);
        expect(Object.keys(host)).toEqual(["stateDirectory"]);
        const declared = engine.stateDirectory;
        expect([id, host.stateDirectory]).toEqual([
          id,
          declared === null ? undefined : stateDirectoryRoot(declared, id as DatabaseType),
        ]);
      }
    }

    // A legacy record declaring a state directory, planted, so the host's root is read, not only its absence: the
    // variable's absolute path where it is set, the storage location's default where it is not.
    const [first] = [...LEGACY_ENGINES.values()] as [EngineRecord];
    const planted = Object.freeze({ ...first, stateDirectory: PLANTED_STATE_DIRECTORY }) as EngineRecord;
    const id = planted.id as string as DatabaseType;
    const variable = PLANTED_STATE_DIRECTORY.environment;
    const absolute = path.resolve(ROOT, "..", `acme-legacy-state-${randomUUID()}`);
    try {
      for (const value of [absolute, undefined]) {
        if (value === undefined) delete process.env[variable];
        else process.env[variable] = value;
        calls.length = 0;
        await openLegacyEngine(planted, { ...censusConnection(id) } as DatabaseConnection, {}, {});
        const [call] = calls as [BuildCall];
        const host = call.args[3] as Record<string, unknown>;
        expect(Object.isFrozen(host)).toBe(true);
        const expected = value ?? stateDirectoryRoot(PLANTED_STATE_DIRECTORY, id);
        expect([value, host.stateDirectory]).toEqual([value, expected]);
        expect(typeof host.stateDirectory === "string" && path.isAbsolute(host.stateDirectory)).toBe(true);
      }
    } finally {
      delete process.env[variable];
    }
  });

  test("each legacy engine's build constructs one class its entry module exports, a distinct class per engine, with the arguments it took before the index, and no core module constructs one", () => {
    const builds = new Map(ROWS.map((row) => [row.id, legacyProviderBuild(row)]));
    for (const row of ROWS) {
      const { className, args } = builds.get(row.id) as { className: string; args: readonly string[] };
      expect(exportedNames(row.path).has(className)).toBe(true);
      // The arguments each build passes its constructor, as its engine's census states them.
      const { count, contextAt } = censusOf(row.id).legacyBuildArguments;
      expect([row.id, args.length]).toEqual([row.id, count]);
      expect(args.slice(0, 2)).toEqual(["connection", "options"]);
      if (contextAt !== null) expect([row.id, args[contextAt]]).toEqual([row.id, "context"]);
      else expect([row.id, args.includes("context")]).toEqual([row.id, false]);
      // Every argument after the options that is not the execution context is an empty object literal.
      expect([row.id, args.slice(2).filter((arg) => arg !== "context")]).toEqual([
        row.id,
        args
          .slice(2)
          .filter((arg) => arg !== "context")
          .map(() => "{}"),
      ]);
    }
    const classes = [...builds.values()].map(({ className }) => className);
    expect(new Set(classes).size).toBe(legacyEngineIds().length);

    // No core module constructs one of the legacy classes: every construction is a build in its provider's module.
    const named = new RegExp(`\\bnew (${classes.join("|")})\\b`);
    const listed = listedFiles().filter(
      (file) => isSourcePath(file) && isCorePath(file) && SCANNED_ROOTS.some((root) => file.startsWith(`${root}/`)),
    );
    const constructing = new Set<string>();
    for (const file of listed) {
      const text = readFileSync(path.join(ROOT, file), "utf8");
      if (!named.test(text)) continue;
      const visit = (node: ts.Node): void => {
        if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && classes.includes(node.expression.text)) {
          constructing.add(file);
        }
        ts.forEachChild(node, visit);
      };
      visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
    }
    expect([...constructing]).toEqual([]);
  });

  test("the legacy adapter's open refuses, as a host defect, a record that offers no legacy provider and a connection whose type is not the record's id, before anything is built", async () => {
    const log = spyOn(console, "log");
    try {
      const pkg = composeServerCatalog(
        [admittedFor("acme-legacy-open", admittedManifest("acmelegacyopen"))],
        [],
        STUDIO_GRANT_REGISTER,
      ).engines.get("acmelegacyopen") as EngineRecord;
      const packageConnection = { id: "p", name: "p", type: "acmelegacyopen" } as never;
      const noProvider = await openLegacyEngine(pkg, packageConnection, {}, {}).catch((error: unknown) => error);
      expect((noProvider as Error).constructor).toBe(Error);
      expect((noProvider as Error).message).toContain(quoteTypeId("acmelegacyopen"));

      // The connection of another type is the planted engine's: LibreDB is the one legacy engine left (#3177).
      const [first] = [...LEGACY_ENGINES.values()] as [EngineRecord];
      const mismatch = await openLegacyEngine(first, packageConnection, {}, {}).catch((error: unknown) => error);
      expect((mismatch as Error).constructor).toBe(Error);
      expect((mismatch as Error).message).toContain(quoteTypeId(first.id));
      expect((mismatch as Error).message).toContain(quoteTypeId("acmelegacyopen"));

      expect(calls).toEqual([]);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
