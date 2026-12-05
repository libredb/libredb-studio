import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { join } from "node:path";
import { type ExecuteAnswer, type OpenContext, rowsSource } from "@libredb/provider-sdk/calls";
import type { EditorExecutionContext, ProviderExecutionContext } from "@/exports/types";
import { createDatabaseProvider, getOrCreateProvider, clearProviderCache } from "@/exports/providers";
import { forgetServerCatalog } from "@/lib/db/server-catalog";
import { forgetHostCore } from "@/lib/provider-host/instance";
import type { DatabaseConnection, DatabaseType } from "@/lib/types";
import {
  builtLegacyStandIn,
  FakeLegacyProvider,
  fakeLegacyModule,
  LEGACY_STAND_IN,
} from "../helpers/fake-legacy-provider";
import { type EditableEngine, opensLocalFile, withHostPaging } from "../helpers/package-catalog";
import {
  admitSessionPackages,
  declaredGrammarSha256,
  type SessionPackage,
  setHooks,
} from "../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";

// The per-user provider cases build the legacy stand-in, its provider module mounted with the fake legacy provider, so
// nothing connects over a network.
mock.module(LEGACY_STAND_IN.module, fakeLegacyModule);

/**
 * What an embedder of `@libredb/studio/providers` needs to keep an engine's file access (non-admin DuckDB file access).
 *
 * The factories take a server-side execution context, and an ABSENT one denies the file access of an engine that reads
 * the posture: DuckDB's handle then opens with `enable_external_access: 'false'`, so `read_csv`, `COPY`, `ATTACH` of a
 * file and `INSTALL` are refused. That is the fail-closed default, and it changed what an existing call does, so the
 * opt-in has to be nameable from the package: both context types are exported, and the assignments below are checked by
 * `bun run typecheck`. This file reads `src/exports/`, not the built `dist/`; `bun run build:lib` and `bun run attw`
 * cover the packed types.
 *
 * DuckDB is served by its provider package, which a unit test does not admit, so the engine here is a provider package
 * planted in a scratch providers directory and admitted through Studio's boot admission
 * (tests/helpers/package-session-fixture.ts): it opens a local file and reads the posture, its open records
 * `ctx.policy.allowExternalFileAccess` on the handle, and its execute answers that value as a row. What DuckDB does with
 * a denied posture is held by packages/provider-duckdb/tests/integration/file-access.test.ts.
 */

/** The planted engine's id: no engine Studio ships. Typed as a `DatabaseType` once here, for the connection record. */
const ENGINE = "acmeembedderposture" as DatabaseType;

const FILE_PACKAGE: SessionPackage = {
  name: "acme-embedder-posture",
  engine: ENGINE,
  edit: (engine: EditableEngine) => {
    opensLocalFile(engine);
    engine.policy = { ...engine.policy, readsFileAccessPosture: true, deniedFileAccessRefusal: null };
    withHostPaging()(engine);
  },
};

const packages = scratchDirectory("studio-exports-execution-context-");
const files = scratchDirectory("studio-exports-execution-context-files-");

// The library installs the host core from its own composition root on its first package engine's provider, so this
// file installs none; it forgets the one the library installed once its cases are done.
beforeAll(async () => {
  await admitSessionPackages(packages, [FILE_PACKAGE], {
    [ENGINE]: {
      opensLocalFile: true,
      readsFileAccessPosture: true,
      deniedFileAccessRefusal: null,
      grammarSha256: declaredGrammarSha256(FILE_PACKAGE),
    },
  });
  setHooks(ENGINE, {
    open: (ctx: unknown) => Promise.resolve({ handle: { reach: (ctx as OpenContext).policy.allowExternalFileAccess } }),
    close: () => Promise.resolve(),
    execute: (handle: unknown): Promise<ExecuteAnswer> =>
      Promise.resolve({
        results: [rowsSource([{ name: "v" }], [[(handle as { reach: boolean }).reach]])],
        warnings: [],
        executionTimeMs: 1,
        pageApplied: false,
      }),
  });
});

afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  forgetHostCore();
  removeScratch(packages);
  removeScratch(files);
});

const SETTING = "SELECT v";

function fileEngine(id: string): DatabaseConnection {
  return { id, name: id, type: ENGINE, database: join(files, `${id}.db`), createdAt: new Date(0) };
}

afterEach(async () => {
  await clearProviderCache();
});

describe("the file-access opt-in a package consumer can name (non-admin DuckDB file access)", () => {
  test("createDatabaseProvider denies file access without a context and keeps it with the opt-in", async () => {
    const full: ProviderExecutionContext = { allowExternalFileAccess: true };
    const denied = await createDatabaseProvider(fileEngine("embedder-default"));
    const allowed = await createDatabaseProvider(fileEngine("embedder-opt-in"), {}, full);
    await denied.connect();
    await allowed.connect();
    try {
      expect((await denied.query(SETTING)).rows).toEqual([{ v: false }]);
      expect((await allowed.query(SETTING)).rows).toEqual([{ v: true }]);
    } finally {
      await denied.disconnect();
      await allowed.disconnect();
    }
  });

  test("getOrCreateProvider takes the narrower editor context, with the same default and opt-in", async () => {
    const full: EditorExecutionContext = { allowExternalFileAccess: true };

    expect((await (await getOrCreateProvider(fileEngine("embedder-cached"))).query(SETTING)).rows).toEqual([
      { v: false },
    ]);
    expect((await (await getOrCreateProvider(fileEngine("embedder-cached"), {}, full)).query(SETTING)).rows).toEqual([
      { v: true },
    ]);
  });
});

/**
 * Per-user providers (docs/GOVERNANCE.md#per-user-providers). Studio names the owner only under governance, and an
 * embedder that keeps a provider per user names it the same way: `owner` and `ownerPoolMax` are optional fields of both
 * published context types, and the assignments below are checked by `bun run typecheck`.
 */
describe("the owner of a per-user provider a package consumer can name", () => {
  test("the provider the factory built is the fake", async () => {
    expect(await builtLegacyStandIn()).toBeInstanceOf(FakeLegacyProvider);
  });

  test("EditorExecutionContext publishes owner and ownerPoolMax as optional fields", async () => {
    const alice: EditorExecutionContext = { allowExternalFileAccess: true, owner: "alice-subject", ownerPoolMax: 3 };
    const bob: EditorExecutionContext = { allowExternalFileAccess: true, owner: "bob-subject", ownerPoolMax: 3 };
    const shared: EditorExecutionContext = { allowExternalFileAccess: true };
    const built: ProviderExecutionContext = { owner: "alice-subject", ownerPoolMax: 3 };
    const connection: DatabaseConnection = {
      id: "embedder-owned",
      name: "embedder-owned",
      type: LEGACY_STAND_IN.type,
      host: "db.example.test",
      database: "app",
      createdAt: new Date(0),
    };

    const providers = [
      await getOrCreateProvider(connection, {}, alice),
      await getOrCreateProvider(connection, {}, bob),
      await getOrCreateProvider(connection, {}, shared),
    ];

    // The types take an owner on every engine. One provider per owner was held here on PostgreSQL until it moved into
    // its provider package (#3177); no networked engine left on the legacy path is free to stand in, and the stand-in,
    // LibreDB, is a single-writer engine, which keeps no owner, so every caller shares its one provider.
    expect(new Set(providers).size).toBe(1);
    expect(await getOrCreateProvider(connection, {}, alice)).toBe(providers[0]);
    expect((await createDatabaseProvider(connection, {}, built)).type).toBe(LEGACY_STAND_IN.type);
  });
});
