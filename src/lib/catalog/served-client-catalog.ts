/**
 * The server's composition of what the browser reads of the engines it serves. Server-only: it hashes with
 * node:crypto and reads the server's engine catalog, so no module the browser loads imports it.
 *
 * - `servedClientCatalog` answers the client catalog `GET /api/engines` serves (src/app/api/engines/route.ts): every
 *   served engine, legacy or package alike and in the catalog's order, with its id, its client facts as its record
 *   holds them (`EngineRecord.client`, declared data) and the grants the browser reads, each Studio's grant from the
 *   record (`ClientEngineGrants` in ./client-catalog); then every id only refused packages name, with the codes they
 *   were refused with and no package name. It never reads a record's source, its offers, its grammar, its statement
 *   language data or any other grant, so the body holds no package name, version, digest or code, no register row, no
 *   claim request, no grammar or SQL text and no agent, MCP or request-form text of a language.
 * - With it, the catalog's canonical text (`canonicalJsonText`, members sorted, no white space) and its strong entity
 *   tag, the text's SHA-256 in lower-case hex between double quotes. One catalog has one text and one tag in every
 *   module instance of the process, and a process that installs another package set answers another tag.
 * - `loginCatalogFacts` answers what the public login page draws (`LoginCatalogFacts`): the count of served engines
 *   whose location is external, the count on which Studio grants agent execution, both read from the served records,
 *   and the wire-compatible products' names, from `WIRE_COMPATIBLE_ENGINES` (src/lib/db/compatibility.ts), which no
 *   record holds yet.
 *
 * Each is composed once per installed catalog, keyed by the Map of served records (`servedEngines`), so a catalog
 * installed later is never answered from an earlier composition and nothing is composed at load. Both read the boot's
 * state first: a read while boot has begun and not installed the catalog is a defect of Studio's own composition order
 * (`ClientCatalogOrderError`), and a read after a boot that ended unfinished is that boot's failure
 * (`ClientCatalogBootUnfinishedError`), never an answer composed from the bundled set. A served process never meets
 * either, since `register()` installs the catalog before the server handles a request.
 */
import { createHash } from "node:crypto";
import type {
  ClientCatalog,
  ClientEngine,
  ClientEngineGrants,
  LoginCatalogFacts,
  UnavailableEngine,
} from "@/lib/catalog/client-catalog";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { WIRE_COMPATIBLE_ENGINES } from "@/lib/db/compatibility";
import {
  type EngineRecord,
  serverCatalogBooting,
  serverCatalogBootUnfinished,
  servedEngines,
  unavailableEngines,
} from "@/lib/db/server-catalog";

/** A read of the client catalog or the login page's facts while boot has begun and not installed the catalog. */
export class ClientCatalogOrderError extends Error {
  /** `read` names what was read and its verb, such as "The client catalog was". */
  constructor(read: string) {
    super(
      `${read} read while the server's engine catalog was still being composed at boot. Boot installs the catalog before the server serves any request, so this read is a defect of Studio's own composition order.`,
    );
    this.name = "ClientCatalogOrderError";
  }
}

/**
 * A read of the client catalog or the login page's facts after the server's engine catalog's boot ended by an error
 * before it installed the catalog: the boot's failure, never an answer composed from the bundled set.
 */
export class ClientCatalogBootUnfinishedError extends Error {
  /** `read` names what was read and its verb, such as "The client catalog was". */
  constructor(read: string) {
    super(
      `${read} read after the server's engine catalog's boot began and did not finish: the boot ended by an error before it installed the catalog, so no engine is served.`,
    );
    this.name = "ClientCatalogBootUnfinishedError";
  }
}

/** The served catalog's client catalog, its canonical text and its strong entity tag. */
export interface ServedClientCatalog {
  readonly catalog: ClientCatalog;
  /** The catalog's canonical text, the body `GET /api/engines` answers. */
  readonly text: string;
  /** The text's SHA-256 in lower-case hex between double quotes: a strong entity tag. */
  readonly etag: string;
}

/** The grants of `grants` the browser reads, member by member. */
function clientGrantsOf(grants: EngineRecord["grants"]): ClientEngineGrants {
  return Object.freeze({
    writeReach: grants.writeReach,
    sshTunnel: grants.sshTunnel,
    maskingExemptColumns: grants.maskingExemptColumns,
    agentExecution: grants.agentExecution,
    statementLanguage: grants.statementLanguage,
    decidesAlone: grants.decidesAlone,
    readsSqlText: grants.readsSqlText,
  });
}

/**
 * The client catalog of `engines` and `unavailable`, in their order: each record's id, its client facts by reference
 * and its grants the browser reads, then each unavailable id with its codes. Pure.
 */
export function clientCatalogOf(
  engines: ReadonlyMap<string, EngineRecord>,
  unavailable: ReadonlyMap<string, readonly string[]>,
): ClientCatalog {
  return Object.freeze({
    engines: Object.freeze(
      [...engines.values()].map(
        (record): ClientEngine =>
          Object.freeze({ id: record.id as string, client: record.client, grants: clientGrantsOf(record.grants) }),
      ),
    ),
    unavailable: Object.freeze([...unavailable].map(([id, codes]): UnavailableEngine => Object.freeze({ id, codes }))),
  });
}

/**
 * `compose` of the served records, once per installed catalog in `cache`, after the boot's state allows the read
 * `read` names.
 */
function composedOnce<T>(
  cache: WeakMap<ReadonlyMap<string, EngineRecord>, T>,
  read: string,
  compose: (engines: ReadonlyMap<string, EngineRecord>) => T,
): T {
  if (serverCatalogBootUnfinished()) throw new ClientCatalogBootUnfinishedError(read);
  if (serverCatalogBooting()) throw new ClientCatalogOrderError(read);
  const engines = servedEngines();
  let composed = cache.get(engines);
  if (composed === undefined) {
    composed = compose(engines);
    cache.set(engines, composed);
  }
  return composed;
}

/** Each client catalog of this module instance, by the Map of served records it was composed from. */
const SERVED = new WeakMap<ReadonlyMap<string, EngineRecord>, ServedClientCatalog>();

/** Each login page's facts of this module instance, by the Map of served records they were composed from. */
const LOGIN = new WeakMap<ReadonlyMap<string, EngineRecord>, LoginCatalogFacts>();

/**
 * The served catalog's client catalog, its canonical text and its entity tag, composed once per installed catalog.
 *
 * @throws {ClientCatalogOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {ClientCatalogBootUnfinishedError} After a boot that ended by an error before it installed the catalog.
 * @throws {Error} `canonicalJsonText`'s host defect, for a record that holds a value that is not JSON.
 */
export function servedClientCatalog(): ServedClientCatalog {
  return composedOnce(SERVED, "The client catalog was", (engines) => {
    const catalog = clientCatalogOf(engines, unavailableEngines());
    const text = canonicalJsonText(catalog, "client catalog");
    const etag = `"${createHash("sha256").update(text).digest("hex")}"`;
    return Object.freeze({ catalog, text, etag });
  });
}

/**
 * The login page's engine facts of the served records, composed once per installed catalog: the external engines and
 * the engines Studio grants agent execution on, counted, and `WIRE_COMPATIBLE_ENGINES`' names until the records hold the
 * wire-compatible products.
 *
 * @throws {ClientCatalogOrderError} While boot has begun and not yet installed the server's engine catalog.
 * @throws {ClientCatalogBootUnfinishedError} After a boot that ended by an error before it installed the catalog.
 */
export function loginCatalogFacts(): LoginCatalogFacts {
  return composedOnce(LOGIN, "The login page's engine facts were", (engines) => {
    const records = [...engines.values()];
    return Object.freeze({
      databaseEngines: records.filter(({ client }) => client.location === "external").length,
      agentExecutionEngines: records.filter(({ grants }) => grants.agentExecution).length,
      wireCompatibleNames: Object.freeze(WIRE_COMPATIBLE_ENGINES.map(({ name }) => name)),
    });
  });
}
