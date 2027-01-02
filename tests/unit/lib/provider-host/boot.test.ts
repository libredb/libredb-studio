/**
 * Boot admission (src/lib/provider-host/boot.ts): the providers lock is read once per process, each package it verified
 * is admitted in package-name order, the order the lock's read answers, one at a time, under the import deadline, the
 * catalog's set rules run over every admitted package, only the packages they keep are registered, and the server's
 * engine catalog is installed; a refused package is logged once by its sentence and its engines answer as unavailable.
 * A lock that cannot be read stops the boot with exit 1 and a named line, and so does a boot with no providers directory
 * set, which reads nothing.
 *
 * Every package is written by the test into a scratch directory under the system's temporary directory, each case with
 * package names and engine ids of its own, because the loader's registry has no reset; this file runs in its own
 * process (tests/run-tests.ts). The late-settle case waits on the log line its settle writes, never on a timer. Paths
 * are joined with `path.join` from the scratch directory's real path, so the case reaches the same step on every
 * platform; no case depends on file modes or links.
 */
// oxlint-disable no-await-in-loop -- each boot runs after the one before, on purpose: every case reads the process's one registry.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { admitted } from "@libredb/provider-loader";
import { parseGrantRegister, type RegisterGrants } from "@/lib/grant-register";
import { MANIFEST_SCHEMA_SHA256 } from "@libredb/provider-sdk/manifest";
import { MANIFEST_SCHEMA_TEXT } from "@libredb/provider-sdk/manifest-schema";
import { STUDIO_GRANT_REGISTER, UNGRANTED_SSH_TUNNEL_SENTENCE } from "@/lib/db/claim-grants";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { languageDataSha256 } from "@libredb/provider-sdk/digests";
import { editorLanguageOfTabType, tabTypeOf } from "@/lib/catalog/editor-facts";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import { templateGenerators } from "@/lib/db/query-generators/request-template";
import {
  forgetServerCatalog,
  notInUseEngines,
  serverCatalogBooting,
  serverCatalogBootUnfinished,
  serverCatalogInstalled,
  servedEngineRefusal,
  servedEngines,
  serverEngine,
} from "@/lib/db/server-catalog";
import * as compose from "@/lib/db/server-catalog-compose";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { logger } from "@/lib/logger";
import { McpCatalogBootUnfinishedError, mcpStatementSurface } from "@/lib/mcp/tools/statement-arms";
import * as admission from "@/lib/provider-host/admission";
import {
  admitBundledProvidersAtBoot,
  admitProvidersAtBoot,
  bootAdmission,
  PROVIDER_IMPORT_DEADLINE_MS,
} from "@/lib/provider-host/boot";
import { decideEngines, engineChoice, forgetEngineChoice } from "@/lib/provider-host/engine-choice";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import { forgetPackageDirectories, packagesInStack } from "@/lib/provider-host/package-directories";
import { type ProviderPackageState, providerPackageStates } from "@/lib/provider-host/package-states";
import { adoptInstalledProvidersDirectory, forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import {
  forgetProviderInstallOutcome,
  providerInstallOutcome,
  recordProviderInstallOutcome,
} from "@/lib/provider-install/install-outcome";
import type { NewestSet } from "@/lib/provider-install/newest-set";
import { choiceDocument } from "@/lib/provider-install/set";
import * as providersLock from "@/lib/provider-host/providers-lock";
import type { LockEntry } from "@/lib/provider-host/providers-lock-format";
import {
  lockEntryOf,
  removeScratch,
  scratchDirectory,
  writeArtifact,
  writeLock,
} from "../../../helpers/provider-artifacts";
import { acmereadData } from "../../../helpers/declared-agent-language";
import {
  type EditableEngine,
  type EditableManifest,
  manifestGrants,
  packageRow,
  rawManifest,
  withDeclaredFields,
  withStateDirectory,
  withStatementLanguageData,
  withSqlWritingFacts,
  withUrlForm,
} from "../../../helpers/package-catalog";
import { platformTimeoutMs } from "../../../helpers/platform-timeout";
import { RESERVED_PACKAGES } from "../../../helpers/reserved-packages";

// Every boot compiles the manifest schema, a tenth of a second here, and one test makes up to four of them.
// At the speed of a slow CI runner two of these tests take more than five seconds.
setDefaultTimeout(platformTimeoutMs(40_000));

/** The banner's advice line: the channels that serve the lock command, and nothing else. */
const ADVICE =
  " Write the lock with npx @libredb/studio providers lock --dir <absolute directory>, or with libredb-studio providers lock --dir <absolute directory> in an image (bun run providers:lock -- --dir <absolute directory> in a checkout of Studio), or unset LIBREDB_PROVIDERS_DIR.";

/** The bundled lock's banner advice line: who writes the bundled providers directory. */
const BUNDLED_ADVICE =
  " LIBREDB_BUNDLED_PROVIDERS_DIR is set by Studio's launcher to the providers/ directory its payload builder wrote (bun dev and bun start write one in a checkout of Studio); reinstall Studio or rebuild its payload.";

/** The banner of a boot with no providers directory set: what is missing, who sets it, and how to set it by hand. */
const NO_DIRECTORY_BANNER = [
  " LibreDB Studio cannot start: no providers directory is set, so it would serve no engine",
  " LIBREDB_BUNDLED_PROVIDERS_DIR names the providers/ directory beside server.js, and each of Studio's launchers sets it (bun dev and bun start set it in a checkout of Studio).",
  ' Where server.js is started without a launcher, set it to that directory\'s absolute path, for example from the extracted tarball: LIBREDB_BUNDLED_PROVIDERS_DIR="$PWD/providers" node server.js',
];

const scratch = scratchDirectory("libredb-boot-");
let counter = 0;
const originalDirectory = process.env.LIBREDB_PROVIDERS_DIR;
const originalBundledDirectory = process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
const originalEnabled = process.env.LIBREDB_ENABLED_PROVIDERS;

afterAll(() => {
  removeScratch(scratch);
});

beforeEach(() => {
  forgetServerCatalog();
  forgetEngineChoice();
  delete process.env.LIBREDB_ENABLED_PROVIDERS;
  forgetProvidersDirectory();
  delete process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
});

afterEach(() => {
  forgetServerCatalog();
  forgetEngineChoice();
  if (originalEnabled === undefined) delete process.env.LIBREDB_ENABLED_PROVIDERS;
  else process.env.LIBREDB_ENABLED_PROVIDERS = originalEnabled;
  forgetProvidersDirectory();
  if (originalDirectory === undefined) delete process.env.LIBREDB_PROVIDERS_DIR;
  else process.env.LIBREDB_PROVIDERS_DIR = originalDirectory;
  if (originalBundledDirectory === undefined) delete process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
  else process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = originalBundledDirectory;
});

/** What a case writes of one package. */
interface Spec {
  /** Statements run before the record is exported, on `manifest` and `record`. */
  readonly edit?: string;
  /** The whole entry, in place of the record's. */
  readonly source?: string;
  /** A change to the manifest's one engine. */
  readonly engine?: (engine: Record<string, Record<string, unknown>>) => void;
  /** A change to the whole manifest, after the engine's. */
  readonly manifest?: (manifest: EditableManifest) => void;
  /** The engine id the package serves, in place of the case's own. */
  readonly id?: string;
  /** A grant its lock entry holds for its engine: these members, every other at `packageRow`'s restrictive value. */
  readonly grants?: Partial<RegisterGrants>;
  /** A grant its manifest states for its engine, in the same form as `grants`. */
  readonly manifestGrants?: Partial<RegisterGrants>;
  /** Files the package holds besides its manifest and entry, by package-relative path. */
  readonly files?: Readonly<Record<string, string>>;
  /** The integrity its lock entry holds as a `registry` entry; a `local` entry where left out. */
  readonly integrity?: string;
  /** Its entry, in place of `dist/index.mjs`. */
  readonly entry?: string;
  /** The package's name, in place of the case's own. */
  readonly name?: string;
  /** The reserved engine ids its lock entry hands to it. */
  readonly reservedEngines?: readonly string[];
}

/** A sha512 integrity in npm's form, for a `registry` lock entry. */
const INTEGRITY = `sha512-${Buffer.alloc(64, 0x3c).toString("base64")}`;

/** A package of the case's own name and engine id, and the digest its lock entry pins. */
interface Written {
  readonly name: string;
  readonly id: string;
  readonly digest: string;
}

/** A new empty providers directory. */
function freshProviders(): string {
  counter += 1;
  const providers = path.join(scratch, `providers-${counter}`);
  fs.mkdirSync(providers, { recursive: true });
  return providers;
}

/** The entry module exporting a record of `manifest`. */
function entrySource(manifest: unknown, edit = ""): string {
  return [
    "const f = () => {};",
    `const manifest = ${JSON.stringify(manifest)};`,
    'const record = { contract: "0.1", manifest, impl: { open: f, close: f, health: f, console: { execute: f }, monitoring: { panel: f } } };',
    edit,
    "export default record;",
    "",
  ].join("\n");
}

/** Writes each package of `specs` into `providers` and a lock pinning every one, and answers their names. */
function writePackages(providers: string, specs: readonly Spec[]): Written[] {
  const written = specs.map((spec) => {
    counter += 1;
    const name = spec.name ?? `acme-boot-${counter}`;
    const id = spec.id ?? `acmeboot${counter}`;
    const manifest = rawManifest(id);
    spec.engine?.(manifest.engines[0] as Record<string, Record<string, unknown>>);
    spec.manifest?.(manifest);
    const entry = spec.entry ?? "dist/index.mjs";
    (manifest.runtime as Record<string, unknown>).entry = entry;
    if (spec.manifestGrants !== undefined) {
      const { grants } = packageRow({ name, version: "1.0.0", digest: "" }, id, spec.manifestGrants);
      (manifest.engines[0] as Record<string, unknown>).grants = { grants: manifestGrants(grants) };
    }
    const pkg = {
      name,
      version: "1.0.0",
      engines: manifest.engines.map((engine) => engine.id as string),
      entry,
      files: {
        [MANIFEST_FILE_NAME]: `${JSON.stringify(manifest, null, 2)}\n`,
        [entry]: spec.source ?? entrySource(manifest, spec.edit),
        ...spec.files,
      },
    };
    writeArtifact(providers, pkg);
    const { grants, integrity, reservedEngines } = spec;
    return { name, id, pkg, grants, integrity, handed: reservedEngines === undefined ? {} : { reservedEngines } };
  });
  const entries = written.map(({ id, pkg, grants, integrity, handed }): LockEntry => {
    const local = { ...lockEntryOf(providers, pkg), ...handed };
    const entry: LockEntry = integrity === undefined ? local : { ...local, source: "registry", integrity };
    return grants === undefined
      ? entry
      : { ...entry, grants: [{ engine: id, grants: packageRow(entry, id, grants).grants }] };
  });
  writeLock(providers, entries);
  return written.map(({ name, id }, index) => ({ name, id, digest: entries[index].digest }));
}

/** The log calls of every level, each as its message and its second argument. */
function spyLogs() {
  return {
    info: spyOn(logger, "info").mockImplementation(() => {}),
    warn: spyOn(logger, "warn").mockImplementation(() => {}),
    error: spyOn(logger, "error").mockImplementation(() => {}),
    restore() {
      this.info.mockRestore();
      this.warn.mockRestore();
      this.error.mockRestore();
    },
  };
}

/** The line boot names each claim an operator grant loosens with. */
const LOOSENED = "An operator grant loosens a claim of a provider package";

/** The line boot names each operator package whose manifest states grants with, once. */
const NOT_READ =
  "A provider package's manifest grants are not read: a package of the operator's providers directory is granted by its lock entry, written with providers lock --grants";

/** The line boot names each reserved engine id an operator package serves without its lock handing it over with. */
const RESERVED =
  "A package of the operator's providers directory serves an engine id reserved for another package, and its lock does not hand the id to it. It is served; the next providers lock refuses it until the row is in the file named with --reserved-engines";

/** Each LibreDB package with an engine id reserved for it, from the generated file. */
const RESERVED_IDS = RESERVED_PACKAGES.map(({ name, engines }) => ({ name, id: engines[0] as string }));

/** A LibreDB package and its engine id no case used before, since the loader's registry keeps what a case admitted. */
function unusedReserved(): { readonly name: string; readonly id: string } {
  const next = RESERVED_IDS.shift();
  if (next === undefined) throw new Error("every reserved engine id is used");
  return next;
}

/** The boot line `message` begins every package line with: its code, name and version. */
const named = (code: string, pkg: Written) => `${code}: ${pkg.name} 1.0.0: `;

/** Why a package is refused by the set rule `fence-alias`, before the packages that hold the name. */
const FENCE_ALIAS =
  "it states a fence alias Studio's catalog or another package states, or one that names another engine, or it serves an engine id another package states as a fence alias";

/** The name the engine `id` is served under, or the kind `serverEngine` answers for an engine it does not serve. */
function servedBy(id: string): string {
  const answer = serverEngine(id);
  return answer.kind === "served" ? answer.engine.source.name : answer.kind;
}

describe("boot admission of the bundled and the operator's providers directories", () => {
  test("boot admits the bundled directory's packages before the operator's, and refuses an operator package serving a bundled package's engine", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const [shipped] = writePackages(bundled, [{}]) as [Written];
    // The operator's own package is one the provider installer fetched: its log line names the registry source.
    const [own, taker] = writePackages(operator, [{ integrity: INTEGRITY }, { id: shipped.id }]) as [Written, Written];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(logs.info.mock.calls.filter(([message]) => message === "A provider package was admitted")).toEqual([
        [
          "A provider package was admitted",
          {
            route: "provider-boot",
            package: `${shipped.name} 1.0.0`,
            engines: shipped.id,
            directory: "bundled",
            source: "local",
          },
        ],
        [
          "A provider package was admitted",
          {
            route: "provider-boot",
            package: `${own.name} 1.0.0`,
            engines: own.id,
            directory: "operator",
            source: "registry",
          },
        ],
      ]);
      expect(logs.warn.mock.calls.map(([message]) => message).filter((line) => line.includes(taker.name))).toEqual([
        `${named("PROVIDER_ID_COLLISION", taker)}it serves an engine id a package of Studio's bundled providers directory serves: ${shipped.name} 1.0.0`,
      ]);
    } finally {
      logs.restore();
    }
    expect(servedBy(shipped.id)).toBe(shipped.name);
    expect(servedBy(own.id)).toBe(own.name);
  });

  test("a package of the bundled providers directory is served as bundled, and one of the operator's is not", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const [shipped] = writePackages(bundled, [{}]) as [Written];
    const [own] = writePackages(operator, [{}]) as [Written];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
    } finally {
      logs.restore();
    }
    const bundledOf = (id: string) => {
      const answer = serverEngine(id);
      return answer.kind === "served" ? answer.engine.source.package?.bundled : answer.kind;
    };
    expect(bundledOf(shipped.id)).toBe(true);
    expect(bundledOf(own.id)).toBe(false);
  });

  test("a bundled package's declared native addon is admitted, and the same package in the operator's directory is refused", async () => {
    // An empty file named `.node`: no step before the import reads it, and the entry does not load it.
    const native: Spec = {
      manifest: (manifest) => {
        (manifest.runtime as Record<string, unknown>).native = [
          {
            package: "acme-native",
            version: "1.0.0",
            targets: [{ os: "linux", cpu: "x64", libc: "glibc", file: "dist/acme.node" }],
            nodeApi: 8,
          },
        ];
      },
      files: { "dist/acme.node": "" },
    };
    const bundled = freshProviders();
    const operator = freshProviders();
    const [shipped] = writePackages(bundled, [native]) as [Written];
    const [own] = writePackages(operator, [native]) as [Written];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(logs.warn.mock.calls.map(([message]) => message).filter((line) => line.includes("acme-boot-"))).toEqual([
        `${named("PROVIDER_NATIVE_UNSUPPORTED", own)}its directory holds a native addon, a .node file, which this Studio does not admit yet`,
      ]);
    } finally {
      logs.restore();
    }
    expect(servedBy(shipped.id)).toBe(shipped.name);
    expect(servedBy(own.id)).not.toBe(own.name);
  });

  test("the VS Code backend's boot admits Studio's bundled providers directory alone, and reads no operator directory", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const [shipped] = writePackages(bundled, [{}]) as [Written];
    const [own] = writePackages(operator, [{}]) as [Written];
    // An operator lock refused as a whole: a boot that read it would exit 1.
    fs.writeFileSync(path.join(operator, "providers.lock.json"), "{");
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const exit = spyOn(process, "exit").mockImplementation((() => {}) as typeof process.exit);
    const read = spyOn(providersLock, "readBundledProvidersLock");
    const operatorRead = spyOn(providersLock, "readProvidersLock");
    const logs = spyLogs();
    try {
      expect(await admitBundledProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(read.mock.calls.map(([directory]) => directory)).toEqual([bundled]);
      expect(operatorRead).not.toHaveBeenCalled();
      expect(exit.mock.calls.length).toBe(0);
      expect(logs.info.mock.calls.filter(([message]) => message === "A provider package was admitted")).toEqual([
        [
          "A provider package was admitted",
          {
            route: "provider-boot",
            package: `${shipped.name} 1.0.0`,
            engines: shipped.id,
            directory: "bundled",
            source: "local",
          },
        ],
      ]);
      // Once installed, a second boot reads nothing.
      expect(await admitBundledProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(read.mock.calls.length).toBe(1);
    } finally {
      exit.mockRestore();
      read.mockRestore();
      operatorRead.mockRestore();
      logs.restore();
    }
    expect(servedBy(shipped.id)).toBe(shipped.name);
    expect(servedBy(own.id)).toBe("refused");

    // With no bundled directory set, it exits 1 with the banner of a boot with no providers directory and reads no
    // lock, although the operator's directory is set: that boot never reads it.
    forgetServerCatalog();
    forgetProvidersDirectory();
    delete process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
    const exits: (number | undefined)[] = [];
    const refusedExit = spyOn(process, "exit").mockImplementation(((code?: number) => {
      exits.push(code);
    }) as typeof process.exit);
    const banner = spyOn(console, "error").mockImplementation(() => {});
    const unread = [spyOn(providersLock, "readProvidersLock"), spyOn(providersLock, "readBundledProvidersLock")];
    const unreadLogs = spyLogs();
    let printed = "";
    try {
      expect(await admitBundledProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(false);
      printed = banner.mock.calls.flat().join("\n");
      expect(unread.map((spy) => spy.mock.calls.length)).toEqual([0, 0]);
    } finally {
      refusedExit.mockRestore();
      banner.mockRestore();
      for (const spy of unread) spy.mockRestore();
      unreadLogs.restore();
    }
    expect(exits).toEqual([1]);
    expect(printed.split("\n")).toEqual(expect.arrayContaining(NO_DIRECTORY_BANNER));
    expect([serverCatalogInstalled(), serverCatalogBooting()]).toEqual([false, true]);
  });

  test("a bundled providers lock refused as a whole exits 1 with a line naming the bundled lock", async () => {
    const cases: [string, (providers: string) => void, string][] = [
      [
        "a bundled directory that does not exist",
        (p) => fs.rmSync(p, { recursive: true }),
        "the providers directory does not exist",
      ],
      [
        "a bundled lock that is not JSON",
        (p) => fs.writeFileSync(path.join(p, "providers.lock.json"), "{"),
        "the lock is not UTF-8 JSON without a byte order mark",
      ],
      [
        "a bundled lock whose entry holds a grant",
        (p) => writePackages(p, [{ grants: { agentExecution: true } }]),
        "bundled-lock-grant at /entries/0/grants: the lock of Studio's bundled providers directory carries no grant, since a bundled package's grants are its manifest's",
      ],
    ];
    for (const [label, make, why] of cases) {
      forgetServerCatalog();
      forgetProvidersDirectory();
      const bundled = freshProviders();
      make(bundled);
      const operator = freshProviders();
      writePackages(operator, [{}]);
      process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
      process.env.LIBREDB_PROVIDERS_DIR = operator;
      const exits: (number | undefined)[] = [];
      const exit = spyOn(process, "exit").mockImplementation(((code?: number) => {
        exits.push(code);
      }) as typeof process.exit);
      const banner = spyOn(console, "error").mockImplementation(() => {});
      const read = spyOn(providersLock, "readBundledProvidersLock");
      const operatorRead = spyOn(providersLock, "readProvidersLock");
      const logs = spyLogs();
      let answer: boolean;
      let printed = "";
      try {
        answer = await admitProvidersAtBoot(MODULE_MCP_TOOLS);
        printed = banner.mock.calls.flat().join("\n");
        // The operator's lock is never read once the bundled one is refused.
        expect([label, read.mock.calls.map(([directory]) => directory), operatorRead.mock.calls.length]).toEqual([
          label,
          [bundled],
          0,
        ]);
      } finally {
        exit.mockRestore();
        banner.mockRestore();
        read.mockRestore();
        operatorRead.mockRestore();
        logs.restore();
      }
      expect([label, answer, exits]).toEqual([label, false, [1]]);
      const lines = printed.split("\n");
      expect(lines).toContain(" LibreDB Studio cannot start: its bundled providers lock is invalid");
      expect(lines).toContain(` PROVIDER_LOCK_INVALID: ${path.join(bundled, "providers.lock.json")}: ${why}`);
      expect(lines).toContain(BUNDLED_ADVICE);
      expect(printed).not.toContain(ADVICE);
      expect([label, serverCatalogInstalled(), serverCatalogBooting()]).toEqual([label, false, true]);
    }
  });

  test("a set rule refuses the operator's claimant alone, and the bundled package is served", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const alias = `acmealias${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const withAlias = (engine: Record<string, Record<string, unknown>>) => {
      engine.editor.fenceAliases = [alias];
    };
    const [shipped] = writePackages(bundled, [{ engine: withAlias }]) as [Written];
    // Its engine id is reserved for another package: refused for another name, it serves nothing the warning could name.
    const [claimant, quiet] = writePackages(operator, [{ id: unusedReserved().id, engine: withAlias }, {}]) as [
      Written,
      Written,
    ];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const lines = logs.warn.mock.calls.map(([message]) => message);
      expect(lines).toEqual([`${named("PROVIDER_CATALOG_CONFLICT", claimant)}${FENCE_ALIAS}: ${shipped.name} 1.0.0`]);
    } finally {
      logs.restore();
    }
    expect(providerPackageStates().flatMap((pkg) => pkg.reservedWithoutLine)).toEqual([]);
    expect<unknown>(serverEngine(claimant.id)).toEqual({
      kind: "unavailable",
      id: claimant.id,
      codes: ["PROVIDER_CATALOG_CONFLICT"],
    });
    expect(servedBy(shipped.id)).toBe(shipped.name);
    expect(servedBy(quiet.id)).toBe(quiet.name);
  });

  test("an operator's package with no alias whose engine id is a bundled package's alias is refused alone, by a sentence that says so", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const alias = `acmealias${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const withAlias = (engine: Record<string, Record<string, unknown>>) => {
      engine.editor.fenceAliases = [alias];
    };
    const [shipped] = writePackages(bundled, [{ engine: withAlias }]) as [Written];
    const [claimant, quiet] = writePackages(operator, [{ id: alias }, {}]) as [Written, Written];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const lines = logs.warn.mock.calls.map(([message]) => message).filter((line) => line.includes("CATALOG"));
      expect(lines).toEqual([`${named("PROVIDER_CATALOG_CONFLICT", claimant)}${FENCE_ALIAS}: ${shipped.name} 1.0.0`]);
      expect(lines.join(" ")).not.toContain(alias);
    } finally {
      logs.restore();
    }
    expect(servedBy(alias)).toBe("unavailable");
    expect(servedBy(shipped.id)).toBe(shipped.name);
    expect(servedBy(quiet.id)).toBe(quiet.name);
  });

  test("a bundled package's manifest grants are its engine's register row, and a bundled lock entry with grants is refused", async () => {
    const bundled = freshProviders();
    const language = `acme${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const data = [acmereadData(language), acmereadData(language), acmereadData(language)] as const;
    const stating = (index: 0 | 1 | 2) => (engine: Record<string, Record<string, unknown>>) => {
      engine.agent = { statementLanguage: language };
      withStatementLanguageData(engine as EditableEngine, data[index]);
    };
    const granting = (index: 0 | 1 | 2) => ({
      statementLanguage: language,
      languageSha256: languageDataSha256(data[index]),
    });
    // Two packages whose manifests grant each the one statement language name: the set rules read both grants.
    const [first, second, exposed, plain] = writePackages(bundled, [
      { engine: stating(0), manifestGrants: granting(0) },
      { engine: stating(1), manifestGrants: granting(1) },
      { manifestGrants: { agentExecution: true } },
      {},
    ]) as [Written, Written, Written, Written];
    const logs = spyLogs();
    let answer: Awaited<ReturnType<typeof bootAdmission>>;
    try {
      answer = await bootAdmission(
        { bundled, operator: null },
        PROVIDER_IMPORT_DEADLINE_MS,
        STUDIO_GRANT_REGISTER,
        MODULE_MCP_TOOLS,
      );
      // A bundled grant is LibreDB's review shipped with Studio: no claim of it is named.
      expect(logs.warn.mock.calls.filter(([message]) => message === LOOSENED)).toEqual([]);
    } finally {
      logs.restore();
    }
    if (!answer.read) throw new Error("the lock written here is refused");
    expect(answer.refused.map(({ name, code }) => `${name} ${code}`)).toEqual([
      `${first.name} PROVIDER_CATALOG_CONFLICT`,
      `${second.name} PROVIDER_CATALOG_CONFLICT`,
    ]);
    expect(answer.admitted.map(({ name }) => name)).toEqual([exposed.name, plain.name]);
    // The answered register holds the manifest's row: composing with it grants what the same row in a register grants.
    const row = packageRow({ ...exposed, version: "1.0.0" }, exposed.id, { agentExecution: true });
    const grantsOf = (register: Parameters<typeof compose.composeServerCatalog>[2], id = exposed.id) =>
      compose.composeServerCatalog(answer.admitted, answer.refused, register).engines.get(id)?.grants;
    expect(answer.register.rowFor({ package: row.package, engine: exposed.id })).toEqual(row);
    expect(grantsOf(answer.register)).toEqual(grantsOf(STUDIO_GRANT_REGISTER.withPackageRows([row])));
    expect([grantsOf(answer.register)?.agentExecution, grantsOf(STUDIO_GRANT_REGISTER)?.agentExecution]).toEqual([
      true,
      false,
    ]);
    // A bundled package whose manifest states no grant reads every claim at its restrictive value.
    expect(grantsOf(answer.register, plain.id)).toEqual(grantsOf(STUDIO_GRANT_REGISTER, plain.id));

    // A grant of its language under another language data's digest grants no language.
    const restated = freshProviders();
    const [stale] = writePackages(restated, [{ engine: stating(2), manifestGrants: granting(0) }]) as [Written];
    const reviewed = freshProviders();
    const [current] = writePackages(reviewed, [{ engine: stating(2), manifestGrants: granting(2) }]) as [Written];
    const languageGrants = async (providers: string, pkg: Written) => {
      const quiet = spyLogs();
      try {
        const read = await bootAdmission(
          { bundled: providers, operator: null },
          PROVIDER_IMPORT_DEADLINE_MS,
          STUDIO_GRANT_REGISTER,
          MODULE_MCP_TOOLS,
        );
        if (!read.read) throw new Error("the lock written here is refused");
        const grants = compose
          .composeServerCatalog(read.admitted, read.refused, read.register)
          .engines.get(pkg.id)?.grants;
        return grants?.statementLanguage;
      } finally {
        quiet.restore();
      }
    };
    expect([await languageGrants(restated, stale), await languageGrants(reviewed, current)]).toEqual([null, language]);

    // The VS Code backend's boot composes the same grant.
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = freshProviders();
    const [served] = writePackages(process.env.LIBREDB_BUNDLED_PROVIDERS_DIR, [
      { manifestGrants: { agentExecution: true } },
    ]) as [Written];
    const vscode = spyLogs();
    try {
      expect(await admitBundledProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
    } finally {
      vscode.restore();
    }
    const record = serverEngine(served.id);
    if (record.kind !== "served") throw new Error(`${served.id} answered ${record.kind}`);
    expect(record.engine.grants.agentExecution).toBe(true);

    // A bundled lock entry that holds a grant is refused by pointer before any import: one source per bundled engine.
    const locked = freshProviders();
    const imports = spyOn(admission, "admitPackage");
    const lockedNames = writePackages(locked, [{}, { grants: { agentExecution: true } }]).map(({ name }) => name);
    // The lock lists its entries by name: the pointer is the granted entry's place in that order.
    const grantedAt = [...lockedNames].sort().indexOf(lockedNames[1] as string);
    try {
      const refusedLock = await bootAdmission(
        { bundled: locked, operator: null },
        PROVIDER_IMPORT_DEADLINE_MS,
        STUDIO_GRANT_REGISTER,
        MODULE_MCP_TOOLS,
      );
      expect(
        refusedLock.read
          ? "read"
          : [refusedLock.directory, refusedLock.refusal.code, refusedLock.refusal.rule, refusedLock.refusal.pointer],
      ).toEqual(["bundled", "PROVIDER_LOCK_INVALID", "bundled-lock-grant", `/entries/${grantedAt}/grants`]);
      expect(imports).not.toHaveBeenCalled();
    } finally {
      imports.mockRestore();
    }
  });

  test("a bundled manifest grant the register's code rules refuse stops the boot, naming the package", async () => {
    const bundled = freshProviders();
    const [refused] = writePackages(bundled, [{ manifestGrants: { decidesAlone: true } }]) as [Written];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    const logs = spyLogs();
    let thrown: unknown;
    try {
      await admitProvidersAtBoot(MODULE_MCP_TOOLS);
    } catch (error) {
      thrown = error;
    } finally {
      logs.restore();
    }
    expect(thrown).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toContain(`${refused.name} 1.0.0`);
    expect(message).toContain("package-language-unreviewed");
    expect((thrown as Error).cause).toBeInstanceOf(Error);
    expect([serverCatalogInstalled(), serverCatalogBootUnfinished()]).toEqual([false, true]);
  });

  test("an operator package's manifest grants are not read, and boot names the package once", async () => {
    const operator = freshProviders();
    const [unread, locked, plain] = writePackages(operator, [
      { manifestGrants: { agentExecution: true } },
      { manifestGrants: { agentExecution: true }, grants: { agentExecution: true } },
      {},
    ]) as [Written, Written, Written];
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const notRead = logs.warn.mock.calls.filter(([message]) => message === NOT_READ);
      expect(notRead).toEqual(
        [unread, locked].map((pkg) => [NOT_READ, { route: "provider-boot", package: `${pkg.name} 1.0.0` }]),
      );
      // The operator's lock grant is read as m6-14 built it: each claim it loosens is named.
      expect(logs.warn.mock.calls.filter(([message]) => message === LOOSENED)).toEqual(
        ["agentExecution", "serverLevelAtAdmission"].map((claim) => [
          LOOSENED,
          { route: "provider-boot", package: `${locked.name} 1.0.0`, engine: locked.id, claim },
        ]),
      );
    } finally {
      logs.restore();
    }
    const grantsOf = (pkg: Written) => {
      const record = serverEngine(pkg.id);
      if (record.kind !== "served") throw new Error(`${pkg.id} answered ${record.kind}`);
      return record.engine.grants;
    };
    // The manifest's grant is not read: the engine reads every claim as one no grant names.
    expect(grantsOf(unread)).toEqual(grantsOf(plain));
    expect([grantsOf(unread).agentExecution, grantsOf(locked).agentExecution]).toEqual([false, true]);
  });

  test("a package serving an engine id reserved for another one is served, and named with the row its lock lacks", async () => {
    const [ours, other] = [unusedReserved(), unusedReserved()];
    const operator = freshProviders();
    const [without, handed, plain] = writePackages(operator, [
      { id: ours.id },
      { id: other.id, reservedEngines: [other.id] },
      {},
    ]) as [Written, Written, Written];
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      // Once for the id, and nothing for the one the lock hands over.
      expect(logs.warn.mock.calls).toEqual([
        [
          RESERVED,
          {
            route: "provider-boot",
            package: `${without.name} 1.0.0`,
            engine: ours.id,
            reservedFor: [ours.name],
            row: `{"package":"${without.name}","engine":"${ours.id}"}`,
          },
        ],
      ]);
    } finally {
      logs.restore();
    }
    expect([servedBy(ours.id), servedBy(plain.id)]).toEqual([without.name, plain.name]);
    expect(servedBy(other.id)).toBe(handed.name);
    const reserved = new Map(providerPackageStates().map((pkg) => [pkg.name, pkg.reservedWithoutLine]));
    expect([without, handed, plain].map(({ name }) => reserved.get(name))).toEqual([
      [{ engine: ours.id, reservedFor: [ours.name] }],
      [],
      [],
    ]);
  });

  test("our own package serves its reserved engine id from the operator's directory with no row and no line", async () => {
    const ours = unusedReserved();
    const operator = freshProviders();
    writePackages(operator, [ours]);
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(logs.warn.mock.calls).toEqual([]);
    } finally {
      logs.restore();
    }
    expect(servedBy(ours.id)).toBe(ours.name);
    expect(providerPackageStates().map((pkg) => pkg.reservedWithoutLine)).toEqual([[]]);
  });

  test("a row does not displace a bundled package: the operator's is refused with it and without it, with no line about the reservation", async () => {
    for (const handed of [false, true]) {
      const [ours, other] = [unusedReserved(), unusedReserved()];
      forgetServerCatalog();
      forgetProvidersDirectory();
      const bundled = freshProviders();
      const operator = freshProviders();
      // A bundled package under another name is not judged for a reserved id either.
      writePackages(bundled, [ours, { id: other.id }]);
      const [taker] = writePackages(operator, [{ id: ours.id, ...(handed ? { reservedEngines: [ours.id] } : {}) }]) as [
        Written,
      ];
      process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
      process.env.LIBREDB_PROVIDERS_DIR = operator;
      const logs = spyLogs();
      try {
        // oxlint-disable-next-line no-await-in-loop -- one boot after another, each over its own directories.
        expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
        expect(logs.warn.mock.calls.map(([message]) => message)).toEqual([
          `${named("PROVIDER_ID_COLLISION", taker)}it serves an engine id a package of Studio's bundled providers directory serves: ${ours.name} 1.0.0`,
        ]);
      } finally {
        logs.restore();
      }
      expect(servedBy(ours.id)).toBe(ours.name);
      const states = providerPackageStates();
      expect(states.find(({ name }) => name === taker.name)?.refusal?.rule).toBe("bundled-package");
      expect(states.flatMap((pkg) => pkg.reservedWithoutLine)).toEqual([]);
    }
  });

  test("a row does not displace our own package in the operator's directory: both are refused with it, and ours serves once the other is out", async () => {
    const ours = unusedReserved();
    const operator = freshProviders();
    const [own, taker] = writePackages(operator, [ours, { id: ours.id, reservedEngines: [ours.id] }]) as [
      Written,
      Written,
    ];
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const refusals = providerPackageStates().map(({ name, refusal }) => [name, refusal?.code, refusal?.rule]);
      expect(new Map(refusals.map(([name, ...why]) => [name, why]))).toEqual(
        new Map([own, taker].map(({ name }) => [name, ["PROVIDER_ID_COLLISION", "shared-engine"]])),
      );
      expect(servedBy(ours.id)).toBe("unavailable");

      forgetServerCatalog();
      forgetProvidersDirectory();
      fs.rmSync(path.join(operator, taker.name), { recursive: true });
      writePackages(operator, [ours]);
      process.env.LIBREDB_PROVIDERS_DIR = operator;
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
    } finally {
      logs.restore();
    }
    expect(servedBy(ours.id)).toBe(ours.name);
    expect(providerPackageStates().map(({ name, state }) => [name, state])).toEqual([[ours.name, "admitted"]]);
  });

  test("each claim an operator grant loosens is named once at boot", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const [shipped] = writePackages(bundled, [{ manifestGrants: { agentExecution: true } }]) as [Written];
    // Beside agent execution, the row's `serverLevelWithoutDatabase: false` loosens the admission's server-level check.
    const [granted, plain] = writePackages(operator, [{ grants: { agentExecution: true } }, {}]) as [Written, Written];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const named = logs.warn.mock.calls.filter(([message]) => message === LOOSENED);
      expect(named).toEqual(
        ["agentExecution", "serverLevelAtAdmission"].map((claim) => [
          LOOSENED,
          { route: "provider-boot", package: `${granted.name} 1.0.0`, engine: granted.id, claim },
        ]),
      );
    } finally {
      logs.restore();
    }
    for (const pkg of [shipped, granted]) {
      const record = serverEngine(pkg.id);
      if (record.kind !== "served") throw new Error(`${pkg.id} answered ${record.kind}`);
      expect(record.engine.grants.agentExecution).toBe(true);
    }
    // A package no lock grants stays restrictive.
    const restrictive = serverEngine(plain.id);
    if (restrictive.kind !== "served") throw new Error(`${plain.id} answered ${restrictive.kind}`);
    expect([restrictive.engine.grants.agentExecution, restrictive.engine.grants.serverLevelAtAdmission]).toEqual([
      false,
      { field: null },
    ]);
  });

  test("a package engine offers an SSH tunnel exactly where its composed grant takes it, from a bundled manifest or an operator's lock entry", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const [shipped] = writePackages(bundled, [{ manifestGrants: { sshTunnel: null } }]) as [Written];
    const [granted, unread, plain] = writePackages(operator, [
      { grants: { sshTunnel: null } },
      { manifestGrants: { sshTunnel: null } },
      {},
    ]) as [Written, Written, Written];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
    } finally {
      logs.restore();
    }
    const tunnel = (pkg: Written) => {
      const record = serverEngine(pkg.id);
      if (record.kind !== "served") throw new Error(`${pkg.id} answered ${record.kind}`);
      return [record.engine.offers.sshTunnel, record.engine.grants.sshTunnel];
    };
    expect(tunnel(shipped)).toEqual([true, null]);
    expect(tunnel(granted)).toEqual([true, null]);
    // An operator package's manifest grant is not read, so it keeps the refusal a package no lock grants keeps.
    expect(tunnel(unread)).toEqual([false, UNGRANTED_SSH_TUNNEL_SENTENCE]);
    expect(tunnel(plain)).toEqual([false, UNGRANTED_SSH_TUNNEL_SENTENCE]);
  });

  test("boot records each package's state by its lock entry: directory, digest, refusal code and rule, grant source, loosened claims and native addon", async () => {
    // An empty file named `.node`: no step before the import reads it, and the entry does not load it.
    const native: Spec = {
      manifest: (manifest) => {
        (manifest.runtime as Record<string, unknown>).native = [
          {
            package: "acme-native",
            version: "1.0.0",
            targets: [{ os: "linux", cpu: "x64", libc: "glibc", file: "dist/acme.node" }],
            nodeApi: 8,
          },
        ];
      },
      files: { "dist/acme.node": "" },
    };
    const bundled = freshProviders();
    const operator = freshProviders();
    const [shipped, nativeShipped] = writePackages(bundled, [{ manifestGrants: { agentExecution: true } }, native]) as [
      Written,
      Written,
    ];
    const [granted, taker, nativeOwn] = writePackages(operator, [
      { grants: { agentExecution: true }, integrity: INTEGRITY },
      { id: shipped.id, integrity: INTEGRITY },
      native,
    ]) as [Written, Written, Written];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
    } finally {
      logs.restore();
    }
    const loosened = ["agentExecution", "serverLevelAtAdmission"];
    const state = (
      directory: "bundled" | "operator",
      pkg: Written,
      fields: Partial<ProviderPackageState>,
    ): ProviderPackageState => ({
      directory,
      name: pkg.name,
      version: "1.0.0",
      engines: [pkg.id],
      digest: pkg.digest,
      state: "admitted",
      refusal: null,
      source: "local",
      grantSource: directory === "bundled" ? "manifest" : "lock",
      loosenedClaims: [],
      reservedWithoutLine: [],
      nativeAddon: false,
      ...fields,
    });
    // Each directory's packages in package-name order, the order its lock's read answers; the bundled directory's first.
    const byName = (a: ProviderPackageState, b: ProviderPackageState) => (a.name < b.name ? -1 : 1);
    expect(providerPackageStates()).toEqual([
      ...[
        state("bundled", shipped, { loosenedClaims: [{ engine: shipped.id, claims: loosened }] }),
        state("bundled", nativeShipped, { nativeAddon: true }),
      ].sort(byName),
      ...[
        state("operator", granted, { loosenedClaims: [{ engine: granted.id, claims: loosened }], source: "registry" }),
        // Refused by its lock's read: no digest and no listing were verified, and its source is its lock entry's.
        state("operator", taker, {
          source: "registry",
          engines: [shipped.id],
          digest: null,
          state: "refused",
          refusal: { code: "PROVIDER_ID_COLLISION", rule: "bundled-package" },
          nativeAddon: null,
        }),
        state("operator", nativeOwn, {
          state: "refused",
          refusal: { code: "PROVIDER_NATIVE_UNSUPPORTED", rule: "native-file" },
          nativeAddon: true,
        }),
      ].sort(byName),
    ]);
  });

  test("a lock grant whose key the handed register already holds is thrown as duplicate-key", async () => {
    // A lock grant is an operator's: the bundled lock holds none.
    const providers = freshProviders();
    const [only] = writePackages(providers, [{ grants: { exposable: true } }]) as [Written];
    const register = STUDIO_GRANT_REGISTER.withPackageRows([
      packageRow({ ...only, version: "1.0.0" }, only.id, { exposable: true }),
    ]);
    const logs = spyLogs();
    let thrown: unknown;
    try {
      await bootAdmission({ bundled: null, operator: providers }, PROVIDER_IMPORT_DEADLINE_MS, register, []);
    } catch (error) {
      thrown = error;
    } finally {
      logs.restore();
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain("duplicate-key");
  });
});

describe("boot admission", () => {
  test("a refused package leaves Studio running without its engines, named once by code", async () => {
    const providers = freshProviders();
    const [good, tampered] = writePackages(providers, [{}, {}]) as [Written, Written];
    fs.appendFileSync(path.join(providers, tampered.name, "1.0.0", "dist", "index.mjs"), " ");
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const lines = logs.warn.mock.calls.map(([message]) => message);
      expect(lines.filter((line) => line.includes(tampered.name))).toEqual([
        `${named("PROVIDER_DIGEST_MISMATCH", tampered)}its files differ from the digest its lock entry pins`,
      ]);
      expect(logs.warn.mock.calls.find(([message]) => message.includes(tampered.name))?.[1]).toEqual({
        route: "provider-boot",
      });
      expect(logs.info.mock.calls.filter(([message]) => message === "A provider package was admitted")).toEqual([
        [
          "A provider package was admitted",
          {
            route: "provider-boot",
            package: `${good.name} 1.0.0`,
            engines: good.id,
            directory: "operator",
            source: "local",
          },
        ],
      ]);
    } finally {
      logs.restore();
    }
    expect(servedBy(good.id)).toBe(good.name);
    expect<unknown>(serverEngine(tampered.id)).toEqual({
      kind: "unavailable",
      id: tampered.id,
      codes: ["PROVIDER_DIGEST_MISMATCH"],
    });
    expect(admitted().map((entry) => entry.name)).toContain(good.name);
    expect(admitted().map((entry) => entry.name)).not.toContain(tampered.name);
  });

  test("boot hands admission Studio's held names: a package stating a Monaco language Studio does not hold is refused and logged with its sentence", async () => {
    const providers = freshProviders();
    // A generated name of the Monaco id's form, so it is no engine id and no editor language Studio holds.
    const monacoId = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const [unheld] = writePackages(providers, [
      {
        engine: (engine) => {
          (engine.editor.language as Record<string, unknown>).monacoId = monacoId;
        },
      },
    ]) as [Written];
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(logs.warn.mock.calls.filter(([message]) => message.includes(unheld.name))).toEqual([
        [
          `${named("PROVIDER_SCHEMA_INVALID", unheld)}its manifest is not one the provider contract admits: value-not-allowed at /engines/0/editor/language/monacoId`,
          { route: "provider-boot" },
        ],
      ]);
    } finally {
      logs.restore();
    }
    expect<unknown>(serverEngine(unheld.id)).toEqual({
      kind: "unavailable",
      id: unheld.id,
      codes: ["PROVIDER_SCHEMA_INVALID"],
    });
  });

  test("a package's own query dialect is admitted at boot and served with its row, its tabs opening under its name", async () => {
    const providers = freshProviders();
    // Every name is generated or read from Studio's held editor languages at run time: the own dialect and its
    // template's member names are of their forms and no engine id or dialect of Studio's; the editor is JSON's, which
    // Studio holds of its own, with its accent. A bundled dialect's name stated with another row, refused
    // as a conflict, had LibreDB's dialect as its last subject (#3182); the set rule is held in server-catalog.test.ts.
    const generated = () => `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const monacoId = "json";
    const languageOf = (queryLanguage: string) => ({
      queryLanguage,
      monacoId,
      accent: HELD_EDITOR_LANGUAGES[monacoId].accent,
    });
    const own = generated();
    const [tableMember, selectMember] = [generated(), generated()];
    const ownMembers = {
      offersCodeGeneration: true,
      withholdsSqlExport: true,
      generators: {
        table: { objectMember: tableMember, members: [{ name: generated(), value: 20 }] },
        select: { objectMember: selectMember, members: [{ name: generated(), value: true }] },
      },
    };
    const ownRow = { name: own, ...ownMembers };
    const [mine] = writePackages(providers, [
      {
        engine: (engine) => {
          engine.editor.dialect = ownRow;
          engine.editor.language = languageOf("json");
        },
      },
    ]) as [Written];
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const lines = [...logs.warn.mock.calls, ...logs.error.mock.calls, ...logs.info.mock.calls];
      expect(lines.filter(([message]) => message.includes(mine.name))).toEqual([]);
      expect(JSON.stringify(lines).includes(own)).toBe(false);
    } finally {
      logs.restore();
    }

    expect(servedBy(mine.id)).toBe(mine.name);
    const { catalog } = servedClientCatalog();
    const entry = catalog.engines.find((engine) => engine.id === mine.id);
    if (entry === undefined) throw new Error(`${mine.id} is not in the served catalog`);
    expect(entry.client.editor.queryDialect).toBe(own);
    expect(entry.client.editor.tabType).toBe(own);
    // The row leaves its column profile and count offers and its history mask out, which its served row composes as
    // none, and states that it withholds the SQL export, which its served row composes as not offered.
    expect(entry.client.editor.dialect).toEqual({
      tabType: own,
      offersColumnProfiling: false,
      offersCodeGeneration: ownMembers.offersCodeGeneration,
      offersCountQuery: false,
      offersSqlExport: false,
      historyMask: null,
      generators: ownMembers.generators,
    });
    expect(entry.client.editor.tabEditor).toEqual({ monacoId });
    expect<string>(tabTypeOf(entry)).toBe(own);
    expect<string>(editorLanguageOfTabType(catalog, tabTypeOf(entry))).toBe(monacoId);
    const served = entry.client.editor.dialect?.generators;
    if (served === undefined || served === null) throw new Error(`${mine.id} is served with no request templates`);
    const generators = templateGenerators(served);
    const objectName = generated();
    expect(JSON.parse(generators.table([objectName], undefined, undefined))).toEqual({
      [tableMember]: objectName,
      [ownRow.generators.table.members[0].name]: 20,
    });
    expect(JSON.parse(generators.select([objectName], [], undefined))).toEqual({
      [selectMember]: objectName,
      [ownRow.generators.select.members[0].name]: true,
    });
  });

  test("a package naming an SQL writing function outside Studio's shared functions is logged with PROVIDER_SCHEMA_INVALID and serves no engine", async () => {
    const providers = freshProviders();
    // A generated name of the function name's form, so it is no engine id and none of Studio's shared functions.
    const own = `own${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const [unshared] = writePackages(providers, [
      {
        engine: (engine) => {
          withSqlWritingFacts(engine).quoteIdentifier = own;
        },
      },
    ]) as [Written];
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const lines = logs.warn.mock.calls.filter(([message]) => message.includes(unshared.name));
      expect(lines).toEqual([
        [
          `${named("PROVIDER_SCHEMA_INVALID", unshared)}its manifest is not one the provider contract admits: value-not-allowed at /engines/0/sqlWriting/quoteIdentifier`,
          { route: "provider-boot" },
        ],
      ]);
      expect(JSON.stringify(lines).includes(own)).toBe(false);
    } finally {
      logs.restore();
    }
    expect<unknown>(serverEngine(unshared.id)).toEqual({
      kind: "unavailable",
      id: unshared.id,
      codes: ["PROVIDER_SCHEMA_INVALID"],
    });
    expect(admitted().map((entry) => entry.name)).not.toContain(unshared.name);
  });

  test("an unreadable lock exits 1 with a named line", async () => {
    const cases: [string, (providers: string) => void, string][] = [
      [
        "a lock that is a directory",
        (p) => fs.mkdirSync(path.join(p, "providers.lock.json")),
        "the lock is not a regular file",
      ],
      [
        "a lock that is not JSON",
        (p) => fs.writeFileSync(path.join(p, "providers.lock.json"), "{"),
        "the lock is not UTF-8 JSON without a byte order mark",
      ],
      [
        "a directory that does not exist",
        (p) => fs.rmSync(p, { recursive: true }),
        "the providers directory does not exist",
      ],
    ];
    for (const [label, make, why] of cases) {
      // Each case is a process of its own: the refused boot exits, leaving its begun boot behind.
      forgetServerCatalog();
      forgetProvidersDirectory();
      const providers = freshProviders();
      make(providers);
      process.env.LIBREDB_PROVIDERS_DIR = providers;
      const exits: (number | undefined)[] = [];
      const exit = spyOn(process, "exit").mockImplementation(((code?: number) => {
        exits.push(code);
      }) as typeof process.exit);
      const banner = spyOn(console, "error").mockImplementation(() => {});
      const logs = spyLogs();
      let answer: boolean;
      let printed = "";
      try {
        answer = await admitProvidersAtBoot(MODULE_MCP_TOOLS);
        printed = banner.mock.calls.flat().join("\n");
      } finally {
        exit.mockRestore();
        banner.mockRestore();
        logs.restore();
      }
      expect([label, answer, exits]).toEqual([label, false, [1]]);
      expect(printed).toContain("LibreDB Studio cannot start: its providers lock is invalid");
      expect(printed).toContain(`PROVIDER_LOCK_INVALID: ${path.join(providers, "providers.lock.json")}: ${why}`);
      expect(printed).toContain(ADVICE);
      expect([label, serverCatalogInstalled(), serverCatalogBooting()]).toEqual([label, false, true]);
    }
  });

  test("an installed provider set whose lock is refused as a whole is install-directory-refused, and the bundled packages boot alone", async () => {
    const bundled = freshProviders();
    writeLock(bundled, []);
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    delete process.env.LIBREDB_PROVIDERS_DIR;
    const installed = freshProviders();
    fs.writeFileSync(path.join(installed, "providers.lock.json"), "{");
    const digest = "c".repeat(64);
    adoptInstalledProvidersDirectory(installed);
    recordProviderInstallOutcome({
      bootedAt: "2026-12-15T00:00:00.000Z",
      served: { version: 7, digest, directory: installed },
      applied: { version: 7, digest },
      failure: null,
    });
    const exit = spyOn(process, "exit").mockImplementation((() => {}) as typeof process.exit);
    const banner = spyOn(console, "error").mockImplementation(() => {});
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(exit).not.toHaveBeenCalled();
      expect(banner).not.toHaveBeenCalled();
      const sentence = `${installed}: PROVIDER_LOCK_INVALID: ${path.join(installed, "providers.lock.json")}: the lock is not UTF-8 JSON without a byte order mark`;
      expect(providerInstallOutcome()).toEqual({
        bootedAt: "2026-12-15T00:00:00.000Z",
        served: null,
        applied: null,
        failure: { failedDigest: digest, refusals: [{ rule: "install-directory-refused", sentence }] },
      });
      expect(logs.error.mock.calls).toEqual([
        [
          "The desired provider set could not be installed, so this replica serves the bundled provider packages alone",
          undefined,
          { route: "provider-install", failedDigest: digest, refusals: [`install-directory-refused: ${sentence}`] },
        ],
      ]);
    } finally {
      exit.mockRestore();
      banner.mockRestore();
      logs.restore();
      forgetProviderInstallOutcome();
    }
    expect([serverCatalogInstalled(), serverCatalogBooting()]).toEqual([true, false]);
  });

  test("the refused lock's banner names only npx and the images", async () => {
    const providers = freshProviders();
    fs.writeFileSync(path.join(providers, "providers.lock.json"), "{");
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const exit = spyOn(process, "exit").mockImplementation((() => {}) as typeof process.exit);
    const banner = spyOn(console, "error").mockImplementation(() => {});
    const logs = spyLogs();
    let printed = "";
    try {
      await admitProvidersAtBoot(MODULE_MCP_TOOLS);
      printed = banner.mock.calls.flat().join("\n");
    } finally {
      exit.mockRestore();
      banner.mockRestore();
      logs.restore();
    }
    const lines = printed.split("\n");
    expect(lines.filter((line) => line.includes("providers lock --dir"))).toEqual([ADVICE]);
    expect(printed).not.toContain("where the package is installed");
  });

  test("admission begins the catalog's boot before it reads the providers directory, and installing the catalog ends it", async () => {
    for (const set of [false, true]) {
      forgetProvidersDirectory();
      forgetServerCatalog();
      if (set) {
        const providers = freshProviders();
        writePackages(providers, [{}]);
        process.env.LIBREDB_PROVIDERS_DIR = providers;
      } else delete process.env.LIBREDB_PROVIDERS_DIR;
      const seen: Array<readonly [string, boolean, boolean]> = [];
      const logs = spyLogs();
      // Each providers directory, the bundled one and the operator's, is read once, and its read logs one line at info:
      // the boot's state is taken there.
      logs.info.mockImplementation((message: string) => {
        if (message.includes("providers directory"))
          seen.push(["directory", serverCatalogBooting(), serverCatalogInstalled()]);
      });
      const read = spyOn(providersLock, "readProvidersLock");
      read.mockImplementation((...args: Parameters<typeof providersLock.readProvidersLock>) => {
        seen.push(["lock", serverCatalogBooting(), serverCatalogInstalled()]);
        read.mockRestore();
        return providersLock.readProvidersLock(...args);
      });
      // With neither directory set, the boot is refused with exit 1 after both were read.
      const exit = spyOn(process, "exit").mockImplementation((() => {}) as typeof process.exit);
      const banner = spyOn(console, "error").mockImplementation(() => {});
      try {
        expect([serverCatalogBooting(), serverCatalogInstalled()]).toEqual([false, false]);
        expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(set);
        expect(exit.mock.calls).toEqual(set ? [] : [[1]]);
      } finally {
        read.mockRestore();
        exit.mockRestore();
        banner.mockRestore();
        logs.restore();
      }
      expect(seen).toEqual(
        set
          ? [
              ["directory", true, false],
              ["directory", true, false],
              ["lock", true, false],
            ]
          : [
              ["directory", true, false],
              ["directory", true, false],
            ],
      );
      // A refused boot installs no catalog and stays begun, as after a lock refused as a whole.
      expect([serverCatalogBooting(), serverCatalogInstalled()]).toEqual(set ? [false, true] : [true, false]);
    }
  });

  test("a boot whose composition throws ends unfinished, and MCP's statement tools name the unfinished boot", async () => {
    for (const set of [false, true]) {
      forgetProvidersDirectory();
      forgetServerCatalog();
      if (set) {
        const providers = freshProviders();
        writePackages(providers, [{}]);
        process.env.LIBREDB_PROVIDERS_DIR = providers;
        delete process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
      } else {
        // A composition over no package: a bundled directory whose lock lists none.
        const bundled = freshProviders();
        writeLock(bundled, []);
        process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
        delete process.env.LIBREDB_PROVIDERS_DIR;
      }
      const failure = new Error(`composition failed ${randomUUID()}`);
      const composed = spyOn(compose, "composeServerCatalog").mockImplementation(() => {
        throw failure;
      });
      const logs = spyLogs();
      let thrown: unknown;
      try {
        await admitProvidersAtBoot(MODULE_MCP_TOOLS);
      } catch (error) {
        thrown = error;
      } finally {
        composed.mockRestore();
        logs.restore();
      }
      expect([set, thrown]).toEqual([set, failure]);
      expect([set, serverCatalogInstalled(), serverCatalogBooting(), serverCatalogBootUnfinished()]).toEqual([
        set,
        false,
        false,
        true,
      ]);
      expect(() => mcpStatementSurface()).toThrow(McpCatalogBootUnfinishedError);
    }
  });

  test("a boot with no providers directory set exits 1 with a line naming the bundled variable, and reads nothing", async () => {
    for (const value of [undefined, "", "   "]) {
      forgetProvidersDirectory();
      forgetServerCatalog();
      for (const name of ["LIBREDB_BUNDLED_PROVIDERS_DIR", "LIBREDB_PROVIDERS_DIR"]) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      const exits: (number | undefined)[] = [];
      const exit = spyOn(process, "exit").mockImplementation(((code?: number) => {
        exits.push(code);
      }) as typeof process.exit);
      const banner = spyOn(console, "error").mockImplementation(() => {});
      const unread = [
        spyOn(providersLock, "readProvidersLock"),
        spyOn(providersLock, "readBundledProvidersLock"),
        spyOn(admission, "hostManifestValidator"),
      ];
      const logs = spyLogs();
      let answer: boolean;
      let printed = "";
      try {
        answer = await admitProvidersAtBoot(MODULE_MCP_TOOLS);
        printed = banner.mock.calls.flat().join("\n");
        expect([value, unread.map((spy) => spy.mock.calls.length)]).toEqual([value, [0, 0, 0]]);
      } finally {
        exit.mockRestore();
        banner.mockRestore();
        for (const spy of unread) spy.mockRestore();
        logs.restore();
      }
      expect([value, answer, exits]).toEqual([value, false, [1]]);
      const lines = printed.split("\n");
      for (const line of NO_DIRECTORY_BANNER) expect([value, lines]).toEqual([value, expect.arrayContaining([line])]);
      expect([value, serverCatalogInstalled(), serverCatalogBooting()]).toEqual([value, false, true]);
    }
  });

  test("a bundled directory whose lock lists no package boots and serves no engine", async () => {
    const bundled = freshProviders();
    writeLock(bundled, []);
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    delete process.env.LIBREDB_PROVIDERS_DIR;
    const exit = spyOn(process, "exit").mockImplementation((() => {}) as typeof process.exit);
    const read = spyOn(providersLock, "readBundledProvidersLock");
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(read.mock.calls.map(([directory]) => directory)).toEqual([bundled]);
      expect(exit.mock.calls.length).toBe(0);
    } finally {
      exit.mockRestore();
      read.mockRestore();
      logs.restore();
    }
    expect([serverCatalogInstalled(), serverCatalogBooting()]).toEqual([true, false]);
    // LibreDB's id was a legacy engine's, served by Studio itself, until its move into its provider package (#3182).
    expect(servedBy("libredb")).toBe("refused");
  });

  test("a package whose entry throws at import is refused with its code, its cause logged on the same line call and out of the sentence", async () => {
    const providers = freshProviders();
    const marker = `acme-marker-${randomUUID()}`;
    const [thrower] = writePackages(providers, [{ source: `throw new Error(${JSON.stringify(marker)});\n` }]) as [
      Written,
    ];
    const logs = spyLogs();
    let answer: Awaited<ReturnType<typeof bootAdmission>>;
    try {
      answer = await bootAdmission(
        { bundled: null, operator: providers },
        PROVIDER_IMPORT_DEADLINE_MS,
        STUDIO_GRANT_REGISTER,
        MODULE_MCP_TOOLS,
      );
      const calls = logs.error.mock.calls.filter(([message]) => message.includes(thrower.name));
      expect(calls.length).toBe(1);
      const [message, cause, context] = calls[0] as [string, unknown, unknown];
      expect(message).toBe(`${named("PROVIDER_LOAD_FAILED", thrower)}its entry threw while it was imported`);
      expect(message).not.toContain(marker);
      expect((cause as Error).message).toBe(marker);
      expect(context).toEqual({ route: "provider-boot" });
    } finally {
      logs.restore();
    }
    if (!answer.read) throw new Error("the lock was refused");
    expect(answer.refused).toEqual([
      { name: thrower.name, version: "1.0.0", engines: [thrower.id], code: "PROVIDER_LOAD_FAILED" },
    ]);
    expect(answer.admitted).toEqual([]);
  });

  test("an import that settles after its deadline is logged once by its package and never registered", async () => {
    const providers = freshProviders();
    const [late] = writePackages(providers, [
      { edit: "await new Promise((resolve) => setTimeout(resolve, 300));" },
    ]) as [Written];
    const logs = spyLogs();
    const settled = new Promise<unknown[]>((resolve) => {
      logs.warn.mockImplementation((...args: unknown[]) => {
        if (String(args[0]).startsWith("A provider package's entry settled after its import deadline")) resolve(args);
      });
    });
    try {
      const answer = await bootAdmission(
        { bundled: null, operator: providers },
        50,
        STUDIO_GRANT_REGISTER,
        MODULE_MCP_TOOLS,
      );
      if (!answer.read) throw new Error("the lock was refused");
      expect(answer.refused.map(({ code }) => code)).toEqual(["PROVIDER_LOAD_FAILED"]);
      expect(logs.warn.mock.calls.filter(([message]) => message.includes(late.name)).length).toBe(1);
      const [message, context] = await settled;
      expect(message).toBe("A provider package's entry settled after its import deadline; the package stays refused");
      expect(context).toEqual({ route: "provider-boot", package: `${late.name} 1.0.0`, outcome: "fulfilled" });
    } finally {
      logs.restore();
    }
    expect(admitted().some((entry) => entry.name === late.name)).toBe(false);
  });

  test("packages the catalog's set rules refuse are logged with PROVIDER_CATALOG_CONFLICT and serve none of their engines", async () => {
    const providers = freshProviders();
    const alias = `acmealias${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const withAlias = (engine: Record<string, Record<string, unknown>>) => {
      engine.editor.fenceAliases = [alias];
    };
    const [first, second, quiet] = writePackages(providers, [{ engine: withAlias }, { engine: withAlias }, {}]) as [
      Written,
      Written,
      Written,
    ];
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const lines = logs.warn.mock.calls.map(([message]) => message).filter((line) => line.includes("CATALOG"));
      // Logged in package-name order, which is not the order of writing once the counter in the names gains a digit.
      expect(lines).toEqual(
        [first, second]
          .sort((a, b) => (a.name < b.name ? -1 : 1))
          .map(
            (pkg) =>
              `${named("PROVIDER_CATALOG_CONFLICT", pkg)}${FENCE_ALIAS}: ${(pkg === first ? second : first).name} 1.0.0`,
          ),
      );
      expect(lines.join(" ")).not.toContain(alias);
    } finally {
      logs.restore();
    }
    for (const pkg of [first, second]) {
      expect<unknown>(serverEngine(pkg.id)).toEqual({
        kind: "unavailable",
        id: pkg.id,
        codes: ["PROVIDER_CATALOG_CONFLICT"],
      });
    }
    expect(servedBy(quiet.id)).toBe(quiet.name);
  });

  test("two packages that state one state directory are refused by name", async () => {
    const providers = freshProviders();
    const directory = `acme-state-${randomUUID().slice(0, 8)}`;
    const [first, second, quiet] = writePackages(providers, [
      { manifest: withStateDirectory(directory, "ACME_FIRST_ROOT") },
      { manifest: withStateDirectory(directory, "ACME_SECOND_ROOT") },
      {},
    ]) as [Written, Written, Written];
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const lines = logs.warn.mock.calls.map(([message]) => message).filter((line) => line.includes("CATALOG"));
      expect(lines).toEqual(
        [first, second].map(
          (pkg) =>
            `${named("PROVIDER_CATALOG_CONFLICT", pkg)}it states a state directory name or variable that an engine bundled with Studio or another package states: ${(pkg === first ? second : first).name} 1.0.0`,
        ),
      );
      expect(lines.join(" ")).not.toContain(directory);
    } finally {
      logs.restore();
    }
    for (const pkg of [first, second]) {
      expect<unknown>(serverEngine(pkg.id)).toEqual({
        kind: "unavailable",
        id: pkg.id,
        codes: ["PROVIDER_CATALOG_CONFLICT"],
      });
    }
    expect(servedBy(quiet.id)).toBe(quiet.name);
  });

  test("packages granted one statement language name are logged with PROVIDER_CATALOG_CONFLICT and none is admitted", async () => {
    const providers = freshProviders();
    const language = `acme${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    // Each package's own data of the one name, so each row reviews its own data's digest.
    const data = [acmereadData(language), acmereadData(language)] as const;
    const stating = (index: 0 | 1) => (engine: Record<string, Record<string, unknown>>) => {
      engine.agent = { statementLanguage: language };
      withStatementLanguageData(engine as EditableEngine, data[index]);
    };
    const [first, second, quiet] = writePackages(providers, [{ engine: stating(0) }, { engine: stating(1) }, {}]) as [
      Written,
      Written,
      Written,
    ];
    // Each row grants its package the name under the digest of the data written, keyed by its lock entry.
    const register = parseGrantRegister(
      ([first, second] as const).map((pkg, index) =>
        packageRow({ name: pkg.name, version: "1.0.0", digest: pkg.digest }, pkg.id, {
          statementLanguage: language,
          languageSha256: languageDataSha256(data[index as 0 | 1]),
        }),
      ),
      [],
    );
    const logs = spyLogs();
    let answer: Awaited<ReturnType<typeof bootAdmission>>;
    try {
      answer = await bootAdmission(
        { bundled: null, operator: providers },
        PROVIDER_IMPORT_DEADLINE_MS,
        register,
        MODULE_MCP_TOOLS,
      );
      const lines = logs.warn.mock.calls.map(([message]) => message).filter((line) => line.includes("CATALOG"));
      expect(lines).toEqual(
        [first, second].map(
          (pkg) =>
            `${named("PROVIDER_CATALOG_CONFLICT", pkg)}it is granted a statement language Studio's catalog holds or another engine is granted: ${(pkg === first ? second : first).name} 1.0.0`,
        ),
      );
      expect(lines.join(" ")).not.toContain(language);
    } finally {
      logs.restore();
    }
    if (!answer.read) throw new Error("the lock written here is refused");
    expect(answer.admitted.map(({ name }) => name)).toEqual([quiet.name]);
    expect(answer.refused.map(({ name, code }) => `${name} ${code}`)).toEqual([
      `${first.name} PROVIDER_CATALOG_CONFLICT`,
      `${second.name} PROVIDER_CATALOG_CONFLICT`,
    ]);
  });

  test("packages whose locks grant them one statement language name each name the other, read with the locks' grants", async () => {
    const providers = freshProviders();
    const language = `acme${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    // The grants stand in the lock alone: the register handed to boot has no row of either package.
    const granted = (): Spec => {
      const data = acmereadData(language);
      return {
        engine: (engine) => {
          engine.agent = { statementLanguage: language };
          withStatementLanguageData(engine as EditableEngine, data);
        },
        grants: { statementLanguage: language, languageSha256: languageDataSha256(data) },
      };
    };
    const [first, second] = writePackages(providers, [granted(), granted()]) as [Written, Written];
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const lines = logs.warn.mock.calls.map(([message]) => message).filter((line) => line.includes("CATALOG"));
      expect(lines.sort()).toEqual(
        [
          [first, second],
          [second, first],
        ]
          .map(
            ([pkg, other]) =>
              `${named("PROVIDER_CATALOG_CONFLICT", pkg as Written)}it is granted a statement language Studio's catalog holds or another engine is granted: ${other?.name} 1.0.0`,
          )
          .sort(),
      );
    } finally {
      logs.restore();
    }
  });

  test("packages granted languages of one MCP tool name, or of a module language's tool, are logged with PROVIDER_CATALOG_CONFLICT and none is admitted", async () => {
    const generated = () => randomUUID().replaceAll("-", "").slice(0, 12);
    /** Writes one package per tool of `tools`, each granted a language of its own stating that tool, and a quiet one. */
    const granted = (tools: readonly string[]) => {
      const providers = freshProviders();
      const data = tools.map((tool) => acmereadData(`acme${generated()}`, tool));
      const stating = (stated: (typeof data)[number]) => (engine: Record<string, Record<string, unknown>>) => {
        engine.agent = { statementLanguage: stated.name };
        withStatementLanguageData(engine as EditableEngine, stated);
      };
      const written = writePackages(providers, [...data.map((stated) => ({ engine: stating(stated) })), {}]);
      // Each row grants its package its language under the digest of the data written, keyed by its lock entry.
      const register = parseGrantRegister(
        data.map((stated, index) => {
          const pkg = written[index] as Written;
          return packageRow({ name: pkg.name, version: "1.0.0", digest: pkg.digest }, pkg.id, {
            statementLanguage: stated.name,
            languageSha256: languageDataSha256(stated),
          });
        }),
        [],
      );
      return { providers, written, register };
    };
    const SENTENCE =
      "it is granted a statement language whose MCP statement tool Studio's catalog or another engine's granted language holds";
    const conflictLines = (logs: ReturnType<typeof spyLogs>) =>
      logs.warn.mock.calls.map(([message]) => message).filter((line) => line.includes("CATALOG"));

    // Two packages of one generated tool, and a quiet third.
    const tool = `run_acme${generated()}_read`;
    const shared = granted([tool, tool]);
    const [first, second, quiet] = shared.written as [Written, Written, Written];
    let logs = spyLogs();
    let answer: Awaited<ReturnType<typeof bootAdmission>>;
    try {
      answer = await bootAdmission(
        { bundled: null, operator: shared.providers },
        PROVIDER_IMPORT_DEADLINE_MS,
        shared.register,
        MODULE_MCP_TOOLS,
      );
      const lines = conflictLines(logs);
      expect(lines).toEqual(
        [first, second].map(
          (pkg) =>
            `${named("PROVIDER_CATALOG_CONFLICT", pkg)}${SENTENCE}: ${(pkg === first ? second : first).name} 1.0.0`,
        ),
      );
      expect(lines.join(" ")).not.toContain(tool);
    } finally {
      logs.restore();
    }
    if (!answer.read) throw new Error("the lock written here is refused");
    expect(answer.admitted.map(({ name }) => name)).toEqual([quiet.name]);
    expect(answer.refused.map(({ name, code }) => `${name} ${code}`)).toEqual([
      `${first.name} PROVIDER_CATALOG_CONFLICT`,
      `${second.name} PROVIDER_CATALOG_CONFLICT`,
    ]);

    // A package granted a language stating a module language's tool: refused by the list boot is handed, and
    // admitted where the list is empty, so the list is read, not a table of boot's own.
    const moduleTool = MODULE_MCP_TOOLS[0] as string;
    expect(moduleTool).toBeDefined();
    for (const [tools, admittedHeld] of [
      [MODULE_MCP_TOOLS, false],
      [[], true],
    ] as const) {
      const held = granted([moduleTool]);
      const [claimant, bystander] = held.written as [Written, Written];
      logs = spyLogs();
      try {
        answer = await bootAdmission(
          { bundled: null, operator: held.providers },
          PROVIDER_IMPORT_DEADLINE_MS,
          held.register,
          tools,
        );
        expect(conflictLines(logs)).toEqual(
          admittedHeld ? [] : [`${named("PROVIDER_CATALOG_CONFLICT", claimant)}${SENTENCE}`],
        );
      } finally {
        logs.restore();
      }
      if (!answer.read) throw new Error("the lock written here is refused");
      expect(answer.admitted.map(({ name }) => name)).toEqual(
        admittedHeld ? [claimant.name, bystander.name] : [bystander.name],
      );
    }

    // Two packages that both state the module language's tool: Studio holds it, so neither line names the other package,
    // whose absence would free nothing.
    const twice = granted([moduleTool, moduleTool]);
    const [one, two, beside] = twice.written as [Written, Written, Written];
    logs = spyLogs();
    try {
      answer = await bootAdmission(
        { bundled: null, operator: twice.providers },
        PROVIDER_IMPORT_DEADLINE_MS,
        twice.register,
        MODULE_MCP_TOOLS,
      );
      expect(conflictLines(logs).sort()).toEqual(
        [one, two].map((pkg) => `${named("PROVIDER_CATALOG_CONFLICT", pkg)}${SENTENCE}`).sort(),
      );
    } finally {
      logs.restore();
    }
    if (!answer.read) throw new Error("the lock written here is refused");
    expect(answer.admitted.map(({ name }) => name)).toEqual([beside.name]);

    // admitProvidersAtBoot hands the module rule the list its caller hands it, by identity.
    const providers = freshProviders();
    writePackages(providers, [{}]);
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const moduleRule = spyOn(compose, "moduleMcpToolConflicts");
    logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(moduleRule.mock.calls.length).toBe(1);
      expect(moduleRule.mock.calls[0]?.[2]).toBe(MODULE_MCP_TOOLS);
    } finally {
      moduleRule.mockRestore();
      logs.restore();
    }
  });

  test("a package a set rule refuses is absent from the loader's registry, which names exactly the packages the catalog serves", async () => {
    const providers = freshProviders();
    const alias = `acmereg${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const withAlias = (engine: Record<string, Record<string, unknown>>) => {
      engine.editor.fenceAliases = [alias];
    };
    const [first, second, kept] = writePackages(providers, [{ engine: withAlias }, { engine: withAlias }, {}]) as [
      Written,
      Written,
      Written,
    ];
    const before = new Set(admitted().map((entry) => entry.name));
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
    } finally {
      logs.restore();
    }
    const added = admitted()
      .map((entry) => entry.name)
      .filter((name) => !before.has(name));
    expect(added).toEqual([kept.name]);
    expect([first, second].some((pkg) => added.includes(pkg.name))).toBe(false);
  });

  test("the boot's validator is compiled once from the SDK's schema module, whose digest is the SDK's", async () => {
    const providers = freshProviders();
    writePackages(providers, [{}, {}]);
    const compile = spyOn(admission, "hostManifestValidator");
    const logs = spyLogs();
    try {
      await bootAdmission(
        { bundled: null, operator: providers },
        PROVIDER_IMPORT_DEADLINE_MS,
        STUDIO_GRANT_REGISTER,
        MODULE_MCP_TOOLS,
      );
      expect(compile.mock.calls.length).toBe(1);
      const [bytes] = compile.mock.calls[0] as [Uint8Array];
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(MANIFEST_SCHEMA_SHA256);
    } finally {
      compile.mockRestore();
      logs.restore();
    }
    // A lock that verifies no package compiles nothing.
    const empty = freshProviders();
    writeLock(empty, []);
    const none = spyOn(admission, "hostManifestValidator");
    try {
      await bootAdmission(
        { bundled: null, operator: empty },
        PROVIDER_IMPORT_DEADLINE_MS,
        STUDIO_GRANT_REGISTER,
        MODULE_MCP_TOOLS,
      );
      expect(none.mock.calls.length).toBe(0);
    } finally {
      none.mockRestore();
    }
  });

  test("every package that passed its lock is recorded with its directory, as a path and as a file URL", async () => {
    forgetPackageDirectories();
    const empty = freshProviders();
    writeLock(empty, []);
    await bootAdmission(
      { bundled: null, operator: empty },
      PROVIDER_IMPORT_DEADLINE_MS,
      STUDIO_GRANT_REGISTER,
      MODULE_MCP_TOOLS,
    );
    expect(packagesInStack(() => "")).toBeNull();

    const providers = freshProviders();
    const [kept, thrower] = writePackages(providers, [{}, { source: "throw new Error('boom');\n" }]) as [
      Written,
      Written,
    ];
    const logs = spyLogs();
    try {
      await bootAdmission(
        { bundled: null, operator: providers },
        PROVIDER_IMPORT_DEADLINE_MS,
        STUDIO_GRANT_REGISTER,
        MODULE_MCP_TOOLS,
      );
    } finally {
      logs.restore();
    }
    const directoryOf = (pkg: Written) => path.join(providers, pkg.name, "1.0.0");
    const frame = (file: string) => `Error: boom\n    at <anonymous> (${file}:1:7)`;
    // A package refused after its import has run its top level, so it is recorded too.
    expect(packagesInStack(() => frame(path.join(directoryOf(thrower), "dist", "index.mjs")))).toEqual([
      `${thrower.name} 1.0.0`,
    ]);
    expect(packagesInStack(() => frame(`${pathToFileURL(directoryOf(kept)).href}/dist/index.mjs`))).toEqual([
      `${kept.name} 1.0.0`,
    ]);
    // A sibling directory whose name starts with the package's is not the package's.
    expect(packagesInStack(() => frame(`${directoryOf(kept)}0${path.sep}x.mjs`))).toEqual([]);
    forgetPackageDirectories();
  });

  test("an admitted package's engine record carries its lock entry's verified digest", async () => {
    const providers = freshProviders();
    const [only] = writePackages(providers, [{}]) as [Written];
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
    } finally {
      logs.restore();
    }
    const answer = serverEngine(only.id);
    if (answer.kind !== "served") throw new Error(`${only.id} answered ${answer.kind}`);
    expect(only.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect([answer.engine.source.digest, answer.engine.source.package?.digest]).toEqual([only.digest, only.digest]);
    // A legacy engine's record carried no digest, its source Studio's own code, until LibreDB, the last legacy engine,
    // moved into its provider package (#3182): no legacy record is left (backlog PP398).
  });

  test("admission runs once per process: a second call reads nothing and keeps the installed catalog", async () => {
    const providers = freshProviders();
    const [only] = writePackages(providers, [{}]) as [Written];
    process.env.LIBREDB_PROVIDERS_DIR = providers;
    const read = spyOn(providersLock, "readProvidersLock");
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(read.mock.calls.length).toBe(1);
    } finally {
      read.mockRestore();
      logs.restore();
    }
    expect(servedBy(only.id)).toBe(only.name);
  });

  test("each package is admitted under the 10 s import deadline, in lock order, one after another", async () => {
    const providers = freshProviders();
    const packages = writePackages(providers, [{}, {}, {}]);
    const original = admission.admitPackage;
    let running = 0;
    let most = 0;
    const order: string[] = [];
    const deadlines: number[] = [];
    const admit = spyOn(admission, "admitPackage").mockImplementation(async (pkg, options) => {
      running += 1;
      most = Math.max(most, running);
      order.push(pkg.name);
      deadlines.push(options.deadlineMs);
      try {
        return await original(pkg, options);
      } finally {
        running -= 1;
      }
    });
    const logs = spyLogs();
    try {
      await bootAdmission(
        { bundled: null, operator: providers },
        PROVIDER_IMPORT_DEADLINE_MS,
        STUDIO_GRANT_REGISTER,
        MODULE_MCP_TOOLS,
      );
    } finally {
      admit.mockRestore();
      logs.restore();
    }
    expect(PROVIDER_IMPORT_DEADLINE_MS).toBe(10_000);
    expect(order).toEqual(packages.map(({ name }) => name).sort());
    expect(deadlines).toEqual([10_000, 10_000, 10_000]);
    expect(most).toBe(1);
  });
});

describe("how the connection fields of a package boot verified and did not load are stored", () => {
  const THROWS = 'throw new Error("not loaded");\n';
  const fields = (engine: Record<string, Record<string, unknown>>) =>
    withDeclaredFields([
      { name: "plannedRoute", class: "identity", cacheKey: false },
      { name: "tenantToken", class: "secret", cacheKey: true },
    ])(engine as EditableEngine);
  const ROUTE_GRANTED = { connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }] } as const;
  const classes = (route: "identity" | "secret") => [
    { field: "plannedRoute", class: route },
    { field: "tenantToken", class: "secret" },
  ];

  /** Boots over the two directories with the log silenced, and answers the lines it logged at warn and at error. */
  async function boot(bundled: string, operator: string): Promise<string[]> {
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      return [...logs.warn.mock.calls, ...logs.error.mock.calls].map(([message]) => message);
    } finally {
      logs.restore();
    }
  }

  test("is read of a package whose entry throws, under its lock's grants or its bundled manifest's, and its engine stays unavailable", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const [shipped] = writePackages(bundled, [{ engine: fields, source: THROWS, manifestGrants: ROUTE_GRANTED }]) as [
      Written,
    ];
    // An operator package's own manifest grants loosen nothing.
    const [granted, ungranted] = writePackages(operator, [
      { engine: fields, source: THROWS, grants: ROUTE_GRANTED },
      { engine: fields, source: THROWS, manifestGrants: ROUTE_GRANTED },
    ]) as [Written, Written];

    const lines = await boot(bundled, operator);

    for (const pkg of [shipped, granted, ungranted]) {
      expect(servedBy(pkg.id)).toBe("unavailable");
      expect(lines.filter((line) => line.includes(pkg.name))).toEqual([
        `${named("PROVIDER_LOAD_FAILED", pkg)}its entry threw while it was imported`,
      ]);
    }
    expect(storedFieldClasses(shipped.id)?.classes).toEqual(classes("identity") as never);
    expect(storedFieldClasses(granted.id)?.classes).toEqual(classes("identity") as never);
    expect(storedFieldClasses(ungranted.id)?.classes).toEqual(classes("secret") as never);
  });

  test("is read the same of a package refused before its import, while none of its engines is in use", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const [served] = writePackages(bundled, [{}]) as [Written];
    const [refused] = writePackages(operator, [
      { engine: fields, grants: ROUTE_GRANTED, edit: 'import("acme-nowhere");' },
    ]) as [Written];

    for (const listed of [served.id, `${served.id},${refused.id}`]) {
      forgetServerCatalog();
      forgetEngineChoice();
      process.env.LIBREDB_ENABLED_PROVIDERS = listed;
      const lines = await boot(bundled, operator);

      expect(lines.filter((line) => line.startsWith("PROVIDER_LOAD_FAILED")).length).toBe(1);
      expect(servedBy(refused.id)).toBe("unavailable");
      expect(storedFieldClasses(refused.id)?.classes).toEqual(classes("identity") as never);
    }
  });

  test("is read where another grant of the package could not be, which stops no start: its engine is not served", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    writePackages(bundled, [{}]);
    const agentCredential = { form: "secret", supersededBy: ["misspelt"] } as const;
    const [away] = writePackages(operator, [
      { engine: fields, source: THROWS, grants: { ...ROUTE_GRANTED, agentCredential } },
    ]) as [Written];

    await boot(bundled, operator);

    expect(servedBy(away.id)).toBe("unavailable");
    expect(storedFieldClasses(away.id)?.classes).toEqual(classes("identity") as never);
  });

  test("is named at boot where an operator's grant loosens it, as that one claim, for each package not loaded", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    writePackages(bundled, [{ engine: fields, source: THROWS, manifestGrants: ROUTE_GRANTED }]);
    const alias = `acmealias${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const aliased = (engine: Record<string, Record<string, unknown>>) => {
      fields(engine);
      engine.editor.fenceAliases = [alias];
    };
    // No other grant of a package that is not served is in force, or read: a field it names may not exist.
    const agentCredential = { form: "secret", supersededBy: ["misspelt"] } as const;
    const [threw, ruled] = writePackages(operator, [
      { engine: fields, source: THROWS, grants: { ...ROUTE_GRANTED, agentCredential, agentExecution: true } },
      { engine: aliased, grants: ROUTE_GRANTED },
      { engine: aliased },
      { engine: fields, source: THROWS },
    ]) as [Written, Written];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      const named = logs.warn.mock.calls.filter(([message]) => message === LOOSENED).map(([, context]) => context);
      expect(named).toEqual(
        [threw, ruled].map(({ name, id }) => ({
          route: "provider-boot",
          package: `${name} 1.0.0`,
          engine: id,
          claim: "connectionFieldClasses",
        })),
      );
    } finally {
      logs.restore();
    }
  });

  test("is read of a package a set rule refuses, bundled or the operator's", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const aliased = () => {
      const alias = `acmealias${randomUUID().replaceAll("-", "").slice(0, 8)}`;
      return (engine: Record<string, Record<string, unknown>>) => {
        fields(engine);
        engine.editor.fenceAliases = [alias];
      };
    };
    const [shared, added] = [aliased(), aliased()];
    const shipped = writePackages(bundled, [
      { engine: shared, manifestGrants: ROUTE_GRANTED },
      { engine: shared, manifestGrants: ROUTE_GRANTED },
    ]);
    const operators = writePackages(operator, [
      { engine: added, grants: ROUTE_GRANTED },
      { engine: added, grants: ROUTE_GRANTED },
    ]);

    await boot(bundled, operator);

    for (const { id } of [...shipped, ...operators]) {
      expect(servedBy(id)).toBe("unavailable");
      expect(storedFieldClasses(id)?.classes).toEqual(classes("identity") as never);
    }
  });

  test("is not read of a package whose files differ from its lock entry, at the lock's read or later, nor from a manifest the validator refuses", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const changedLater = `acme-boot-later-${randomUUID().slice(0, 8)}`;
    const scope = path.join(operator, changedLater, "1.0.0", "package.json");
    writePackages(bundled, [
      {
        source: `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(scope)}, " ");\n${THROWS}`,
      },
    ]);
    const [changed, later, invalid] = writePackages(operator, [
      { engine: fields, grants: ROUTE_GRANTED },
      { name: changedLater, entry: "dist/index.js", engine: fields, grants: ROUTE_GRANTED },
      { engine: fields, manifest: (manifest) => void (manifest.unknownMember = true) },
    ]) as [Written, Written, Written];
    fs.appendFileSync(path.join(operator, changed.name, "1.0.0", "dist", "index.mjs"), " ");

    const lines = await boot(bundled, operator);

    const codes = new Map([
      [changed, "PROVIDER_DIGEST_MISMATCH"],
      [later, "PROVIDER_DIGEST_MISMATCH"],
      [invalid, "PROVIDER_SCHEMA_INVALID"],
    ]);
    for (const [pkg, code] of codes) {
      expect(lines.filter((line) => line.includes(pkg.name)).map((line) => line.split(":")[0])).toEqual([code]);
      expect(servedBy(pkg.id)).toBe("unavailable");
      expect(storedFieldClasses(pkg.id)).toBeNull();
    }
  });

  test("is never what an operator's copy says of a bundled package's engine, whether the bundled one is served or not loaded", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const [served, away] = writePackages(bundled, [
      { engine: fields },
      { engine: fields, source: THROWS, manifestGrants: ROUTE_GRANTED },
    ]) as [Written, Written];
    const open = { connectionFieldClasses: [{ field: "tenantToken", class: "public" }] } as const;
    const publicToken = (engine: Record<string, Record<string, unknown>>) =>
      withDeclaredFields([{ name: "tenantToken", class: "public", cacheKey: false }])(engine as EditableEngine);
    writePackages(operator, [
      { id: served.id, engine: publicToken, grants: open },
      { id: away.id, engine: publicToken, grants: open, source: THROWS },
    ]);

    await boot(bundled, operator);

    expect(servedBy(served.id)).toBe(served.name);
    expect(storedFieldClasses(served.id)?.classes).toEqual(classes("secret") as never);
    expect(servedBy(away.id)).toBe("unavailable");
    expect(storedFieldClasses(away.id)?.classes).toEqual(classes("identity") as never);
  });
});

describe("the engines the server's list puts in use", () => {
  const THROWS = 'throw new Error("planted");';
  const IN_USE = "Engines in use";
  const UNKNOWN = "LIBREDB_ENABLED_PROVIDERS names engines this server does not have";
  const NONE = "LIBREDB_ENABLED_PROVIDERS names no engine this server has, so no connection can be opened";

  /** Boots over the directories under `listed` and answers the lines of the choice, each with its level. */
  async function boot(listed: string | undefined, bundled: string, operator?: string, admit = admitProvidersAtBoot) {
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    if (operator === undefined) delete process.env.LIBREDB_PROVIDERS_DIR;
    else process.env.LIBREDB_PROVIDERS_DIR = operator;
    if (listed !== undefined) process.env.LIBREDB_ENABLED_PROVIDERS = listed;
    const logs = spyLogs();
    try {
      expect(await admit(MODULE_MCP_TOOLS)).toBe(true);
      const ours = ([message]: unknown[]) => [IN_USE, UNKNOWN, NONE].includes(message as string);
      return {
        info: logs.info.mock.calls.filter(ours) as unknown[][],
        warn: logs.warn.mock.calls.filter(ours) as unknown[][],
        error: logs.error.mock.calls.filter(ours) as unknown[][],
      };
    } finally {
      logs.restore();
    }
  }

  const QUIET = { info: [], warn: [], error: [] };
  const route = "provider-boot";

  test.each([undefined, "  "])("with the variable %p every engine is in use, and no line is logged", async (listed) => {
    const bundled = freshProviders();
    const [one] = writePackages(bundled, [{}]) as [Written];
    expect(await boot(listed, bundled)).toEqual(QUIET);
    expect(engineChoice()).toEqual({ source: "browser-storage" });
    expect([...servedEngines().keys()]).toEqual([one.id]);
    expect([...notInUseEngines().keys()]).toEqual([]);
  });

  test("a list names one engine of a package of two, a package it leaves out stays known, and an unknown entry is logged", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const second = `acmesecond${++counter}`;
    const [pair, left] = writePackages(bundled, [
      {
        manifest: (manifest) => {
          const engine = structuredClone(manifest.engines[0]) as Record<string, unknown>;
          manifest.engines.push({ ...engine, id: second, displayName: "Acme Second" } as never);
          const compatibility = manifest.compatibility as Record<string, unknown>[];
          compatibility.push({ ...structuredClone(compatibility[0]), engine: second });
        },
      },
      {},
    ]) as [Written, Written];
    const [own] = writePackages(operator, [{}]) as [Written];

    const lines = await boot(`${pair.id}, acmetypo ,${own.id}`, bundled, operator);

    expect(engineChoice()).toEqual({ source: "variable", types: [pair.id, own.id], unknown: ["acmetypo"] });
    expect([...servedEngines().keys()].sort()).toEqual([pair.id, own.id].sort());
    expect([...notInUseEngines().keys()].sort()).toEqual([second, left.id].sort());
    expect(lines).toEqual({
      info: [
        [IN_USE, { route, source: "variable", inUse: [pair.id, own.id], notInUse: [...notInUseEngines().keys()] }],
      ],
      warn: [[UNKNOWN, { route, unknown: ["acmetypo"] }]],
      error: [],
    });
    expect(servedEngineRefusal(second)?.message).toBe(
      "Acme Second is on this server and not in use. An administrator can add it.",
    );
  });

  test("a list of unknown entries alone serves nothing, logs one error and refuses an open by the list", async () => {
    const bundled = freshProviders();
    const [one] = writePackages(bundled, [{}]) as [Written];
    expect(await boot("postgre,mongo", bundled)).toEqual({
      ...QUIET,
      error: [[NONE, undefined, { route, unknown: ["postgre", "mongo"] }]],
    });
    expect([servedEngines().size, servedBy(one.id)]).toEqual([0, "not-in-use"]);
    expect(servedEngineRefusal(one.id)?.message).toStartWith('LIBREDB_ENABLED_PROVIDERS names "postgre"');
  });

  test("an engine of a refused package is known: it is named in the line, and answers with its package's refusal", async () => {
    const bundled = freshProviders();
    const [one, gone, changed] = writePackages(bundled, [{}, { source: THROWS }, {}]) as [Written, Written, Written];
    // Its lock entry no longer matches, so the lock's read refuses it before any import.
    fs.appendFileSync(path.join(bundled, changed.name, "1.0.0", "dist", "index.mjs"), " ");

    expect(await boot(`${one.id},${gone.id},${changed.id}`, bundled)).toEqual({
      ...QUIET,
      info: [[IN_USE, { route, source: "variable", inUse: [one.id], notInUse: [], refused: [gone.id, changed.id] }]],
    });
    expect(engineChoice()).toEqual({ source: "variable", types: [one.id, gone.id, changed.id], unknown: [] });
    expect([servedBy(gone.id), servedBy(changed.id)]).toEqual(["unavailable", "unavailable"]);
  });

  test("a list whose every known engine is of a refused package logs the error with both, and the rest is not in use", async () => {
    const bundled = freshProviders();
    const [one, gone] = writePackages(bundled, [{}, { source: THROWS }]) as [Written, Written];
    expect(await boot(`${gone.id},postgre`, bundled)).toEqual({
      ...QUIET,
      error: [[NONE, undefined, { route, unknown: ["postgre"], refused: [gone.id] }]],
    });
    expect(servedEngineRefusal(one.id)?.message).toContain("not in use. An administrator can add it.");
    expect(servedBy(gone.id)).toBe("unavailable");
  });

  test("the VS Code backend's boot reads no list: every engine is in use, whatever the variable holds", async () => {
    const bundled = freshProviders();
    const [one] = writePackages(bundled, [{}]) as [Written];
    expect(await boot("postgre", bundled, undefined, admitBundledProvidersAtBoot)).toEqual(QUIET);
    expect(engineChoice()).toEqual({ source: "none" });
    expect(servedBy(one.id)).toBe(one.name);
  });

  test("where the installed set's lock is refused, the choice is the second admission's, over the bundled packages alone", async () => {
    const bundled = freshProviders();
    const [one] = writePackages(bundled, [{}]) as [Written];
    const installed = freshProviders();
    fs.writeFileSync(path.join(installed, "providers.lock.json"), "{");
    adoptInstalledProvidersDirectory(installed);
    recordProviderInstallOutcome({
      bootedAt: "2026-12-15T00:00:00.000Z",
      served: { version: 7, digest: "c".repeat(64), directory: installed },
      applied: { version: 7, digest: "c".repeat(64) },
      failure: null,
    });
    try {
      expect(await boot(`${one.id},acmeinstalled`, bundled)).toEqual({
        info: [[IN_USE, { route, source: "variable", inUse: [one.id], notInUse: [] }]],
        warn: [[UNKNOWN, { route, unknown: ["acmeinstalled"] }]],
        error: [],
      });
    } finally {
      forgetProviderInstallOutcome();
    }
    expect(engineChoice()).toEqual({ source: "variable", types: [one.id], unknown: ["acmeinstalled"] });
  });

  test("an admission that is handed no list answers no narrowing choice, as the scripts that admit every package read it", async () => {
    const bundled = freshProviders();
    writePackages(bundled, [{}]);
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgre";
    const logs = spyLogs();
    try {
      const answer = await bootAdmission(
        { bundled, operator: null },
        PROVIDER_IMPORT_DEADLINE_MS,
        STUDIO_GRANT_REGISTER,
        MODULE_MCP_TOOLS,
      );
      expect(answer.read && answer.choice).toEqual({ source: "none" });
    } finally {
      logs.restore();
    }
  });
});

describe("the engines a saved choice puts in use", () => {
  const THROWS = 'throw new Error("planted");';
  const RAN = Symbol.for("libredb-boot-stored-ran");
  const ran = () => (globalThis as { [RAN]?: string[] })[RAN] ?? [];
  const route = "provider-boot";
  const NEW = "Engines came with this version of Studio and are not in use";
  const ABSENT = "The saved choice names provider packages this server does not have";
  const NONE = "No engine of the saved choice can be opened, so no connection can be opened";
  const UNREADABLE =
    "The saved choice of engines could not be read because the server store did not answer, so every engine is in use until Studio restarts";
  const REFUSED = "The newest version of the provider set cannot be read, so every engine is in use";
  const DIGEST = "d".repeat(64);
  const originalStorage = process.env.STORAGE_PROVIDER;
  const originalGovernance = process.env.GOVERNANCE_SOURCE;

  beforeEach(() => {
    delete (globalThis as { [RAN]?: string[] })[RAN];
    process.env.STORAGE_PROVIDER = "sqlite";
  });
  afterEach(() => {
    if (originalStorage === undefined) delete process.env.STORAGE_PROVIDER;
    else process.env.STORAGE_PROVIDER = originalStorage;
    if (originalGovernance === undefined) delete process.env.GOVERNANCE_SOURCE;
    else process.env.GOVERNANCE_SOURCE = originalGovernance;
  });

  /** A package whose entry names itself as it is imported. */
  function marking(source?: string): Spec {
    const name = `acme-stored-${randomUUID().slice(0, 8)}`;
    const edit = `(globalThis[Symbol.for("libredb-boot-stored-ran")] ??= []).push(${JSON.stringify(name)});`;
    return source === undefined ? { name, edit } : { name, source };
  }

  /** The newest version, 4, of the store: the packages of `inUse` and not those of `notInUse`. */
  function stored(inUse: readonly string[], notInUse: readonly string[] = []): NewestSet {
    const choice = [
      ...inUse.map((name) => ({ package: name, inUse: true })),
      ...notInUse.map((name) => ({ package: name, inUse: false })),
    ];
    const content = { catalog: null, packages: [], choice };
    const { document, digest } = choiceDocument(content);
    const row = { version: 4, digest, author: "admin", subject: "x", createdAt: "t", document };
    return { kind: "read", row: { ...row, action: "choose" }, content };
  }

  /** Boots over the directories with what the start read of the store, and answers the lines but each package's own. */
  async function boot(newest: NewestSet | null, bundled: string, operator: string | null = null) {
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    if (operator === null) delete process.env.LIBREDB_PROVIDERS_DIR;
    else process.env.LIBREDB_PROVIDERS_DIR = operator;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS, newest)).toBe(true);
      const ours = (call: unknown[]) =>
        (call.at(-1) as { route?: string }).route === route &&
        call[0] !== "A provider package was admitted" &&
        !String(call[0]).startsWith("PROVIDER_");
      return (["info", "warn", "error"] as const).flatMap((level) =>
        (logs[level].mock.calls as unknown[][]).filter(ours).map((call) => [level, ...call]),
      );
    } finally {
      logs.restore();
    }
  }

  test("loads the package of its entry and the operator's without one, and names what is left out, new or gone", async () => {
    const [bundled, operator] = [freshProviders(), freshProviders()];
    const [one, left, fresh] = writePackages(bundled, [marking(), marking(), marking()]) as [Written, Written, Written];
    const [own, ownLeft] = writePackages(operator, [marking(), marking()]) as [Written, Written];
    const newest = stored([one.name, "@acme/provider-gone"], [left.name, ownLeft.name, "@acme/provider-away"]);

    const lines = await boot(newest, bundled, operator);

    expect(ran()).toEqual([one.name, own.name]);
    expect([...servedEngines().keys()]).toEqual([one.id, own.id]);
    expect([...notInUseEngines().keys()].sort()).toEqual([left.id, fresh.id, ownLeft.id].sort());
    expect(engineChoice()).toEqual({
      source: "stored",
      version: 4,
      digest: newest.kind === "read" ? newest.row.digest : "",
      types: [one.id, own.id],
      newEngines: [fresh.id],
      absent: ["@acme/provider-gone"],
    });
    expect(lines).toEqual([
      [
        "info",
        "Engines in use",
        { route, source: "stored", version: 4, inUse: [one.id, own.id], notInUse: [...notInUseEngines().keys()] },
      ],
      ["info", NEW, { route, version: 4, engines: [fresh.id] }],
      ["warn", ABSENT, { route, version: 4, packages: ["@acme/provider-gone"] }],
    ]);
    expect(servedEngineRefusal(left.id)?.message).toContain("not in use. An administrator can add it.");
  });

  test("names the engine of a refused package it puts in use, and logs nothing of new or gone ones where there are none", async () => {
    const bundled = freshProviders();
    const [one, gone] = writePackages(bundled, [marking(), marking(THROWS)]) as [Written, Written];
    expect(await boot(stored([one.name, gone.name]), bundled)).toEqual([
      [
        "info",
        "Engines in use",
        { route, source: "stored", version: 4, inUse: [one.id], notInUse: [], refused: [gone.id] },
      ],
    ]);
    expect(servedBy(gone.id)).toBe("unavailable");
  });

  test("that leaves no engine to open logs one error in place of the engines in use, and refuses an open by the choice", async () => {
    const bundled = freshProviders();
    const [one, gone] = writePackages(bundled, [marking(), marking(THROWS)]) as [Written, Written];
    expect(await boot(stored([gone.name], [one.name]), bundled)).toEqual([
      ["error", NONE, undefined, { route, version: 4, packages: [], refused: [gone.id] }],
    ]);

    forgetServerCatalog();
    forgetEngineChoice();
    const away = "@acme/provider-gone";
    expect(await boot(stored([away], [one.name, gone.name]), bundled)).toEqual([
      ["warn", ABSENT, { route, version: 4, packages: [away] }],
      ["error", NONE, undefined, { route, version: 4, packages: [away] }],
    ]);
    expect([servedEngines().size, ran()]).toEqual([0, []]);
    expect(servedEngineRefusal(one.id)?.message).toBe(
      "No engine of the saved choice is on this server, so no connection can be opened. An administrator chooses the engines under Admin, Engines.",
    );
  });

  test("a store that did not answer and a version that cannot be read load every package, and the log and the record say why", async () => {
    const sentence = "the server store could not be read in 30 s, over 1 attempt: it did not answer";
    const refusals = [{ rule: "set-digest", sentence: "stored set version 4 at /: value-not-allowed" }];
    const cases: readonly [NewestSet, unknown, unknown][] = [
      [
        { kind: "unreadable", attempts: 1, sentence },
        { source: "store-unreadable", sentence, attempts: 1 },
        ["error", UNREADABLE, undefined, { route, attempts: 1, error: sentence }],
      ],
      [
        { kind: "refused", version: 4, digest: DIGEST, refusals },
        { source: "choice-unreadable", version: 4, digest: DIGEST, refusals },
        ["error", REFUSED, undefined, { route, version: 4, refusals: [`set-digest: ${refusals[0]?.sentence}`] }],
      ],
    ];
    for (const [newest, choice, line] of cases) {
      const directory = freshProviders();
      const written = writePackages(directory, [marking(), marking()]);
      delete (globalThis as { [RAN]?: string[] })[RAN];
      forgetServerCatalog();
      forgetEngineChoice();
      forgetProvidersDirectory();
      // oxlint-disable-next-line no-await-in-loop -- one start after the other.
      expect(await boot(newest, directory)).toEqual([line] as never);
      expect(ran()).toEqual(written.map(({ name }) => name).sort());
      expect(engineChoice()).toEqual(choice as never);
      expect([...servedEngines().keys()].sort()).toEqual(written.map(({ id }) => id).sort());
    }
  });

  test("governance and a start that found no version load every package and log nothing", async () => {
    for (const [governance, newest, source] of [
      ["postgres", null, "governance"],
      [undefined, { kind: "none" }, "none"],
    ] as const) {
      const bundled = freshProviders();
      const written = writePackages(bundled, [marking(), marking()]);
      if (governance === undefined) delete process.env.GOVERNANCE_SOURCE;
      else process.env.GOVERNANCE_SOURCE = governance;
      forgetServerCatalog();
      forgetEngineChoice();
      forgetProvidersDirectory();
      // oxlint-disable-next-line no-await-in-loop -- one start after the other.
      expect(await boot(newest, bundled)).toEqual([]);
      expect(engineChoice()).toEqual({ source });
      expect([...servedEngines().keys()].sort()).toEqual(written.map(({ id }) => id).sort());
    }
  });

  test("where the installed set's lock is refused, its packages are gone from this server and the choice decides over the rest", async () => {
    const bundled = freshProviders();
    const [one, left] = writePackages(bundled, [marking(), marking()]) as [Written, Written];
    const installed = freshProviders();
    fs.writeFileSync(path.join(installed, "providers.lock.json"), "{");
    adoptInstalledProvidersDirectory(installed);
    const applied = { version: 4, digest: DIGEST };
    recordProviderInstallOutcome({
      bootedAt: "2026-12-15T00:00:00.000Z",
      served: { ...applied, directory: installed },
      applied,
      failure: null,
    });
    try {
      await boot(stored([one.name, "@libredb/provider-installed"], [left.name]), bundled);
    } finally {
      forgetProviderInstallOutcome();
    }
    expect(engineChoice()).toMatchObject({ types: [one.id], absent: ["@libredb/provider-installed"] });
    expect(ran()).toEqual([one.name]);
  });
});

describe("a package none of whose engines is in use", () => {
  const RAN = Symbol.for("libredb-boot-ran");
  const ran = () => (globalThis as { [RAN]?: string[] })[RAN] ?? [];
  const markOf = (name: string) => path.join(scratch, `ran-${name}`);
  const ADMITTED = "A provider package was admitted";

  beforeEach(() => {
    delete (globalThis as { [RAN]?: string[] })[RAN];
  });

  /** A package whose entry writes a file and a global as it is imported, so a run of its code is seen. */
  function marking(spec: Spec = {}): Spec & { readonly name: string } {
    const name = spec.name ?? `acme-marked-${randomUUID().slice(0, 8)}`;
    const edit = [
      `process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(markOf(name))}, "ran");`,
      `(globalThis[Symbol.for("libredb-boot-ran")] ??= []).push(${JSON.stringify(name)});`,
      spec.edit ?? "",
    ].join("\n");
    return { ...spec, name, edit };
  }

  /** A second engine for a package, of id `id`. */
  const withSecond = (id: string) => (manifest: EditableManifest) => {
    manifest.engines.push({ ...structuredClone(manifest.engines[0]), id, displayName: `Second ${id}` } as never);
    const compatibility = manifest.compatibility as Record<string, unknown>[];
    compatibility.push({ ...structuredClone(compatibility[0]), engine: id });
  };

  /** Boots over the directories under `listed` and answers every line logged, each message with its context. */
  async function boot(listed: string | null, bundled: string | null, operator: string | null) {
    if (bundled !== null) process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    if (operator === null) delete process.env.LIBREDB_PROVIDERS_DIR;
    else process.env.LIBREDB_PROVIDERS_DIR = operator;
    if (listed !== null) process.env.LIBREDB_ENABLED_PROVIDERS = listed;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      return {
        admitted: logs.info.mock.calls.filter(([line]) => line === ADMITTED).map(([, context]) => context?.package),
        refusals: [...logs.warn.mock.calls, ...logs.error.mock.calls].map(([line]) => line),
      };
    } finally {
      logs.restore();
    }
  }

  const stateOf = (pkg: Written) => providerPackageStates().find(({ name }) => name === pkg.name);

  test("is not imported, bundled or the operator's: none of its code runs, and it is known by its manifest and its grants", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const fields = (engine: Record<string, Record<string, unknown>>) =>
      withDeclaredFields([{ name: "plannedRoute", class: "identity", cacheKey: false }])(engine as EditableEngine);
    const granted = { connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }] } as const;
    const second = `acmehalf${++counter}`;
    const [half, left] = writePackages(bundled, [
      marking({ manifest: withSecond(second) }),
      marking({ engine: fields, manifestGrants: granted, manifest: withStateDirectory("acme-left", "ACME_LEFT_ROOT") }),
    ]) as [Written, Written];
    const [own, ownLeft] = writePackages(operator, [marking(), marking({ engine: fields, grants: granted })]) as [
      Written,
      Written,
    ];

    const lines = await boot(`${half.id},${own.id}`, bundled, operator);

    expect(ran()).toEqual([half.name, own.name]);
    expect([half, left, own, ownLeft].map(({ name }) => fs.existsSync(markOf(name)))).toEqual([
      true,
      false,
      true,
      false,
    ]);
    expect(lines).toEqual({
      admitted: [`${half.name} 1.0.0`, `${own.name} 1.0.0`],
      refusals: [LOOSENED],
    });
    expect([...servedEngines().keys()]).toEqual([half.id, own.id]);
    expect([...notInUseEngines().keys()].sort()).toEqual([second, left.id, ownLeft.id].sort());
    expect(notInUseEngines().get(left.id)?.stateDirectory).toEqual({
      name: "acme-left",
      environment: "ACME_LEFT_ROOT",
    });
    for (const { id } of [left, ownLeft]) {
      expect(storedFieldClasses(id)).toEqual({
        classes: [{ field: "plannedRoute", class: "identity" }],
        served: false,
      } as never);
    }
    expect([half, left, own, ownLeft].map((pkg) => stateOf(pkg)?.state)).toEqual([
      "admitted",
      "not-in-use",
      "admitted",
      "not-in-use",
    ]);
    expect(stateOf(left)).toEqual({
      directory: "bundled",
      name: left.name,
      version: "1.0.0",
      engines: [left.id],
      digest: left.digest,
      state: "not-in-use",
      refusal: null,
      source: "local",
      grantSource: "manifest",
      loosenedClaims: [],
      reservedWithoutLine: [],
      nativeAddon: false,
    });
    const names = new Set(admitted().map(({ name }) => name));
    expect([half, left, own, ownLeft].map(({ name }) => names.has(name))).toEqual([true, false, true, false]);
  });

  test("is named at boot where an operator's grant stores a field of it in clear, for that one claim, and a bundled one is not", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const fields = (engine: Record<string, Record<string, unknown>>) =>
      withDeclaredFields([{ name: "plannedRoute", class: "identity", cacheKey: false }])(engine as EditableEngine);
    const granted = { connectionFieldClasses: [{ field: "plannedRoute", class: "identity" }] } as const;
    const [used] = writePackages(bundled, [marking(), marking({ engine: fields, manifestGrants: granted })]) as [
      Written,
    ];
    const [inClear] = writePackages(operator, [
      marking({ engine: fields, grants: { ...granted, agentExecution: true } }),
      marking({ engine: fields }),
    ]) as [Written];
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled;
    process.env.LIBREDB_PROVIDERS_DIR = operator;
    process.env.LIBREDB_ENABLED_PROVIDERS = used.id;
    const logs = spyLogs();
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
      expect(stateOf(inClear)?.state).toBe("not-in-use");
      expect(logs.warn.mock.calls.filter(([line]) => line === LOOSENED).map(([, context]) => context)).toEqual([
        {
          route: "provider-boot",
          package: `${inClear.name} 1.0.0`,
          engine: inClear.id,
          claim: "connectionFieldClasses",
        },
      ]);
    } finally {
      logs.restore();
    }
  });

  test("is imported once its engine is in the list, with nothing else changed", async () => {
    const bundled = freshProviders();
    const [one, other] = writePackages(bundled, [marking(), marking()]) as [Written, Written];
    await boot(other.id, bundled, null);
    expect([ran(), servedBy(one.id)]).toEqual([[other.name], "not-in-use"]);

    // The other package is registered in this process already, so the second start, a new process, is read without it.
    forgetServerCatalog();
    forgetEngineChoice();
    await boot(one.id, bundled, null);
    expect([ran(), servedBy(one.id)]).toEqual([[other.name, one.name], one.name]);
  });

  test("is every package where no entry of the list is known, and none where no list is set", async () => {
    const bundled = freshProviders();
    const specs = [marking(), marking(), marking()];
    const written = writePackages(bundled, specs);
    await boot("postgre", bundled, null);
    expect(ran()).toEqual([]);
    expect(written.map((pkg) => stateOf(pkg)?.state)).toEqual(["not-in-use", "not-in-use", "not-in-use"]);

    forgetServerCatalog();
    forgetEngineChoice();
    await boot(" ", bundled, null);
    expect(ran()).toEqual(specs.map(({ name }) => name).sort());
  });

  test("is refused with the code and the sentence it is refused with when it is loaded, logged once, and the others are served", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const [served] = writePackages(bundled, [marking()]) as [Written];
    const broken = writePackages(operator, [
      marking(),
      marking({ manifest: (manifest) => void (manifest.unknownMember = true) }),
      marking({ files: { "dist/acme.node": "" } }),
      marking({
        manifest: (manifest) => {
          const targets = [{ os: "linux", cpu: "x64", file: "dist/acme.node" }];
          (manifest.runtime as Record<string, unknown>).native = [
            { package: "acme-native", version: "1.0.0", targets, nodeApi: 8 },
          ];
        },
      }),
      marking({ files: { "dist/mod.ts": "export const x = 1;\n" } }),
      marking({ entry: "dist/index.js", files: { "dist/package.json": "{}" } }),
      marking({ edit: 'import("acme-nowhere");' }),
    ]);
    fs.appendFileSync(path.join(operator, (broken[0] as Written).name, "1.0.0", "dist", "index.mjs"), " ");

    const { refusals } = await boot(served.id, bundled, operator);

    expect(ran()).toEqual([served.name]);
    expect(servedBy(served.id)).toBe(served.name);
    expect(
      broken.map((pkg) => refusals.filter((line) => line.includes(pkg.name)).map((line) => line.split(":")[0])),
    ).toEqual([
      ["PROVIDER_DIGEST_MISMATCH"],
      ["PROVIDER_SCHEMA_INVALID"],
      ["PROVIDER_NATIVE_UNSUPPORTED"],
      ["PROVIDER_NATIVE_UNSUPPORTED"],
      ["PROVIDER_MODULE_FORMAT"],
      ["PROVIDER_MODULE_FORMAT"],
      ["PROVIDER_LOAD_FAILED"],
    ]);
    for (const pkg of broken) {
      expect([servedBy(pkg.id), stateOf(pkg)?.state]).toEqual(["unavailable", "refused"]);
    }

    forgetServerCatalog();
    forgetEngineChoice();
    const loaded = await boot(broken.map(({ id }) => id).join(","), null, operator);
    const refusal = (line: string) => line.startsWith("PROVIDER_");
    expect(loaded.refusals.filter((line) => refusal(line) && !line.includes(served.name))).toEqual(
      refusals.filter(refusal),
    );
  });

  test("keeps its names and loses the ones it must: every choice of engines refuses the same packages with the same words", async () => {
    const bundled = freshProviders();
    const operator = freshProviders();
    const text = () => `acme${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const [alias, scheme, state, language] = [text(), text(), text(), text()];
    const aliased = (engine: Record<string, Record<string, unknown>>) => void (engine.editor.fenceAliases = [alias]);
    const schemed = (engine: Record<string, Record<string, unknown>>) =>
      withUrlForm({ schemes: [[scheme, 5000, null]] })(engine as EditableEngine);
    // Each language is granted by the package's own grant, a manifest's or a lock entry's, or no rule would see it.
    const data = [acmereadData(language), acmereadData(language)] as const;
    const speaking = (index: 0 | 1) => ({
      engine: (engine: Record<string, Record<string, unknown>>) => {
        engine.agent = { statementLanguage: language };
        withStatementLanguageData(engine as EditableEngine, data[index]);
      },
      grants: { statementLanguage: language, languageSha256: languageDataSha256(data[index]) },
    });
    const { grants: manifestGrant, ...shipped } = speaking(0);
    const ours = writePackages(bundled, [
      { engine: aliased, manifest: withStateDirectory(state, "ACME_OURS_ROOT") },
      { ...shipped, manifestGrants: manifestGrant },
    ]);
    const theirs = writePackages(operator, [
      { engine: aliased },
      { manifest: withStateDirectory(state, "ACME_THEIRS_ROOT") },
      speaking(1),
      { engine: schemed },
      { engine: schemed },
    ]);
    const engines = [...ours, ...theirs].map(({ id }) => id);

    // Every boot of the case reads one compiled validator, and registers nothing, so each one is a first start.
    const validator = admission.hostManifestValidator(new TextEncoder().encode(MANIFEST_SCHEMA_TEXT));
    const compiled = spyOn(admission, "hostManifestValidator").mockReturnValue(validator);
    const registering = spyOn(admission, "registerAdmission").mockReturnValue(undefined);
    const logs = spyLogs();
    const refusedUnder = async (listed: readonly string[] | null) => {
      logs.warn.mockClear();
      const answer = await bootAdmission(
        { bundled, operator },
        PROVIDER_IMPORT_DEADLINE_MS,
        STUDIO_GRANT_REGISTER,
        MODULE_MCP_TOOLS,
        decideEngines({ listed, governed: false, browserStorage: false, newest: null }),
      );
      if (!answer.read) throw new Error(answer.refusal.sentence);
      return {
        refused: answer.refused.map(({ name, code }) => `${name} ${code}`),
        sentences: logs.warn.mock.calls.map(([line]) => line).filter((line) => line.startsWith("PROVIDER_")),
        loaded: answer.admitted.map(({ name }) => name),
      };
    };
    try {
      const every = await refusedUnder(null);
      expect(every.refused).toEqual(theirs.map(({ name }) => `${name} PROVIDER_CATALOG_CONFLICT`).sort());
      expect(every.sentences.map((line) => line.split(": ").at(-1))).toEqual(
        [ours[0], ours[0], ours[1], theirs[4], theirs[3]].map((pkg) => `${pkg?.name} 1.0.0`),
      );
      const other: string[] = [];
      for (let choice = 0; choice < 2 ** engines.length; choice += 1) {
        const listed = engines.filter((_, index) => (choice >> index) % 2 === 1);
        const { refused, sentences, loaded } = await refusedUnder(listed);
        const named = ours.filter(({ id }) => listed.includes(id)).map(({ name }) => name);
        const same =
          Bun.deepEquals({ refused, sentences }, { refused: every.refused, sentences: every.sentences }) &&
          Bun.deepEquals(loaded, named);
        if (!same) other.push(listed.join(","));
      }
      expect(other).toEqual([]);
    } finally {
      compiled.mockRestore();
      registering.mockRestore();
      logs.restore();
    }
  });

  test("leaves nothing of its manifest behind but how its engines are discovered", async () => {
    const bundled = freshProviders();
    const discovery = {
      variants: [{ label: "Acme", images: [`acmeimage${randomUUID().slice(0, 8)}`] }],
      envKeys: ["ACME_IMAGE_USER"],
      connection: "discovered",
    };
    const [one, left] = writePackages(bundled, [{}, { engine: (engine) => void (engine.discovery = discovery) }]) as [
      Written,
      Written,
    ];
    const compiled = spyOn(admission, "hostManifestValidator");
    const read = spyOn(admission, "admitUnloaded");
    const again = spyOn(admission, "readVerifiedManifest");
    const composed = spyOn(compose, "composeServerCatalog");
    try {
      await boot(one.id, bundled, null);
      expect([compiled, read, again].map((spy) => spy.mock.calls.length)).toEqual([1, 1, 0]);
      const answer = read.mock.results[0]?.value as admission.VerifiedManifest;
      if (!answer.read) throw new Error(answer.refusal.sentence);

      /** Every object `root` reaches by its own properties, a Map's entries among them. */
      const reached = (root: unknown): Set<object> => {
        const found = new Set<object>();
        const pending = [root];
        while (pending.length > 0) {
          const next = pending.pop();
          if ((typeof next !== "object" && typeof next !== "function") || next === null || found.has(next)) continue;
          found.add(next);
          if (next instanceof Map) pending.push(...next.keys(), ...next.values());
          for (const key of Reflect.ownKeys(next)) {
            pending.push(Object.getOwnPropertyDescriptor(next, key)?.value);
          }
        }
        return found;
      };
      const kept = reached([composed.mock.results[0]?.value, engineChoice(), providerPackageStates()]);
      const discovered = reached(answer.manifest.engines[0]?.discovery);
      expect(discovered.size).toBeGreaterThan(0);
      const held = [...reached(answer.manifest)].filter((part) => kept.has(part) && !discovered.has(part));
      // What every object of the process reaches is no part of the manifest.
      expect(held.filter((part) => Object.getPrototypeOf(part) === Object.prototype || Array.isArray(part))).toEqual(
        [],
      );
      expect(servedBy(left.id)).toBe("not-in-use");
    } finally {
      for (const spy of [compiled, read, again, composed]) spy.mockRestore();
    }
  });
});
