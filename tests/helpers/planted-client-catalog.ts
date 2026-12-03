/**
 * A browser's copy of a client catalog that serves planted package engines beside the bundled ones, and names engines
 * only refused packages name: composed by the server's composer from packages built in memory
 * (./package-catalog), read through `clientCatalogOf` and the canonical text parsed back, as `fetch` hands the page the
 * body of GET /api/engines. So every client member a later change adds to a record follows without a fixture of its
 * own.
 *
 * Kept apart from ./engine-catalog, which every reader test imports, so those tests load no admission or composer.
 */
import { randomUUID } from "node:crypto";
import type { RegisterGrants, RegisterPackageRow } from "@libredb/grant-register";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { type AdmittedForCatalog, composeServerCatalog, type RefusedForCatalog } from "@/lib/db/server-catalog-compose";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { agentRailOfRecords } from "./bundled-agent-registry";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ProviderFunctions } from "@libredb/provider-sdk/calls";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  type EditableManifest,
  packageRow,
  VALIDATOR,
} from "./package-catalog";
import { publishedPackageRegisterRows } from "./published-engines";
import { bundledProviderPackages } from "../../scripts/bundled-providers";

/** The code a planted refused package is refused with. */
export const PLANTED_REFUSAL_CODE = "PROVIDER_LOAD_FAILED";

/** A planted catalog: the server's composition and the browser's copy of its client catalog. */
export interface PlantedClientCatalog {
  readonly server: ServerCatalog;
  readonly client: ClientCatalog;
  /** The refused packages, each named and versioned with a marker generated at run time. */
  readonly refused: readonly RefusedForCatalog[];
}

/**
 * The bundled engines, then one admitted package per id of `served`, each serving that engine; and one refused package
 * per id of `unavailable`, each naming that engine and refused with `PLANTED_REFUSAL_CODE`. `edits` holds, by served
 * id, the edit applied to that engine's minimal manifest before it is admitted (`admittedManifest`), so its entry is
 * still composed from its declaration; `manifestEdits` holds, by served id, the edit applied to that package's whole
 * manifest, such as a declared relative (`withDeclaredRelative`); `rows` holds, by served id, the grants of a register
 * row Studio's register gains for that engine's package (`packageRow`), such as the classes of its declared fields, and
 * a served id it holds none for has no row.
 */
export function plantedClientCatalog(
  served: readonly string[],
  unavailable: readonly string[] = [],
  edits: Readonly<Record<string, (engine: EditableEngine) => void>> = {},
  manifestEdits: Readonly<Record<string, (manifest: EditableManifest) => void>> = {},
  rows: Readonly<Record<string, Partial<RegisterGrants>>> = {},
): PlantedClientCatalog {
  const refused = unavailable.map(
    (id): RefusedForCatalog => ({
      name: `acme-refused-${randomUUID()}`,
      version: `1.0.0-${randomUUID()}`,
      engines: [id],
      code: PLANTED_REFUSAL_CODE,
    }),
  );
  const admitted = served.map((id) =>
    admittedFor(
      `acme-served-${id}`,
      admittedManifest(
        id,
        Object.hasOwn(edits, id) ? edits[id] : undefined,
        [],
        Object.hasOwn(manifestEdits, id) ? manifestEdits[id] : undefined,
      ),
    ),
  );
  const register = STUDIO_GRANT_REGISTER.withPackageRows(
    admitted.flatMap((pkg, index) => {
      const id = served[index];
      return Object.hasOwn(rows, id) ? [packageRow(pkg, id, rows[id])] : [];
    }),
  );
  const server = composeServerCatalog(admitted, refused, register);
  const client: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "planted client catalog",
    ),
  );
  return { server, client, refused };
}

/**
 * A copy of the browser's `catalog` whose engine `id` holds `grants` over its own, every other engine and the unavailable
 * ids as they are: the catalog a server would answer had Studio granted that engine so, which a browser reader cannot
 * tell from the route's body. Never a mock.
 *
 * @throws {Error} When `catalog` serves no engine `id`.
 */
export function withGrants(
  catalog: ClientCatalog,
  id: string,
  grants: Partial<ClientCatalog["engines"][number]["grants"]>,
): ClientCatalog {
  if (!catalog.engines.some((engine) => engine.id === id)) {
    throw new Error(`withGrants was handed ${JSON.stringify(id)}, which the catalog does not serve`);
  }
  return JSON.parse(
    JSON.stringify({
      engines: catalog.engines.map((engine) =>
        engine.id === id ? { ...engine, grants: { ...engine.grants, ...grants } } : engine,
      ),
      unavailable: catalog.unavailable,
    }),
  );
}

/** The members `withClientConnection` writes over an engine's connection facts and over its connection form. */
export interface ClientConnectionMembers {
  readonly connection?: Partial<ClientCatalog["engines"][number]["client"]["connection"]>;
  readonly form?: Partial<ClientCatalog["engines"][number]["client"]["connection"]["form"]>;
}

/**
 * A copy of the browser's `catalog` whose engine `id` holds `members.connection` over its `client.connection` and
 * `members.form` over its `client.connection.form`, every other engine and the unavailable ids as they are: the catalog
 * a server would answer had the engine declared those connection facts, which the dialog cannot tell from the route's
 * body. Never a mock, and no shared table is changed.
 *
 * @throws {Error} When `catalog` serves no engine `id`.
 */
export function withClientConnection(
  catalog: ClientCatalog,
  id: string,
  members: ClientConnectionMembers,
): ClientCatalog {
  if (!catalog.engines.some((engine) => engine.id === id)) {
    throw new Error(`withClientConnection was handed ${JSON.stringify(id)}, which the catalog does not serve`);
  }
  return JSON.parse(
    JSON.stringify({
      engines: catalog.engines.map((engine) => {
        if (engine.id !== id) return engine;
        const { connection } = engine.client;
        return {
          ...engine,
          client: {
            ...engine.client,
            connection: {
              ...connection,
              ...members.connection,
              form: { ...connection.form, ...members.form },
            },
          },
        };
      }),
      unavailable: catalog.unavailable,
    }),
  );
}

/**
 * A copy of the browser's `catalog` whose engine `id` is granted the statement language `statementLanguage` and carries
 * `agentRail` as its agent rail's words, every other engine and the unavailable ids as they are: the entry a server
 * would answer had Studio granted that engine a language declared as data and composed its words. Never a mock.
 *
 * @throws {Error} When `catalog` serves no engine `id`.
 */
export function withAgentRail(
  catalog: ClientCatalog,
  id: string,
  statementLanguage: string,
  agentRail: ClientCatalog["engines"][number]["agentRail"],
): ClientCatalog {
  const granted = withGrants(catalog, id, { statementLanguage });
  return {
    engines: granted.engines.map((engine) => (engine.id === id ? { ...engine, agentRail } : engine)),
    unavailable: granted.unavailable,
  };
}

/**
 * The published server catalog: the bundled engines, then each package `distribution/bundled-providers.json` lists,
 * admitted from its committed manifest under the name, version and digest of its grant row
 * (`publishedPackageRegisterRows`, read from the manifest's own grants), and composed against Studio's register with
 * those rows added, as boot admission adds a bundled package's manifest grants. Only data is read: the manifests and
 * the register, never the package's code.
 *
 * @throws {Error} Naming the package, for a listed package whose manifest the validator refuses or that has no row.
 */
export function publishedServerCatalog(): ServerCatalog {
  const { admitted, rows } = publishedPackagesAdmitted();
  return composeServerCatalog(admitted, [], STUDIO_GRANT_REGISTER.withPackageRows(rows));
}

/**
 * {@link publishedServerCatalog} with each listed package's function table, read from the record its entry
 * (`src/index.ts`) exports, so a host call of a package function, such as a dialect's request functions on the server
 * (`writePackageRequest`), runs the package's own code. Unlike {@link publishedServerCatalog}, this imports the code of
 * every listed package.
 *
 * @throws {Error} Naming the package, for a listed package whose manifest the validator refuses or that has no row.
 */
export async function publishedServerCatalogWithFunctions(): Promise<ServerCatalog> {
  const { admitted, rows } = publishedPackagesAdmitted({ functions: await publishedFunctionTables() });
  return composeServerCatalog(admitted, [], STUDIO_GRANT_REGISTER.withPackageRows(rows));
}

/**
 * Each listed package's function table, keyed by the package's directory (`packages/provider-<id>`), read from the
 * record its entry (`src/index.ts`) exports. It imports the code of every listed package.
 */
export async function publishedFunctionTables(): Promise<Record<string, ProviderFunctions>> {
  const root = path.resolve(import.meta.dir, "..", "..");
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  const functions: Record<string, ProviderFunctions> = {};
  for (const directory of listed.packages) {
    const entry = pathToFileURL(path.join(root, ...directory.split("/"), "src", "index.ts")).href;
    const record = ((await import(entry)) as { default: { readonly functions?: ProviderFunctions } }).default;
    functions[directory] = record.functions ?? {};
  }
  return functions;
}

/**
 * The packages {@link publishedServerCatalog} composes, each admitted from its committed manifest, and their grant rows.
 * With `bundled`, each is admitted as boot admits the distribution's list, bundled and at its own directory, so the
 * sample its manifest declares is read (`bundledPackageSamples` in src/lib/provider-host/declared-samples.ts). With
 * `functions`, each package is admitted with the function table it holds by the package's directory, and with none
 * where it holds no entry.
 *
 * @throws {Error} Naming the package, for a listed package whose manifest the validator refuses or that has no row.
 */
export function publishedPackagesAdmitted(
  options: { readonly bundled?: boolean; readonly functions?: Readonly<Record<string, ProviderFunctions>> } = {},
): {
  readonly admitted: readonly AdmittedForCatalog[];
  readonly rows: readonly RegisterPackageRow[];
} {
  const root = path.resolve(import.meta.dir, "..", "..");
  const listed = bundledProviderPackages(root);
  if (!listed.ok) throw new Error(listed.refusal);
  const rows = publishedPackageRegisterRows(root);
  const admitted = listed.packages.map((directory) => {
    const raw = JSON.parse(readFileSync(path.join(root, ...directory.split("/"), "libredb-provider.json"), "utf8"));
    const verdict = VALIDATOR.validate(raw);
    if (!verdict.admitted) throw new Error(`${directory}'s manifest is refused: ${JSON.stringify(verdict.refusals)}`);
    const row = rows.find(({ engine }) => engine === verdict.manifest.engines[0]?.id);
    if (row === undefined) throw new Error(`${directory} has no grant row`);
    return admittedFor(row.package.name, verdict.manifest, {
      version: row.package.version,
      digest: row.package.digest,
      ...(options.functions?.[directory] === undefined ? {} : { functions: options.functions[directory] }),
      ...(options.bundled === true ? { bundled: true, directory: path.join(root, ...directory.split("/")) } : {}),
    });
  });
  return { admitted, rows };
}

/** The browser's copy of {@link publishedServerCatalog}'s client catalog, as GET /api/engines answers it. */
export function publishedClientCatalog(): ClientCatalog {
  const server = publishedServerCatalog();
  return JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "published client catalog",
    ),
  );
}
