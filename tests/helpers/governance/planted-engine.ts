/**
 * The planted engines a governed row names in the governance tests: provider package engines served from a catalog the
 * case installs, so admission reads each one's record exactly as it reads the record of an engine an operator's or the
 * distribution's package serves.
 *
 * `acmegov`, the engine of `GOVERNED_ENGINE`, declares the SDK's minimal manifest's fields (host, port, user, password
 * and database), opens no local file, is offered to MCP clients, reads no file access posture, so a caller whose file
 * access is denied, as every governed user's is, opens it, and requests the server level PostgreSQL states, its
 * databases selected by the field `database` (`governedServerLevel`), which its register row grants, so a governed row
 * without a database is SERVER_LEVEL_NOT_ALLOWED: the grants a networked engine's row states.
 */
import type { RegisterGrants } from "@libredb/grant-register";
import type { ProviderFunctions } from "@libredb/provider-sdk/calls";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog, type RefusedForCatalog } from "@/lib/db/server-catalog-compose";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  type EditableManifest,
  packageRow,
} from "../package-catalog";
import { DATABASE_SERVER_LEVEL, SCHEMA_MODEL } from "../server-level-package";

/**
 * The edit of a governed engine's declaration that requests `DATABASE_SERVER_LEVEL`, with `SCHEMA_MODEL` as its object
 * model, which the SDK requires beside a server level, as is the offer of objects.tree a package of it states.
 */
export function governedServerLevel(engine: EditableEngine): void {
  engine.objects = structuredClone(SCHEMA_MODEL) as never;
  engine.connection.serverLevel = { ...DATABASE_SERVER_LEVEL };
}

/** The edit of a governed engine's package manifest that offers objects.tree, which a server level requires. */
function offersTree(manifest: EditableManifest): void {
  (manifest.calls as Record<string, Record<string, unknown>>).objects.tree = "offered";
}

/** The planted engine a governed row names unless a case names another. */
export const GOVERNED_ENGINE = "acmegov";

/**
 * The grants of a governed engine's register row besides `packageRow`'s restrictive ones, also handed to
 * `admitSessionPackages` (tests/helpers/package-session-fixture.ts) for a governed package whose sessions a case opens.
 */
export const GOVERNED_GRANTS: Partial<RegisterGrants> = Object.freeze({
  opensLocalFile: false,
  readsFileAccessPosture: false,
  deniedFileAccessRefusal: null,
  serverLevelWithoutDatabase: true,
  exposable: true,
  readRootsRequired: false,
  agentCredentialRequired: false,
});

/** A planted engine of a governed catalog: its id, an edit of its declaration, its row's grants and its functions. */
export interface PlantedGovernedEngine {
  readonly id: string;
  /** Applied after the declaration is offered to MCP clients. */
  readonly edit?: (engine: EditableEngine) => void;
  /** An edit of its package's manifest, such as `withMetadataEndpoint`'s. */
  readonly editManifest?: (manifest: EditableManifest) => void;
  /** Applied over `GOVERNED_GRANTS`. */
  readonly grants?: Partial<RegisterGrants>;
  /** The function table of the engine's package, keyed by engine id. */
  readonly functions?: ProviderFunctions;
}

/**
 * A server catalog serving each of `engines` from an operator's package of its own (`acme-<id>`), with its register row,
 * beside a refused package naming each id of `refused`: `acmegov` alone unless a case names others. Each engine requests
 * the server level (`governedServerLevel`) and offers the tree before a case's own edits.
 */
export function governedCatalog(
  engines: readonly PlantedGovernedEngine[] = [{ id: GOVERNED_ENGINE }],
  refused: readonly string[] = [],
): ServerCatalog {
  const admitted = engines.map(({ id, edit, editManifest, functions }) =>
    admittedFor(
      `acme-${id}`,
      admittedManifest(
        id,
        (engine) => {
          engine.mcp.exposable = true;
          governedServerLevel(engine);
          edit?.(engine);
        },
        [],
        (manifest) => {
          offersTree(manifest);
          editManifest?.(manifest);
        },
      ),
      { functions },
    ),
  );
  const rows = admitted.map((pkg, index) => {
    const { id, grants } = engines[index] as PlantedGovernedEngine;
    return packageRow(pkg, id, { ...GOVERNED_GRANTS, ...grants });
  });
  const refusedPackages = refused.map(
    (id): RefusedForCatalog => ({
      name: `acme-refused-${id}`,
      version: "1.0.0",
      engines: [id],
      code: "PROVIDER_LOAD_FAILED",
    }),
  );
  return composeServerCatalog(admitted, refusedPackages, STUDIO_GRANT_REGISTER.withPackageRows(rows));
}
