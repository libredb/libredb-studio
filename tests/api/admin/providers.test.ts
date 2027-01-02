/**
 * GET /api/admin/providers: the provider packages the server's boot admitted or refused, for the admin tab "Provider
 * packages" (#3537).
 *
 * The boot is the real one (`admitProvidersAtBoot`) over a bundled and an operator providers directory the test writes
 * into a scratch directory, once for the file, since the loader's registry has no reset; this file runs in its own
 * process (tests/run-tests.ts). Only getSession is replaced, spread over the real @/lib/auth (pattern:
 * tests/api/admin/governance.test.ts). Text a package states in its manifest, and the value its entry throws, are
 * canaries the body must never hold: only a package's lock entry's name, version and engine ids are answered.
 */
import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as realAuth from "@/lib/auth";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { MODULE_MCP_TOOLS } from "@/lib/agent/languages/mcp";
import { forgetServerCatalog } from "@/lib/db/server-catalog";
import { logger } from "@/lib/logger";
import { admitProvidersAtBoot } from "@/lib/provider-host/boot";
import { engineChoice, forgetEngineChoice, recordEngineChoice } from "@/lib/provider-host/engine-choice";
import { forgetProviderPackageStates } from "@/lib/provider-host/package-states";
import { forgetProvidersDirectory } from "@/lib/provider-host/providers-dir";
import {
  forgetProviderInstallConfig,
  forgetProviderInstallOutcome,
  recordProviderInstallConfig,
  recordProviderInstallOutcome,
} from "@/lib/provider-install/install-outcome";
import { MANIFEST_FILE_NAME } from "@/lib/provider-host/provider-artifact";
import {
  lockEntryOf,
  removeScratch,
  scratchDirectory,
  writeArtifact,
  writeLock,
} from "../../helpers/provider-artifacts";
import { manifestGrants, packageRow, rawManifest } from "../../helpers/package-catalog";
import { parseResponseJSON } from "../../helpers/mock-next";
import {
  choiceVersion,
  FakeProviderSetStore,
  integrity,
  screenDependencies,
  setVersion,
} from "../../helpers/provider-install-screen";
import { RESERVED_PACKAGES } from "../../helpers/reserved-packages";
import path from "node:path";
import * as fs from "node:fs";

const ADMIN: realAuth.UserPayload = { role: "admin", username: "admin" };
const mockGetSession = mock(async (): Promise<realAuth.UserPayload | null> => ADMIN);

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mockGetSession,
  readSession: mock(async () => {
    const s = await mockGetSession();
    return s ? { kind: "authenticated", session: s } : { kind: "anonymous" };
  }),
}));

const installStore = new FakeProviderSetStore();
mock.module("@/lib/provider-install/screen-dependencies", () => ({
  SCREEN_DEPENDENCIES: screenDependencies(installStore).deps,
}));

const { GET } = await import("@/app/api/admin/providers/route");
type ProviderPackagesResponse = import("@/app/api/admin/providers/route").ProviderPackagesResponse;

const ROUTE = "GET /api/admin/providers";

/** Text a package states in its manifest: never answered. */
const MANIFEST_CANARY = "MANIFEST-CANARY-3537";
/** The message a package's entry throws at import: never answered. */
const THROWN_CANARY = "THROWN-CANARY-3537";

/** A LibreDB package and an engine id reserved for it, from the generated file. */
const RESERVED_PACKAGE = RESERVED_PACKAGES[0] as (typeof RESERVED_PACKAGES)[number];
const RESERVED_ID = RESERVED_PACKAGE.engines[0] as string;

const scratch = scratchDirectory("libredb-admin-providers-");
const originalDirectory = process.env.LIBREDB_PROVIDERS_DIR;
const originalBundledDirectory = process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;

/** The entry module exporting a record of `manifest`. */
function entrySource(manifest: unknown): string {
  return [
    "const f = () => {};",
    `const manifest = ${JSON.stringify(manifest)};`,
    'const record = { contract: "0.1", manifest, impl: { open: f, close: f, health: f, console: { execute: f }, monitoring: { panel: f } } };',
    "export default record;",
    "",
  ].join("\n");
}

/** What the test writes of one package. */
interface Spec {
  readonly name: string;
  readonly id: string;
  /** A grant the bundled package's manifest states for its engine. */
  readonly manifestGrants?: Parameters<typeof packageRow>[2];
  /** The whole entry, in place of the record's. */
  readonly source?: string;
}

/** Writes each package of `specs` into a new providers directory `name` and a lock pinning every one. */
function writeProviders(name: string, specs: readonly Spec[]): { directory: string; digests: Map<string, string> } {
  const directory = path.join(scratch, name);
  fs.mkdirSync(directory, { recursive: true });
  const packages = specs.map((spec) => {
    const manifest = rawManifest(spec.id);
    const engine = manifest.engines[0] as Record<string, unknown>;
    engine.displayName = MANIFEST_CANARY;
    if (spec.manifestGrants !== undefined) {
      const { grants } = packageRow({ name: spec.name, version: "1.0.0", digest: "" }, spec.id, spec.manifestGrants);
      engine.grants = { grants: manifestGrants(grants) };
    }
    const pkg = {
      name: spec.name,
      version: "1.0.0",
      engines: [spec.id],
      files: {
        [MANIFEST_FILE_NAME]: `${JSON.stringify(manifest, null, 2)}\n`,
        "dist/index.mjs": spec.source ?? entrySource(manifest),
      },
    };
    writeArtifact(directory, pkg);
    return pkg;
  });
  const entries = packages.map((pkg) => lockEntryOf(directory, pkg));
  writeLock(directory, entries);
  return { directory, digests: new Map(entries.map((entry) => [entry.name, entry.digest])) };
}

function request(): Request {
  return new Request("http://localhost:3000/api/admin/providers");
}

/** The JSON lines a console.log spy captured, which is where audit events go. */
function auditLines(sink: { mock: { calls: unknown[][] } }): Array<Record<string, unknown>> {
  return sink.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>);
}

beforeEach(() => {
  clearRateLimitState();
  mockGetSession.mockImplementation(async () => ADMIN);
});

afterAll(() => {
  forgetServerCatalog();
  forgetProvidersDirectory();
  forgetProviderPackageStates();
  forgetEngineChoice();
  if (originalDirectory === undefined) delete process.env.LIBREDB_PROVIDERS_DIR;
  else process.env.LIBREDB_PROVIDERS_DIR = originalDirectory;
  if (originalBundledDirectory === undefined) delete process.env.LIBREDB_BUNDLED_PROVIDERS_DIR;
  else process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = originalBundledDirectory;
  removeScratch(scratch);
});

describe("GET /api/admin/providers: before a boot recorded the packages", () => {
  test("answers 500 and logs the missing record, never an empty list", async () => {
    forgetProviderPackageStates();
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const res = await GET(request());
      expect(res.status).toBe(500);
      expect(error.mock.calls[0]?.[1]).toEqual(
        new Error("No boot admission recorded the provider packages' states in this process"),
      );
    } finally {
      error.mockRestore();
    }
  });
});

describe("GET /api/admin/providers", () => {
  const bundled = writeProviders("bundled", [
    { name: "acme-admin-a", id: "acmeadmina", manifestGrants: { agentExecution: true } },
    { name: "acme-admin-b", id: "acmeadminb" },
  ]);
  const operator = writeProviders("operator", [
    // Serves a bundled package's engine: refused by its lock's read.
    { name: "acme-admin-c", id: "acmeadmina" },
    // Its entry throws at import: refused at admission, the thrown value logged and never answered.
    { name: "acme-admin-d", id: "acmeadmind", source: `throw new Error(${JSON.stringify(THROWN_CANARY)});\n` },
    // Serves an engine id reserved for a package that is not here, without a row in its lock: admitted and named.
    { name: "acme-admin-e", id: RESERVED_ID },
  ]);

  test("the server boots over both directories", async () => {
    forgetServerCatalog();
    forgetProvidersDirectory();
    process.env.LIBREDB_BUNDLED_PROVIDERS_DIR = bundled.directory;
    process.env.LIBREDB_PROVIDERS_DIR = operator.directory;
    const logs = [
      spyOn(logger, "info").mockImplementation(() => {}),
      spyOn(logger, "warn").mockImplementation(() => {}),
      spyOn(logger, "error").mockImplementation(() => {}),
    ];
    try {
      expect(await admitProvidersAtBoot(MODULE_MCP_TOOLS)).toBe(true);
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });

  test("an admin gets every package with its fields, a refused one with its code and rule", async () => {
    const res = await GET(request());
    expect(res.status).toBe(200);
    expect(await parseResponseJSON<ProviderPackagesResponse>(res)).toEqual({
      packages: [
        {
          directory: "bundled",
          name: "acme-admin-a",
          version: "1.0.0",
          engines: ["acmeadmina"],
          digest: bundled.digests.get("acme-admin-a") ?? "",
          state: "admitted",
          refusal: null,
          source: "local",
          grantSource: "manifest",
          loosenedClaims: [{ engine: "acmeadmina", claims: ["agentExecution", "serverLevelAtAdmission"] }],
          reservedWithoutLine: [],
          nativeAddon: false,
        },
        {
          directory: "bundled",
          name: "acme-admin-b",
          version: "1.0.0",
          engines: ["acmeadminb"],
          digest: bundled.digests.get("acme-admin-b") ?? "",
          state: "admitted",
          refusal: null,
          source: "local",
          grantSource: "manifest",
          loosenedClaims: [],
          reservedWithoutLine: [],
          nativeAddon: false,
        },
        {
          directory: "operator",
          name: "acme-admin-c",
          version: "1.0.0",
          engines: ["acmeadmina"],
          digest: null,
          state: "refused",
          refusal: { code: "PROVIDER_ID_COLLISION", rule: "bundled-package" },
          source: "local",
          grantSource: "lock",
          loosenedClaims: [],
          reservedWithoutLine: [],
          nativeAddon: null,
        },
        {
          directory: "operator",
          name: "acme-admin-d",
          version: "1.0.0",
          engines: ["acmeadmind"],
          digest: operator.digests.get("acme-admin-d") ?? "",
          state: "refused",
          refusal: { code: "PROVIDER_LOAD_FAILED", rule: "import-threw" },
          source: "local",
          grantSource: "lock",
          loosenedClaims: [],
          reservedWithoutLine: [],
          nativeAddon: false,
        },
        {
          directory: "operator",
          name: "acme-admin-e",
          version: "1.0.0",
          engines: [RESERVED_ID],
          digest: operator.digests.get("acme-admin-e") ?? "",
          state: "admitted",
          refusal: null,
          source: "local",
          grantSource: "lock",
          loosenedClaims: [],
          reservedWithoutLine: [{ engine: RESERVED_ID, reservedFor: [RESERVED_PACKAGE.name] }],
          nativeAddon: false,
        },
      ],
      choice: { source: "browser-storage" },
      install: { mode: "off", unavailable: "install-local-storage" },
    });
  });

  test("the body holds the choice the server's start recorded, and null where it recorded none", async () => {
    const recorded = engineChoice();
    const choiceOf = async () => (await parseResponseJSON<ProviderPackagesResponse>(await GET(request()))).choice;
    try {
      recordEngineChoice({ source: "variable", types: ["acmeadmina"], unknown: ["postgre"] });
      expect(await choiceOf()).toEqual({ source: "variable", types: ["acmeadmina"], unknown: ["postgre"] });
      forgetEngineChoice();
      expect(await choiceOf()).toBeNull();
    } finally {
      if (recorded !== null) recordEngineChoice(recorded);
    }
  });

  test("in store mode, install names the desired version, the set this replica serves and its boot's failure", async () => {
    const desired = setVersion(2, [{ name: "@libredb/provider-redis", version: "0.1.4", integrity: integrity("R") }]);
    installStore.versions.push(desired);
    recordProviderInstallConfig({
      directory: scratch,
      grantsFile: null,
      installer: "/opt/i.mjs",
      bundledDirectory: "/app/p",
    });
    // The refusal of an installed set boot admission refused names its directory, under the install directory.
    const failure = {
      failedDigest: desired.digest,
      refusals: [{ rule: "install-directory-refused", sentence: `${scratch}/studio-0/set-1: differs` }],
    };
    recordProviderInstallOutcome({ bootedAt: "2026-12-15T09:00:00.000Z", served: null, applied: null, failure });
    try {
      const body = await parseResponseJSON<ProviderPackagesResponse>(await GET(request()));
      const { document: _document, ...summary } = desired;
      expect(body.install).toEqual({
        mode: "store",
        desired: summary,
        served: null,
        failure: {
          failedDigest: desired.digest,
          refusals: [{ rule: "install-directory-refused", sentence: "<install directory>/studio-0/set-1: differs" }],
        },
        desiredIsEmpty: false,
        bundledInSet: [],
      });
      recordProviderInstallOutcome({
        bootedAt: "2026-12-15T09:00:00.000Z",
        served: { version: 2, digest: desired.digest, directory: "/var/lib/libredb/providers/studio-0/set-x" },
        applied: { version: 2, digest: desired.digest },
        failure: null,
      });
      const served = await parseResponseJSON<ProviderPackagesResponse>(await GET(request()));
      expect(served.install).toEqual({
        mode: "store",
        desired: summary,
        served: { version: 2, digest: desired.digest },
        failure: null,
        desiredIsEmpty: false,
        bundledInSet: [],
      });
      installStore.versions.length = 0;
      expect((await parseResponseJSON<ProviderPackagesResponse>(await GET(request()))).install).toMatchObject({
        desired: null,
        desiredIsEmpty: false,
        bundledInSet: [],
      });
    } finally {
      installStore.versions.length = 0;
      forgetProviderInstallConfig();
      forgetProviderInstallOutcome();
    }
  });

  test("in store mode, install names each package of the set that Studio ships, with both versions and whether Studio's is older, and says when the set is empty", async () => {
    recordProviderInstallConfig({
      directory: scratch,
      grantsFile: null,
      installer: "/opt/i.mjs",
      bundledDirectory: "/app/p",
    });
    recordProviderInstallOutcome({ bootedAt: "2026-12-15T09:00:00.000Z", served: null, applied: null, failure: null });
    const redis = { name: "@libredb/provider-redis", version: "0.1.4", integrity: integrity("R") };
    // The screen's stand-in dependencies name this one as bundled at 1.0.0.
    const name = "@libredb/provider-postgres";
    const installOf = async (row: ReturnType<typeof setVersion>) => {
      installStore.versions.splice(0, installStore.versions.length, row);
      const { install } = await parseResponseJSON<ProviderPackagesResponse>(await GET(request()));
      if (install.mode !== "store") throw new Error("the screen is off");
      return [install.desiredIsEmpty, install.bundledInSet];
    };
    try {
      for (const [setPins, bundledIsOlder] of [
        ["1.0.1", true],
        ["1.0.0", false],
        ["0.9.0", false],
      ] as const) {
        const row = setVersion(1, [{ name, version: setPins, integrity: integrity("S") }, redis]);
        // oxlint-disable-next-line no-await-in-loop -- each read answers the one store the route reads.
        expect(await installOf(row)).toEqual([
          false,
          [{ name, setVersion: setPins, bundledVersion: "1.0.0", bundledIsOlder }],
        ]);
      }
      expect(await installOf(setVersion(2, [], "remove"))).toEqual([true, []]);
      // A version that holds a choice pins its packages as a set does, or none.
      const chosen = [name, redis.name].map((each) => ({ package: each, inUse: true }));
      expect(await installOf(choiceVersion(3, chosen))).toEqual([true, []]);
      expect(
        await installOf(choiceVersion(3, chosen, [{ name, version: "1.0.1", integrity: integrity("S") }])),
      ).toEqual([false, [{ name, setVersion: "1.0.1", bundledVersion: "1.0.0", bundledIsOlder: true }]]);
    } finally {
      installStore.versions.length = 0;
      forgetProviderInstallConfig();
      forgetProviderInstallOutcome();
    }
  });

  test.each([
    ["whose row this version of Studio does not understand", () => void installStore.damaged.add(2)],
    [
      "whose document is not its digest's",
      () => void installStore.versions.splice(0, 1, { ...setVersion(2, []), digest: "0".repeat(64) }),
    ],
  ])("in store mode, install names a newest version %s, and answers the packages beside it", async (_what, damage) => {
    installStore.versions.push(setVersion(2, []));
    damage();
    recordProviderInstallConfig({
      directory: scratch,
      grantsFile: null,
      installer: "/opt/i.mjs",
      bundledDirectory: "/app/p",
    });
    recordProviderInstallOutcome({ bootedAt: "", served: null, applied: null, failure: null });
    try {
      const res = await GET(request());
      expect(res.status).toBe(200);
      const body = await parseResponseJSON<ProviderPackagesResponse>(res);
      expect(body.packages.length).toBeGreaterThan(0);
      expect(body.install).toMatchObject({ mode: "store", desired: null, unreadable: 2, bundledInSet: [] });
    } finally {
      installStore.versions.length = 0;
      installStore.damaged.clear();
      forgetProviderInstallConfig();
      forgetProviderInstallOutcome();
    }
  });

  test("in store mode before the boot install recorded its outcome, the route answers 500, never an empty state", async () => {
    recordProviderInstallConfig({
      directory: scratch,
      grantsFile: null,
      installer: "/opt/i.mjs",
      bundledDirectory: "/app/p",
    });
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      expect((await GET(request())).status).toBe(500);
    } finally {
      error.mockRestore();
      forgetProviderInstallConfig();
    }
  });

  test("the body holds nothing a package's files state beyond its lock entry, and no refusal sentence", async () => {
    const text = await (await GET(request())).text();
    expect(text).not.toContain(MANIFEST_CANARY);
    expect(text).not.toContain(THROWN_CANARY);
    // The refusals' sentences (`<code>: <name> <version>: <why>`) are never answered.
    expect(text).not.toContain("PROVIDER_ID_COLLISION: ");
    expect(text).not.toContain("its entry threw");
  });

  test("a request without a session gets 401", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const sink = spyOn(console, "log").mockImplementation(() => {});
    try {
      const res = await GET(request());
      expect(res.status).toBe(401);
      expect(auditLines(sink)).toEqual([
        expect.objectContaining({ event: "permission_denied", reason: "no_session", route: ROUTE }),
      ]);
    } finally {
      sink.mockRestore();
    }
  });

  test("a user session gets 403 and an audited insufficient_role denial, and no package", async () => {
    mockGetSession.mockResolvedValueOnce({ role: "user", username: "user" });
    const sink = spyOn(console, "log").mockImplementation(() => {});
    try {
      const res = await GET(request());
      expect(res.status).toBe(403);
      expect(await parseResponseJSON<{ error: string; code?: string }>(res)).toEqual({
        error: "Unauthorized. Admin access required.",
        code: "ADMIN_REQUIRED",
      });
      expect(auditLines(sink)).toEqual([
        expect.objectContaining({
          event: "permission_denied",
          reason: "insufficient_role",
          actor: "user",
          route: ROUTE,
        }),
      ]);
    } finally {
      sink.mockRestore();
    }
  });
});
