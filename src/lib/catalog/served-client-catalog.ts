/**
 * The server's composition of what the browser reads of the engines it serves. Server-only: it hashes with
 * node:crypto and reads the server's engine catalog, so no module the browser loads imports it.
 *
 * - `servedClientCatalog` answers the client catalog `GET /api/engines` serves (src/app/api/engines/route.ts): every
 *   served engine, legacy or package alike and in the catalog's order, with its id, its client facts as its record
 *   holds them (`EngineRecord.client`, declared data) and the grants the browser reads, each Studio's grant from the
 *   record (`ClientEngineGrants` in ./client-catalog), its declared SQL text and explain reading where the record's
 *   grant says a register row reviewed its grammar (`ClientSqlText`), its declared relatives and presentation as
 *   its record holds them (`EngineRecord.relatives` and `EngineRecord.presentation`, declared data), and whether its
 *   package declares a catalog capture on the dialect its register row grants (`ClientEngine.declaredCatalogCapture`);
 *   then every id only refused packages name, with the codes they were refused with and no package name. Each served
 *   engine granted a statement language declared as data carries its agent rail's words (`ClientAgentRail`), the
 *   reads arm of the language's client facet filled with the per-statement bounds agent mode runs under, and its plan
 *   arm where the language states one, composed by
 *   `agentRailOf` (src/lib/agent/posture.ts) over the server's registry of client facets,
 *   `clientPacksOf(composeDeclaredLanguages(servedLanguageData()))`, the very registry object `servedClientPacks()`
 *   answers (both are memoized per list), without loading the server packs; every other engine carries null. It reads
 *   a record's source only for that one boolean of its granted dialect, and never its offers, its composed grammar, its
 *   statement language data or any other grant, so the
 *   body holds no package name, version, digest or code, no register row, no claim request, no redaction, no grammar
 *   or SQL text no register row reviews, no agent text of a language but the rail's posture words of an engine's
 *   granted declared language, and no MCP or request-form text. It composes with `clientCatalogOf` (./client-catalog-of), the pure composer the published
 *   library composes its catalog with.
 * - With it, the catalog's canonical text (`canonicalJsonText`, members sorted, no white space) and its strong entity
 *   tag, the text's SHA-256 in lower-case hex between double quotes. One catalog has one text and one tag in every
 *   module instance of the process, and a process that installs another package set answers another tag.
 * - `loginCatalogFacts` answers what the public login page draws (`LoginCatalogFacts`): the count of served engines
 *   whose location is external, the count on which Studio grants agent execution, both read from the served records,
 *   and the wire-compatible products' names: the bundled rows of `WIRE_COMPATIBLE_ENGINES`
 *   (src/lib/db/compatibility.ts), which no record holds, then each served record's declared relatives in catalog
 *   order; and the showcase, every served engine in the order distribution/showcase-order.json states
 *   (`loginShowcaseOf` in ./login-showcase), the file imported here so the server's bundle carries it and read once
 *   when this module loads.
 * - `operatorOnlyFieldsOf` answers the fields the served record of a connection's type declares for itself with no
 *   dialog, the names the browser's record lists as operator-only, which the managed connection list withholds from
 *   the browser (src/app/api/connections/managed/route.ts). It reads the one record by the connection's type
 *   (`serverEngine`) and composes nothing.
 *
 * The first two are composed once per installed catalog, keyed by the Map of served records (`servedEngines`), so a catalog
 * installed later is never answered from an earlier composition and nothing is composed at load. Both read the boot's
 * state first: a read while boot has begun and not installed the catalog is a defect of Studio's own composition order
 * (`ClientCatalogOrderError`), and a read after a boot that ended unfinished is that boot's failure
 * (`ClientCatalogBootUnfinishedError`), never an answer composed from the bundled set. A served process never meets
 * either, since `register()` installs the catalog before the server handles a request.
 */
import { createHash } from "node:crypto";
import { clientPacksOf, composeDeclaredLanguages } from "@/lib/agent/languages/declared-registry";
import { agentRailOf } from "@/lib/agent/posture";
import type { ClientCatalog, LoginCatalogFacts } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { loginShowcaseOf, readShowcaseOrder } from "@/lib/catalog/login-showcase";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { WIRE_COMPATIBLE_ENGINES } from "@/lib/db/compatibility";
import {
  type EngineRecord,
  serverCatalogBooting,
  serverEngine,
  serverCatalogBootUnfinished,
  servedEngines,
  unavailableEngines,
} from "@/lib/db/server-catalog";
import { servedLanguageData } from "@/lib/db/operations/served-language-data";
import showcaseOrder from "../../../distribution/showcase-order.json";

/** The showcase order the distribution states, read once: a malformed file stops the module's load by name. */
const SHOWCASE_ORDER = readShowcaseOrder(showcaseOrder);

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
 * @throws {Error} `agentRailOf`'s host defects, for a granted language the server's registry holds no facet for or
 *   whose facet offers words the entry does not carry.
 */
export function servedClientCatalog(): ServedClientCatalog {
  return composedOnce(SERVED, "The client catalog was", (engines) => {
    const packs = clientPacksOf(composeDeclaredLanguages(servedLanguageData()));
    const catalog = clientCatalogOf(engines, unavailableEngines(), (record) => agentRailOf(record, packs));
    const text = canonicalJsonText(catalog, "client catalog");
    const etag = `"${createHash("sha256").update(text).digest("hex")}"`;
    return Object.freeze({ catalog, text, etag });
  });
}

/**
 * The login page's engine facts of the served records, composed once per installed catalog: the external engines and
 * the engines Studio grants agent execution on, counted, the wire-compatible products' names, the bundled rows of
 * `WIRE_COMPATIBLE_ENGINES` and then each served record's declared relatives in catalog order, and the showcase of the
 * served records in the distribution's order (`loginShowcaseOf`).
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
      wireCompatibleNames: Object.freeze([
        ...WIRE_COMPATIBLE_ENGINES.map(({ name }) => name),
        ...records.flatMap(({ relatives }) => relatives.map(({ product }) => product)),
      ]),
      showcase: loginShowcaseOf(records, SHOWCASE_ORDER),
    });
  });
}

/**
 * The fields the server's record of `type`, a connection's type, declares for itself with no dialog
 * (`connection.operatorOnlyFields`), in declaration order: fields only the operator's seed file or an embedder's own code
 * sets, which no listing sent to a browser holds. None for a type the server serves no record of: a connection of such
 * a type holds no field Studio copied for an engine.
 */
export function operatorOnlyFieldsOf(type: unknown): readonly string[] {
  const engine = serverEngine(type);
  return engine.kind === "served" ? engine.engine.connection.operatorOnlyFields : [];
}
