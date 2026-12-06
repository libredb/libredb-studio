/**
 * The agent readers of a grant read the grant of the engine's record (`servedEngineRecord` in
 * src/lib/db/server-catalog.ts), never a table of Studio's keyed by the engine's type: the engine pack resolver's
 * statement language (`agentEnginePack`), the run ledger's reading check (`RUN_HEADER_VOCABULARY.hasReading`), the
 * readings a run is offered (`agentReadingsOf`) and the review record every statement-sending gate asserts
 * (`assertStatementsReviewed`), the language grant (`grantedAgentLanguage`) and the server overlay registry
 * (`runServerPack`). So a package engine's grant reaches each of them through its register row
 * (docs/providers/CONTRACT.md, clause M-54): an engine its row grants a statement language reads that language's
 * family pack, since Studio holds no code overlay of a package's engine.
 *
 * Every catalog here is composed in memory (tests/helpers/package-catalog.ts) and installed by the case that reads it,
 * then forgotten in `finally`, so no case leaves a catalog behind for the next.
 */
import { describe, expect, test } from "bun:test";
import { parseGrantRegister, type RegisterGrants } from "@libredb/grant-register";
import { grantedAgentLanguage } from "@/lib/agent/granted-language";
import { agentLanguagePack } from "@/lib/agent/languages";
import { agentEnginePack } from "@/lib/agent/languages/engines";
import { runServerPack } from "@/lib/agent/languages/engines/server";
import { RUN_HEADER_VOCABULARY } from "@/lib/agent/run-ledger-ids";
import { agentReadingsOf } from "@/lib/agent/tools";
import { ExecutionProfileError, ProviderUnavailableError, UnknownProviderError } from "@/lib/db/errors";
import { serverCatalogInstalled } from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { assertStatementsReviewed } from "@/lib/db/statement-review";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import type { DatabaseType } from "@/lib/types";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";
import {
  admittedFor,
  admittedManifest,
  craftedCatalog,
  generatedDigest,
  packageRow,
  withCatalog,
  withLoosestClaims,
} from "../../../helpers/package-catalog";

/** Settles a call and answers what it threw, or `null`, so the refusal is asserted after it settles. */
function thrownBy(call: () => unknown): unknown {
  try {
    call();
    return null;
  } catch (error) {
    return error;
  }
}

/** The review record's refusal of `type`, as `assertStatementsReviewed` words it. */
function notReviewedSentence(type: string): string {
  return `Provider type "${type}" is not on the review record of engines that run agent and MCP statements, so no statement is sent on it, whatever its provider implements`;
}

/** Expects `error` to be the review record's refusal of `type`. */
function expectNotReviewed(error: unknown, type: string): void {
  expect(error).toBeInstanceOf(ExecutionProfileError);
  expect((error as ExecutionProfileError).reasonCode).toBe("PROFILE_ENGINE_NOT_REVIEWED");
  expect((error as ExecutionProfileError).message).toBe(notReviewedSentence(type));
}

describe("the agent readers of a grant", () => {
  test("each agent reader answers the engine record's installed grant, not Studio's table", async () => {
    // PostgreSQL's grants and LibreDB's, each served from its provider package (#3177, #3182): what each crafted grant
    // below differs from.
    const servingPostgres = servingCommittedPackages("provider-postgres", "provider-libredb");
    await withCatalog(servingPostgres, () => {
      expect(agentEnginePack("postgres").id).toBe("sql");
      expect(RUN_HEADER_VOCABULARY.hasReading("libredb")).toBe(true);
      expect(agentReadingsOf("libredb").length).toBeGreaterThan(0);
      expect(thrownBy(() => assertStatementsReviewed("libredb"))).toBeNull();
    });
    // No legacy engine is unreviewed since Snowflake's move, so no crafted grant opens one (backlog PP392).

    const catalog = craftedCatalog(
      {
        postgres: { statementLanguage: null },
        libredb: { agentExecution: false, agentReadings: Object.freeze([]) },
      },
      {},
      servingPostgres,
    );
    await withCatalog(catalog, () => {
      expect(thrownBy(() => agentEnginePack("postgres"))).toEqual(
        new Error("no engine pack for postgres: Studio grants it no statement language"),
      );
      expect(RUN_HEADER_VOCABULARY.hasReading("libredb")).toBe(false);
      expect(agentReadingsOf("libredb")).toEqual([]);
      expectNotReviewed(
        thrownBy(() => assertStatementsReviewed("libredb")),
        "libredb",
      );
      // No legacy engine with agent readings is left outside the crafted catalog since Oracle's and Db2's moves into
      // their provider packages, so no untouched engine holds the vacuity line here (backlog PP397).
    });
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("an admitted package's engine is read at its register row's grant by the statement review, the agent readings, the language grant and the engine pack resolvers, and at each claim's restrictive value where no row or another digest's row exists", async () => {
    const rowed = admittedFor("acme-rowed", admittedManifest("acmerowed", withLoosestClaims));
    const bare = admittedFor("acme-bare", admittedManifest("acmebare", withLoosestClaims));
    const stale = admittedFor("acme-stale", admittedManifest("acmestale", withLoosestClaims));
    const granted: Partial<RegisterGrants> = {
      agentExecution: true,
      statementLanguage: "sql",
      agentReadings: Object.freeze(["sessions"] as const),
    };
    const register = parseGrantRegister(
      [
        packageRow(rowed, "acmerowed", granted),
        // A row for another digest of the same package and engine grants nothing.
        packageRow({ ...stale, digest: generatedDigest() }, "acmestale", granted),
      ],
      LEGACY_ENGINE_IDS,
    );
    const catalog = composeServerCatalog([rowed, bare, stale] as readonly AdmittedForCatalog[], [], register);

    await withCatalog(catalog, () => {
      // The register row's grant: the readings the request and the row both hold.
      expect(thrownBy(() => assertStatementsReviewed("acmerowed" as DatabaseType))).toBeNull();
      expect(agentReadingsOf("acmerowed" as DatabaseType)).toEqual(["sessions"]);
      expect(RUN_HEADER_VOCABULARY.hasReading("acmerowed")).toBe(true);

      // No row, or a row for another digest: each claim's restrictive value.
      for (const type of ["acmebare", "acmestale"]) {
        expectNotReviewed(
          thrownBy(() => assertStatementsReviewed(type as DatabaseType)),
          type,
        );
        expect(agentReadingsOf(type as DatabaseType)).toEqual([]);
        expect(RUN_HEADER_VOCABULARY.hasReading(type)).toBe(false);
      }

      // The row's language grant: the family pack itself, since Studio holds no code overlay of a package's engine.
      const sql = agentLanguagePack("sql");
      expect(grantedAgentLanguage("acmerowed")).toBe("sql");
      expect(agentEnginePack("acmerowed")).toBe(sql);
      expect(runServerPack(undefined, "acmerowed")).toBe(sql.server);
      // No row, or a row for another digest: no language, so no engine pack.
      for (const type of ["acmebare", "acmestale"]) {
        expect(grantedAgentLanguage(type)).toBeNull();
        expect(thrownBy(() => agentEnginePack(type))).toEqual(
          new Error(`no engine pack for ${type}: Studio grants it no statement language`),
        );
      }
      // An engine the catalog does not serve is refused by the catalog's refusal.
      expect(thrownBy(() => agentEnginePack("acmegone"))).toBeInstanceOf(UnknownProviderError);
      expect(thrownBy(() => runServerPack(undefined, "acmegone"))).toBeInstanceOf(UnknownProviderError);
    });
    const refused = [{ name: "acme-rowed", version: "1.0.0", engines: ["acmerowed"], code: "PROVIDER_LOAD_FAILED" }];
    await withCatalog(composeServerCatalog([bare], refused, register), () => {
      expect(thrownBy(() => agentEnginePack("acmerowed"))).toBeInstanceOf(ProviderUnavailableError);
      expect(thrownBy(() => grantedAgentLanguage("acmerowed"))).toBeInstanceOf(ProviderUnavailableError);
    });
    expect(serverCatalogInstalled()).toBe(false);
  });
});
