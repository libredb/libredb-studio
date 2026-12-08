import { describe, expect, test } from "bun:test";
import { parseGrantRegister } from "@libredb/grant-register";
import { agentLanguagePack } from "@/lib/agent/languages/index";
import type { AgentEngineServerDialect } from "@/lib/agent/languages/pack";
import { runServerPack } from "@/lib/agent/languages/server";
import { engineServerDialect } from "@/lib/agent/package-dialect";
import { ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import { serverCatalogInstalled } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { typeIdRefusal } from "@/lib/db/type-id";
import {
  admittedFor,
  admittedManifest,
  packageRow,
  withCatalog,
  withLoosestClaims,
} from "../../../helpers/package-catalog";
import { plantedSqlOverlay } from "../../../helpers/planted-sql-overlay";

/**
 * A provider package engine's overlay (clause M-67): the dialect its record states, composed by `engineServerDialect`
 * (src/lib/agent/package-dialect.ts), and the server facet one run reads, `runServerPack`
 * (src/lib/agent/languages/server.ts), its family's pack with the planning the overlay states as data. Studio holds no
 * overlay of its own, so every engine's overlay is its package's.
 */

/** The members of a dialect that are a composition or `"unsupported"`; the plan reading is a reading or `"unverified"`. */
const SERVER_DIALECT_MEMBERS: readonly (keyof AgentEngineServerDialect)[] = [
  "catalogRead",
  "planEstimate",
  "profileComposition",
  "statistics",
  "catalogCapture",
];

/** What `read` throws, or null where it answers. */
const refusedBy = (read: () => unknown): unknown => {
  try {
    read();
    return null;
  } catch (error) {
    return error;
  }
};

describe("engineServerDialect and runServerPack", () => {
  // A connection whose type names no provider (FND-1) has no dialect to answer with, not an empty one: an unknown name,
  // an inherited key such as `toString`, a missing type and one that is not text are each refused by name.
  test("refuse a name that is no type id, inherited names included", () => {
    for (const type of ["acmefoo", "toString", "constructor", undefined, 5] as unknown[]) {
      const refusal = typeIdRefusal(type);
      for (const read of [() => engineServerDialect(type as string), () => runServerPack(undefined, type as string)]) {
        const thrown = refusedBy(read);
        expect(thrown).toBeInstanceOf(UnknownProviderError);
        expect((thrown as UnknownProviderError).message).toBe(refusal?.sentence as string);
      }
    }
  });

  test("a package's engine reads its family pack and the dialect its record states, and an engine the server catalog serves no record of is refused by the catalog's refusal", async () => {
    const rowed = admittedFor("acme-rowed", admittedManifest("acmerowed", withLoosestClaims));
    const bare = admittedFor("acme-bare", admittedManifest("acmebare"));
    const register = parseGrantRegister([packageRow(rowed, "acmerowed", { statementLanguage: "sql" })], []);
    const sql = agentLanguagePack("sql");

    await withCatalog(composeServerCatalog([rowed, bare], [], register), () => {
      // Its dialect is the one composed from its record where its row grants the SQL language (clause M-67), frozen with
      // every member, and every member unsupported, its plan reading unverified, otherwise.
      const rowedDialect = engineServerDialect("acmerowed");
      expect(Object.isFrozen(rowedDialect)).toBe(true);
      expect(Object.keys(rowedDialect).sort()).toEqual([...SERVER_DIALECT_MEMBERS, "planReading"].sort());
      expect(rowedDialect.planEstimate).toEqual(
        rowed.manifest.engines[0]?.agent?.overlay?.dialect?.planEstimate ?? "unsupported",
      );
      expect(rowedDialect.catalogRead).not.toBe("unsupported");
      const bareDialect = engineServerDialect("acmebare");
      expect(Object.isFrozen(bareDialect)).toBe(true);
      for (const member of SERVER_DIALECT_MEMBERS) expect(bareDialect[member]).toBe("unsupported");
      expect(bareDialect.planReading).toBe("unverified");
      expect(runServerPack(undefined, "acmerowed")).toBe(sql.server);
      expect(runServerPack(undefined, "acmebare")).toBe(sql.server);
    });
    const refused = [{ name: "acme-rowed", version: "1.0.0", engines: ["acmerowed"], code: "PROVIDER_LOAD_FAILED" }];
    await withCatalog(composeServerCatalog([bare], refused, register), () => {
      for (const read of [() => engineServerDialect("acmerowed"), () => runServerPack(undefined, "acmerowed")]) {
        expect(refusedBy(read)).toBeInstanceOf(ProviderUnavailableError);
      }
    });
    // With nothing installed, a package's engine is no engine the server knows.
    expect(refusedBy(() => runServerPack(undefined, "acmerowed"))).toBeInstanceOf(UnknownProviderError);
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("a package dialect supplies declaredSchema exactly where its manifest names the function, and folds MAIN as that function answers", async () => {
    const named = plantedSqlOverlay({
      functions: { declaredSchema: (schema: string) => `${schema.toLowerCase()}_folded` },
    });
    await withCatalog(named.catalog, async () => {
      const catalogRead = engineServerDialect(named.id).catalogRead;
      if (catalogRead === "unsupported") throw new Error("the planted dialect states a catalog read");
      expect(catalogRead.declaredSchema?.("MAIN")).toBe("main_folded");
      expect(named.calls).toEqual([{ name: "declaredSchema", args: ["MAIN"] }]);
    });

    const unnamed = plantedSqlOverlay({
      edit: (engine) => {
        const overlay = (engine.agent as { overlay: { dialect: { catalogRead: Record<string, unknown> } } }).overlay;
        delete overlay.dialect.catalogRead.declaredSchema;
      },
    });
    await withCatalog(unnamed.catalog, async () => {
      const catalogRead = engineServerDialect(unnamed.id).catalogRead;
      if (catalogRead === "unsupported") throw new Error("the planted dialect states a catalog read");
      expect(catalogRead).not.toHaveProperty("declaredSchema");
    });
  });
});

describe("the resolvers and their readers load alone", () => {
  // A module the resolvers reach at load, through a runtime cycle, would read a binding in its temporal dead zone here.
  test.each([
    "src/lib/agent/package-dialect.ts",
    "src/lib/agent/languages/server.ts",
    "src/lib/agent/composed-sql.ts",
    "src/lib/agent/table-profile.ts",
    "src/lib/agent/context-snapshot.ts",
    "src/lib/agent/tools.ts",
    "src/lib/agent/agent-manifest.ts",
    "src/lib/agent/posture.ts",
  ])("%s loads alone in a fresh process", (module) => {
    const run = Bun.spawnSync(
      [process.execPath, "-e", `await import(${JSON.stringify(`${process.cwd()}/${module}`)})`],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
  });
});
