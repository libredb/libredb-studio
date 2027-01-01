/**
 * The composed admission (src/lib/provider-host/composed-admission.ts): the published library admits the packages its
 * build composed from the rows a module of its build holds, with no providers directory, no lock and no loader, and
 * refuses what boot's admission of a providers directory refuses, with the same codes and rules.
 *
 * Every package is planted: its manifest is the SDK's minimal manifest with an `acme...` engine id
 * (tests/helpers/package-catalog.ts), its record is built in memory, and its `load` answers a namespace the case
 * chooses; the parity case writes each namespace shape as an entry file under a scratch directory and imports it by
 * its file URL, once through the provider loader and once through the composed admission. No case awaits a timer: the
 * deadline case awaits the admission's own promise, then settles the load and awaits the promise its late port
 * resolves. No file mode, link or line ending is relied on, so every step is reached alike on Linux, macOS and Windows.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadPackage } from "@libredb/provider-loader";
import { PROVIDER_CONTRACT } from "@libredb/provider-sdk/calls";
import { languageDataSha256 } from "@libredb/provider-sdk/digests";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import {
  type ComposedLateSettle,
  type ComposedPackage,
  composedAdmission,
} from "@/lib/provider-host/composed-admission";
import { STUDIO_PACKAGE_NAME } from "@/lib/provider-host/admission-record";
import type { PackageName } from "@/lib/provider-host/provider-refusals";
import { acmereadData } from "../../../helpers/declared-agent-language";
import {
  type EditableEngine,
  packageRow,
  rawManifest,
  VALIDATOR,
  withStatementLanguageData,
  withStateDirectory,
} from "../../../helpers/package-catalog";
import { platformTimeoutMs } from "../../../helpers/platform-timeout";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

// Every admission compiles the manifest schema, a tenth of a second here, and one test makes up to five of them.
// A slow CI runner took nine seconds for one test.
setDefaultTimeout(platformTimeoutMs(40_000));

const scratch = scratchDirectory("libredb-composed-admission-");
let counter = 0;

afterAll(() => {
  removeScratch(scratch);
});

/** The implementation every planted record carries: the minimal manifest's calls. */
function impl(): Record<string, unknown> {
  const f = () => undefined;
  return { open: f, close: f, health: f, console: { execute: f }, monitoring: { panel: f } };
}

/** A case's own package name, engine id and digest. */
function names(): { name: string; engine: string; digest: string } {
  counter += 1;
  return {
    name: `@acme/provider-composed-${counter}`,
    engine: `acmecomposed${counter}`,
    digest: `sha256:${randomUUID().replaceAll("-", "").padEnd(64, "0")}`,
  };
}

/** A composed row of a planted package whose manifest is `manifest` and whose `load` answers `namespace`. */
function composed(
  own: { name: string; engine: string; digest: string },
  manifest: unknown,
  load: () => Promise<unknown>,
): ComposedPackage {
  return { name: own.name, version: "1.0.0", digest: own.digest, engines: [own.engine], manifest, load };
}

/** A planted package admitted as it is: its record's manifest a copy of its composed manifest. */
function plain(own = names(), edit: (manifest: ReturnType<typeof rawManifest>) => void = () => undefined) {
  const manifest = rawManifest(own.engine);
  edit(manifest);
  let loads = 0;
  const row = composed(own, manifest, async () => {
    loads += 1;
    return { default: { contract: "0.1", manifest: structuredClone(manifest), impl: impl() } };
  });
  return { own, row, loads: () => loads };
}

/** The options of a case: Studio's register, a deadline no case reaches but the deadline case, and a recording port. */
function options(settles: { pkg: PackageName; settle: ComposedLateSettle }[] = [], deadlineMs = 10_000) {
  return {
    deadlineMs,
    register: STUDIO_GRANT_REGISTER,
    onLateSettle: (pkg: PackageName, settle: ComposedLateSettle) => {
      settles.push({ pkg, settle });
    },
  };
}

/** The one refusal `rows` answer, as code and rule, failing when anything is admitted. */
async function refusalOf(rows: readonly ComposedPackage[]) {
  const answer = await composedAdmission(rows, options());
  expect(answer.admitted).toEqual([]);
  expect(answer.refused).toHaveLength(1);
  const [refused] = answer.refused;
  if (refused === undefined) throw new Error("no refusal");
  return refused;
}

describe("the composed admission admits", () => {
  test("an admitted composed package is answered frozen, bundled, with no directory", async () => {
    const { own, row, loads } = plain();
    const answer = await composedAdmission([row], options());
    expect(answer.refused).toEqual([]);
    expect(loads()).toBe(1);
    const [admitted] = answer.admitted;
    if (admitted === undefined) throw new Error("nothing admitted");
    expect([admitted.name, admitted.version, admitted.digest, admitted.directory, admitted.bundled]).toEqual([
      own.name,
      "1.0.0",
      own.digest,
      null,
      true,
    ]);
    expect(Object.isFrozen(admitted)).toBe(true);
    expect(Object.keys(admitted.record).sort()).toEqual(["contract", "functions", "impl", "manifest"]);
    expect(admitted.record.contract).toBe(PROVIDER_CONTRACT);
    expect(admitted.record.manifest).toBe(admitted.manifest);
    expect(admitted.manifest.engines.map(({ id }) => id)).toEqual([own.engine]);
    // The manifest is deep-frozen; the implementation and each of its segments are frozen in place.
    expect(Object.isFrozen(admitted.manifest.engines[0]?.connection)).toBe(true);
    expect(Object.isFrozen(admitted.record)).toBe(true);
    expect(Object.isFrozen(admitted.record.impl)).toBe(true);
    expect(Object.isFrozen(admitted.record.impl.console)).toBe(true);
    expect(Object.isFrozen(admitted.record.impl.monitoring)).toBe(true);
  });
});

describe("the composed admission refuses before the load", () => {
  test("a composed manifest of another contract is refused as PROVIDER_CONTRACT_UNSUPPORTED before the validator, and nothing is loaded", async () => {
    const { own, row, loads } = plain(names(), (manifest) => {
      manifest.contract = "9.0";
    });
    const refused = await refusalOf([row]);
    expect([refused.code, refused.refusal.rule, refused.name, refused.engines]).toEqual([
      "PROVIDER_CONTRACT_UNSUPPORTED",
      "contract-not-served",
      own.name,
      [own.engine],
    ]);
    expect(loads()).toBe(0);
  });

  test("a composed manifest the schema refuses is refused as PROVIDER_SCHEMA_INVALID, naming the first rule and its pointer and never a key", async () => {
    const key = `x${randomUUID().replaceAll("-", "")}`;
    const { row, loads } = plain(names(), (manifest) => {
      (manifest.engines[0] as Record<string, unknown>)[key] = true;
    });
    const verdict = VALIDATOR.validate(row.manifest);
    if (verdict.admitted) throw new Error("the planted manifest was admitted");
    const [first] = verdict.refusals;
    if (first === undefined || first.code !== "PROVIDER_SCHEMA_INVALID") throw new Error("no schema refusal");
    const refused = await refusalOf([row]);
    expect([refused.code, refused.refusal.rule, refused.refusal.pointer]).toEqual([
      "PROVIDER_SCHEMA_INVALID",
      first.rule,
      first.pointer,
    ]);
    expect(refused.refusal.sentence).not.toContain(key);
    expect(loads()).toBe(0);
  });

  test("a composed manifest naming a language Studio does not hold is refused as value-not-allowed at its pointer", async () => {
    const unheld = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const { row, loads } = plain(names(), (manifest) => {
      const { language } = (manifest.engines[0] as EditableEngine).editor as { language: Record<string, unknown> };
      language.queryLanguage = unheld;
    });
    const refused = await refusalOf([row]);
    expect([refused.code, refused.refusal.rule]).toEqual(["PROVIDER_SCHEMA_INVALID", "value-not-allowed"]);
    expect(refused.refusal.sentence).toContain("/engines/0/editor/language/queryLanguage");
    expect(refused.refusal.sentence).not.toContain(unheld);
    expect(loads()).toBe(0);
  });

  test("an explain format is admitted by its form: a composed manifest stating a format Studio holds nothing for is admitted", async () => {
    const format = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const { row } = plain(names(), (manifest) => {
      ((manifest.engines[0] as EditableEngine).editor as Record<string, unknown>).explainFormat = format;
    });
    const answer = await composedAdmission([row], options());
    expect(answer.refused).toEqual([]);
    expect(answer.admitted.map(({ manifest }) => manifest.engines[0]?.editor.explainFormat)).toEqual([format]);
  });

  test("a composed package under Studio's own package name, or serving an inherited name, is refused as PROVIDER_ID_COLLISION", async () => {
    const source = plain({ ...names(), name: STUDIO_PACKAGE_NAME });
    expect((await refusalOf([source.row])).refusal.rule).toBe("legacy-package");
    expect(source.loads()).toBe(0);

    const inherited = plain({ ...names(), engine: "constructor" });
    const refused = await refusalOf([inherited.row]);
    expect([refused.code, refused.refusal.rule]).toEqual(["PROVIDER_ID_COLLISION", "inherited-name"]);
    expect(inherited.loads()).toBe(0);
  });
});

describe("the composed admission's load", () => {
  test("a load that rejects is refused as import-threw, the thrown value answered as cause and absent from the sentence", async () => {
    const message = randomUUID();
    const own = names();
    const thrown = new Error(message);
    const refused = await refusalOf([composed(own, rawManifest(own.engine), () => Promise.reject(thrown))]);
    expect([refused.code, refused.refusal.rule]).toEqual(["PROVIDER_LOAD_FAILED", "import-threw"]);
    expect(refused.cause).toBe(thrown);
    expect(refused.refusal.sentence).toBe(
      `PROVIDER_LOAD_FAILED: ${own.name} 1.0.0: its entry threw while it was imported`,
    );
    expect(JSON.stringify(refused.refusal).includes(message)).toBe(false);
  });

  test("a load that settles after its deadline is refused as deadline-passed, and its late settle reaches the port once", async () => {
    const fulfilled = names();
    const rejected = names();
    let fulfil: (value: unknown) => void = () => undefined;
    let reject: (cause: unknown) => void = () => undefined;
    const settles: { pkg: PackageName; settle: ComposedLateSettle }[] = [];
    let reached: () => void = () => undefined;
    const bothReached = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const port = options([], 1);
    const answer = await composedAdmission(
      [
        composed(fulfilled, rawManifest(fulfilled.engine), () => new Promise((resolve) => (fulfil = resolve))),
        composed(rejected, rawManifest(rejected.engine), () => new Promise((_, refuse) => (reject = refuse))),
      ],
      {
        ...port,
        onLateSettle: (pkg, settle) => {
          settles.push({ pkg, settle });
          if (settles.length === 2) reached();
        },
      },
    );
    expect(answer.admitted).toEqual([]);
    expect(answer.refused.map(({ name, code, refusal }) => [name, code, refusal.rule, "cause" in refusal])).toEqual([
      [fulfilled.name, "PROVIDER_LOAD_FAILED", "deadline-passed", false],
      [rejected.name, "PROVIDER_LOAD_FAILED", "deadline-passed", false],
    ]);
    const lateCause = new Error(randomUUID());
    fulfil({ default: { contract: "0.1", manifest: rawManifest(fulfilled.engine), impl: impl() } });
    reject(lateCause);
    await bothReached;
    // Each late settle reaches the port once, the fulfilled one without its value, the rejected one with its cause.
    expect(settles).toEqual([
      { pkg: { name: fulfilled.name, version: "1.0.0" }, settle: { outcome: "fulfilled" } },
      { pkg: { name: rejected.name, version: "1.0.0" }, settle: { outcome: "rejected", cause: lateCause } },
    ]);
  });

  test("each namespace shape is refused by the composed admission with the reason the loader gives it", async () => {
    const traps: string[] = [];
    const shapes: Record<string, string> = {
      "default-missing": "export const named = 1;\n",
      "not-a-record": "export default [1];\n",
      "a class instance": "export default new (class Planted {})();\n",
      "interop-wrapper": "export default { __esModule: true, default: {} };\n",
      "a Proxy default": `const trapped = (trap) => (...args) => { globalThis[Symbol.for(${JSON.stringify(`libredb-test.trap.${randomUUID()}`)})] = trap; return Reflect[trap](...args); };\nexport default new Proxy({}, Object.fromEntries(["get", "has", "ownKeys", "getOwnPropertyDescriptor", "getPrototypeOf"].map((trap) => [trap, trapped(trap)])));\n`,
    };
    const answers: Record<string, [string | undefined, string | undefined]> = {};
    for (const [shape, source] of Object.entries(shapes)) {
      const own = names();
      const file = path.join(scratch, `${own.engine}.mjs`);
      fs.writeFileSync(file, source);
      traps.push(own.engine);
      // oxlint-disable-next-line no-await-in-loop -- one shape at a time, each loaded twice in order.
      const loaded = await loadPackage(file, { deadlineMs: 10_000, onLateSettle: () => undefined });
      // oxlint-disable-next-line no-await-in-loop -- one shape at a time.
      const refused = await refusalOf([composed(own, rawManifest(own.engine), () => import(pathToFileURL(file).href))]);
      answers[shape] = [loaded.loaded ? undefined : loaded.reason, refused.refusal.rule];
    }
    expect(answers).toEqual({
      "default-missing": ["default-missing", "default-missing"],
      "not-a-record": ["not-a-record", "not-a-record"],
      "a class instance": ["not-a-record", "not-a-record"],
      "interop-wrapper": ["interop-wrapper", "interop-wrapper"],
      "a Proxy default": ["not-a-record", "not-a-record"],
    });
    // No trap of the Proxy default ran, in the loader or in the composed admission.
    expect(
      Object.getOwnPropertySymbols(globalThis).filter((key) => key.description?.startsWith("libredb-test.trap.")),
    ).toEqual([]);
  });
});

describe("the composed admission's record", () => {
  test("a composed package whose record's manifest differs from its composed manifest is refused as manifest-differs", async () => {
    const own = names();
    const manifest = rawManifest(own.engine);
    const differing = structuredClone(manifest);
    (differing.engines[0] as Record<string, unknown>).displayName = "Acme Differs";
    const refused = await refusalOf([
      composed(own, manifest, async () => ({ default: { contract: "0.1", manifest: differing, impl: impl() } })),
    ]);
    expect([refused.code, refused.refusal.rule]).toEqual(["PROVIDER_RECORD_INVALID", "manifest-differs"]);
  });

  test("a composed package whose implementation or a segment is a Proxy is refused as record-proxy, and none of its traps runs", async () => {
    const ran: string[] = [];
    const handler = Object.fromEntries(
      ["get", "has", "ownKeys", "getOwnPropertyDescriptor", "getPrototypeOf", "isExtensible", "preventExtensions"].map(
        (trap) => [
          trap,
          (...args: unknown[]) => {
            ran.push(trap);
            return (Reflect as unknown as Record<string, (...a: unknown[]) => unknown>)[trap]?.(...args);
          },
        ],
      ),
    );
    const f = () => undefined;
    for (const proxied of [
      new Proxy(impl(), handler),
      { ...impl(), console: new Proxy({ execute: f }, handler) },
      { ...impl(), monitoring: new Proxy({ panel: f }, handler) },
    ]) {
      const own = names();
      const manifest = rawManifest(own.engine);
      // oxlint-disable-next-line no-await-in-loop -- one implementation at a time.
      const refused = await refusalOf([
        composed(own, manifest, async () => ({
          default: { contract: "0.1", manifest: structuredClone(manifest), impl: proxied },
        })),
      ]);
      expect([refused.code, refused.refusal.rule]).toEqual(["PROVIDER_RECORD_INVALID", "record-proxy"]);
    }
    expect(ran).toEqual([]);
  });

  test("a composed package whose record the SDK's check refuses is refused as PROVIDER_RECORD_INVALID, naming the rule", async () => {
    const own = names();
    const manifest = rawManifest(own.engine);
    const f = () => undefined;
    const refused = await refusalOf([
      composed(own, manifest, async () => ({
        default: {
          contract: "0.1",
          manifest: structuredClone(manifest),
          impl: { open: f, close: f, health: f, console: {}, monitoring: {} },
        },
      })),
    ]);
    expect([refused.code, refused.refusal.rule]).toEqual(["PROVIDER_RECORD_INVALID", "call-missing"]);
  });

  test("two composed packages serving one engine id are both refused by the engine-id set rule", async () => {
    const first = names();
    const second = { ...names(), engine: first.engine };
    const answer = await composedAdmission([plain(first).row, plain(second).row], options());
    expect(answer.admitted).toEqual([]);
    expect(answer.refused.map(({ name, code, refusal, engines }) => [name, code, refusal.rule, engines])).toEqual([
      [first.name, "PROVIDER_CATALOG_CONFLICT", "engine-id", [first.engine]],
      [second.name, "PROVIDER_CATALOG_CONFLICT", "engine-id", [first.engine]],
    ]);
    // Each refusal names the other package, which holds the id.
    const why = "it serves an engine id Studio's catalog or another package serves";
    expect(answer.refused.map(({ refusal }) => refusal.sentence)).toEqual([
      `PROVIDER_CATALOG_CONFLICT: ${first.name} 1.0.0: ${why}: ${second.name} 1.0.0`,
      `PROVIDER_CATALOG_CONFLICT: ${second.name} 1.0.0: ${why}: ${first.name} 1.0.0`,
    ]);
  });

  test("two composed packages granted one statement language by the register's rows are both refused, each naming the other", async () => {
    const language = `acme${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    // Each package's own data of the one name, so each row grants the language under its own data's digest.
    const granted = () => {
      const data = acmereadData(language);
      const { own, row } = plain(names(), (manifest) => {
        const engine = manifest.engines[0] as EditableEngine;
        engine.agent = { statementLanguage: language };
        withStatementLanguageData(engine, data);
      });
      const grants = { statementLanguage: language, languageSha256: languageDataSha256(data) };
      return { own, row, grant: packageRow({ ...own, version: row.version }, own.engine, grants) };
    };
    const first = granted();
    const second = granted();
    const answer = await composedAdmission([first.row, second.row], {
      ...options(),
      register: STUDIO_GRANT_REGISTER.withPackageRows([first.grant, second.grant]),
    });
    expect(answer.admitted).toEqual([]);
    const why = "it is granted a statement language Studio's catalog holds or another engine is granted";
    expect(answer.refused.map(({ refusal }) => refusal.sentence)).toEqual([
      `PROVIDER_CATALOG_CONFLICT: ${first.own.name} 1.0.0: ${why}: ${second.own.name} 1.0.0`,
      `PROVIDER_CATALOG_CONFLICT: ${second.own.name} 1.0.0: ${why}: ${first.own.name} 1.0.0`,
    ]);
  });

  test("two composed packages that state one state directory variable are both refused by the state-directory set rule", async () => {
    const first = plain(names(), withStateDirectory("acme-state", "ACME_STATE_ROOT"));
    const second = plain(names(), withStateDirectory("acme-other-state", "ACME_STATE_ROOT"));
    const quiet = plain();
    const answer = await composedAdmission([first.row, quiet.row, second.row], options());
    expect(answer.admitted.map(({ name }) => name)).toEqual([quiet.own.name]);
    expect(answer.refused.map(({ name, code, refusal }) => [name, code, refusal.rule])).toEqual([
      [first.own.name, "PROVIDER_CATALOG_CONFLICT", "state-directory"],
      [second.own.name, "PROVIDER_CATALOG_CONFLICT", "state-directory"],
    ]);
  });
});

/** The names of the overlay functions Studio binds, as `withSqlOverlay` states them, each once. */
const BOUND_NAMES = [
  "catalogColumns",
  "catalogIndexes",
  "catalogStatistics",
  "declaredSchema",
  "emailShapeTest",
  "digitRunShapeTest",
  "statisticsBuild",
] as const;

/**
 * `manifest`'s one engine as an SQL engine naming eight of the ten overlay functions Studio binds, its column and
 * relation composers one function under one name, changed by `change` on the dialect.
 */
function withSqlOverlay(
  manifest: ReturnType<typeof rawManifest>,
  change: (dialect: Record<string, Record<string, unknown>>) => void = () => undefined,
): ReturnType<typeof rawManifest> {
  const dialect: Record<string, Record<string, unknown>> = {
    catalogRead: {
      compose: {
        columns: "catalogColumns",
        relations: "catalogColumns",
        indexes: "catalogIndexes",
        statistics: "catalogStatistics",
      },
      declaredSchema: "declaredSchema",
    },
    planEstimate: { kind: "prefix", prefix: "EXPLAIN QUERY PLAN" },
    profileComposition: {
      shapeTests: { email: "emailShapeTest", digitRun: "digitRunShapeTest" },
      incomparableType: { source: "\\bjson\\b", flags: "i" },
    },
    statistics: { build: "statisticsBuild" },
  };
  (dialect as Record<string, unknown>).catalogCapture = null;
  change(dialect);
  (manifest.engines[0] as Record<string, unknown>).agent = {
    statementLanguage: "sql",
    overlay: { dialect },
  };
  return manifest;
}

/** An engine's function table of `names`, each a function answering its own name. */
function engineTable(names: readonly string[] = BOUND_NAMES): Record<string, () => string> {
  return Object.fromEntries(names.map((name) => [name, () => name]));
}

/** A composed row whose record carries `functions` beside the composed manifest's copy and the implementation. */
function withFunctions(own: ReturnType<typeof names>, manifest: ReturnType<typeof rawManifest>, functions: unknown) {
  let loads = 0;
  const row = composed(own, manifest, async () => {
    loads += 1;
    return { default: { contract: "0.1", manifest: structuredClone(manifest), impl: impl(), functions } };
  });
  return { row, loads: () => loads };
}

describe("the composed admission's function table", () => {
  test("a composed package whose function table lacks a name its manifest states, or exports one it does not state, is refused as the directory path refuses it", async () => {
    const missing = names();
    const missingRefused = await refusalOf([
      withFunctions(missing, withSqlOverlay(rawManifest(missing.engine)), {
        [missing.engine]: engineTable(BOUND_NAMES.filter((name) => name !== "statisticsBuild")),
      }).row,
    ]);
    expect([missingRefused.code, missingRefused.refusal.rule, missingRefused.refusal.more]).toEqual([
      "PROVIDER_RECORD_INVALID",
      "function-missing",
      0,
    ]);

    const undeclared = names();
    const undeclaredRefused = await refusalOf([
      withFunctions(undeclared, withSqlOverlay(rawManifest(undeclared.engine)), {
        [undeclared.engine]: engineTable([...BOUND_NAMES, "retryMatches"]),
      }).row,
    ]);
    expect([undeclaredRefused.code, undeclaredRefused.refusal.rule]).toEqual([
      "PROVIDER_RECORD_INVALID",
      "function-undeclared",
    ]);

    // With no table at all, every stated name is missing.
    const none = names();
    const noneRefused = await refusalOf([withFunctions(none, withSqlOverlay(rawManifest(none.engine)), undefined).row]);
    expect([noneRefused.refusal.rule, noneRefused.refusal.more]).toEqual(["function-missing", 7]);
  });

  test("a composed package's capture builder the manifest names is admitted with its function, refused as function-missing without it, and a function exported under no stated name is refused as function-undeclared", async () => {
    const withCapture = (manifest: ReturnType<typeof rawManifest>): ReturnType<typeof rawManifest> =>
      withSqlOverlay(manifest, (dialect) => {
        dialect.catalogCapture = { kinds: ["columns"], build: "captureBuild", kindWords: [] };
      });

    const stated = names();
    const answer = await composedAdmission(
      [
        withFunctions(stated, withCapture(rawManifest(stated.engine)), {
          [stated.engine]: engineTable([...BOUND_NAMES, "captureBuild"]),
        }).row,
      ],
      options(),
    );
    expect(answer.refused).toEqual([]);
    const [admitted] = answer.admitted;
    if (admitted === undefined) throw new Error("nothing admitted");
    expect(Object.keys(admitted.record.functions[stated.engine] ?? {}).sort()).toEqual(
      [...BOUND_NAMES, "captureBuild"].sort(),
    );

    const missing = names();
    const missingRefused = await refusalOf([
      withFunctions(missing, withCapture(rawManifest(missing.engine)), { [missing.engine]: engineTable() }).row,
    ]);
    expect([missingRefused.code, missingRefused.refusal.rule, missingRefused.refusal.more]).toEqual([
      "PROVIDER_RECORD_INVALID",
      "function-missing",
      0,
    ]);

    const undeclared = names();
    const undeclaredRefused = await refusalOf([
      withFunctions(undeclared, withSqlOverlay(rawManifest(undeclared.engine)), {
        [undeclared.engine]: engineTable([...BOUND_NAMES, "captureBuild"]),
      }).row,
    ]);
    expect([undeclaredRefused.code, undeclaredRefused.refusal.rule]).toEqual([
      "PROVIDER_RECORD_INVALID",
      "function-undeclared",
    ]);
  });

  test("an admitted composed package's function table is Studio's own null-prototype frozen copy, so a later write to the package's table is never called", async () => {
    const own = names();
    const packageTable = { [own.engine]: engineTable() };
    const { row } = withFunctions(own, withSqlOverlay(rawManifest(own.engine)), packageTable);
    const answer = await composedAdmission([row], options());
    expect(answer.refused).toEqual([]);
    const [admitted] = answer.admitted;
    if (admitted === undefined) throw new Error("nothing admitted");
    expect(Object.keys(admitted.record).sort()).toEqual(["contract", "functions", "impl", "manifest"]);
    const studioTable = admitted.record.functions;
    const studioEngine = studioTable[own.engine] as Record<string, unknown>;
    expect([Object.getPrototypeOf(studioTable), Object.getPrototypeOf(studioEngine)]).toEqual([null, null]);
    expect([Object.isFrozen(studioTable), Object.isFrozen(studioEngine)]).toEqual([true, true]);
    expect(Object.keys(studioEngine).sort()).toEqual([...BOUND_NAMES].sort());
    const original = packageTable[own.engine]?.catalogColumns;
    expect(studioEngine.catalogColumns).toBe(original);
    // The package's own table was never frozen: a write after admission reaches its object and not Studio's copy.
    (packageTable[own.engine] as Record<string, unknown>).catalogColumns = () => "replaced";
    (packageTable[own.engine] as Record<string, unknown>).added = () => "added";
    expect(studioEngine.catalogColumns).toBe(original);
    expect(Object.hasOwn(studioEngine, "added")).toBe(false);

    // A package naming no overlay function is admitted with an empty table for each of its engines.
    const { own: bare, row: bareRow } = plain();
    const bareAnswer = await composedAdmission([bareRow], options());
    const [bareAdmitted] = bareAnswer.admitted;
    if (bareAdmitted === undefined) throw new Error("nothing admitted");
    expect(Object.keys(bareAdmitted.record.functions)).toEqual([bare.engine]);
    expect(Object.keys(bareAdmitted.record.functions[bare.engine] ?? { missing: true })).toEqual([]);
  });

  test("a composed package whose function table or an engine's table in it is a Proxy is refused as record-proxy, and none of its traps runs", async () => {
    const ran: string[] = [];
    const handler = Object.fromEntries(
      ["get", "has", "ownKeys", "getOwnPropertyDescriptor", "getPrototypeOf", "isExtensible", "preventExtensions"].map(
        (trap) => [
          trap,
          (...args: unknown[]) => {
            ran.push(trap);
            return (Reflect as unknown as Record<string, (...a: unknown[]) => unknown>)[trap]?.(...args);
          },
        ],
      ),
    );
    for (const table of [
      (engine: string) => new Proxy({ [engine]: engineTable() }, handler),
      (engine: string) => ({ [engine]: new Proxy(engineTable(), handler) }),
    ]) {
      const own = names();
      // oxlint-disable-next-line no-await-in-loop -- one table at a time.
      const refused = await refusalOf([
        withFunctions(own, withSqlOverlay(rawManifest(own.engine)), table(own.engine)).row,
      ]);
      expect([refused.code, refused.refusal.rule]).toEqual(["PROVIDER_RECORD_INVALID", "record-proxy"]);
      expect(refused.refusal.sentence).toBe(
        `PROVIDER_RECORD_INVALID: ${own.name} 1.0.0: its record's implementation or function table is a Proxy`,
      );
    }
    expect(ran).toEqual([]);
  });
});
