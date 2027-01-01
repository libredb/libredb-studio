/**
 * What the browser reads of the engines the server serves: the answer of `GET /api/engines` (src/app/api/engines/route.ts)
 * and the engine facts the login page draws; the server composes both from the served records
 * (src/lib/catalog/served-client-catalog.ts). Shared by the server and the browser: besides type imports, it loads only
 * the refusal sentences (src/lib/db/type-id-sentences.ts) and the three errors a refusal is raised as
 * (src/lib/db/errors.ts, which loads only the API error codes), so a module the browser loads may import it.
 *
 * Every list is an ordered array rather than an object keyed by id: the order is stated by the data, and no lookup a browser
 * makes can meet an `Object.prototype` key.
 *
 * It is also the browser's engine catalog store: the page holds the catalog the route answered
 * (`EngineCatalogProvider` in src/components/client-catalog-provider.tsx, read through `useEngineCatalog` in
 * src/hooks/use-client-catalog.ts; the published library holds the catalog its bundle composes,
 * src/workspace/library-catalog.ts), and every reader decides with the values below:
 * - `readClientCatalog` reads the route's body, refusing by name a body that is not a client catalog;
 * - `engineOf` answers the served engine a value names;
 * - `engineRefusal` is the one client type gate on the served engines: null for an engine the catalog serves;
 *   otherwise the refusal and its sentence, the FND-1 sentences of ./type-id for an absent, malformed or
 *   unknown value, and the server's own sentence for an engine that is not in use and for one only refused packages
 *   name, which names no package;
 * - `servedEngine` answers the served engine a value names, raising any other value as the server raises it for the
 *   same value;
 * - `connectionEngineRefusal` is the gate of a published component a host hands a connection's type and capabilities.
 * A value is never normalised (no trimming, no lowercasing), and each lookup is a `Map` lookup, so a value such as
 * `"constructor"` is unknown rather than answered by `Object.prototype`.
 */
import type { EngineGrants } from "@/lib/db/claim-grants";
import {
  EngineNotInUseError,
  ProviderUnavailableError,
  type TypeIdRefusal,
  UnknownProviderError,
} from "@/lib/db/errors";
import type { EngineRecord } from "@/lib/db/server-catalog";
import type { ShowcaseEntry } from "./login-showcase";
import {
  ABSENT_TYPE_SENTENCE,
  MALFORMED_TYPE_SENTENCE,
  notInUseTypeSentence,
  UNTYPED_CAPABILITIES_SENTENCE,
  unavailableTypeSentence,
  unknownTypeSentence,
} from "@/lib/db/type-id-sentences";

/**
 * The grants of an engine's claims the browser reads, each Studio's grant from the engine's record (`grants`): the write
 * reach, the SSH tunnel refusal, the masking exemption, agent execution, the agent statement language, the agent
 * readings Studio grants, which decide whether the operations workflow opens, and the confirmation gate's grants
 * (`GateGrants` in src/lib/db/statement-language-row.ts): whether the engine's statement language decides the gate's
 * answer alone and whether its text is read as SQL, which stand beside the declared confirmation part of its client facts
 * (`languageConfirmation`), whether its register row reviewed the grammar it declares, and the exempt forms it grants,
 * empty for every engine whose grammar no register row reviewed; and the storage class granted to each field the engine
 * declares for itself (`connectionFieldClasses`, in declaration order), which the connection dialog reads to mask and
 * require a declared secret, empty for an engine that declares none; and the grants the standalone app's AI access
 * panel reads for a user's own connection (#3632): the agent credential's form, whether an agent read needs one, whether
 * the engine is read only beneath read roots, and whether it is offered to MCP clients; and the server level at the
 * choice of database, whose field tells a connection that reaches a whole server from one that names its own database.
 */
export type ClientEngineGrants = Pick<
  EngineGrants,
  | "writeReach"
  | "sshTunnel"
  | "maskingExemptColumns"
  | "agentExecution"
  | "agentReadings"
  | "statementLanguage"
  | "decidesAlone"
  | "readsSqlText"
  | "reviewedGrammar"
  | "confirmExemptForms"
  | "connectionFieldClasses"
  | "agentCredential"
  | "agentCredentialRequired"
  | "readRootsRequired"
  | "exposable"
  | "serverLevelAtCatalogChoice"
>;

/**
 * The agent rail's words for an engine granted a statement language declared as data: the reads arm's qualifier, title
 * and body, composed by the server from the language's declared text and filled with the per-statement bounds agent
 * mode runs under, and the plan posture's, present exactly where the language's data states one (`agentRailOf` in
 * src/lib/agent/posture.ts). Display text: the panel shows the `readings` words, and no module of Studio shows `reads` or `plan`. The
 * members are the posture copy's (`AgentPostureCopy` in src/lib/agent/languages/pack.ts), written out rather than
 * imported, since the published package's declarations reach this module and may reach no agent module
 * (tests/unit/agent-package-boundary.test.ts).
 */
export interface ClientAgentRail {
  readonly reads: { readonly qualifier: string; readonly title: string; readonly body: string };
  readonly plan?: { readonly qualifier: string; readonly title: string; readonly body: string };
  /**
   * The words of the curated readings the language states and of its recommendation card, present exactly where it
   * states a reading: the timeline shows a run's declared events, refusals, shortfalls and recorded cards in them
   * (`foldLedgerEntries` in src/components/agent/timeline.ts).
   */
  readonly readings?: ClientAgentReadingWords;
}

/**
 * A text of a provider package's declared words as the package wrote it: a string, or parts joined with nothing between
 * them, each a string or a fill naming the value the browser writes in its place (`fillAgentText` in
 * src/lib/agent/languages/declared-client.ts, the one filler of declared texts). Written out rather than imported from
 * the SDK, for the reason the rail's members are.
 */
export type ClientAgentText = string | readonly (string | { readonly fill: string })[];

/**
 * What the timeline says of one event a curated reading writes: its headline and detail as declared, and the names of
 * the reading's input fields, which fill them by the values the event stores, a field the model left out as the empty
 * string. An evidence event's texts are also filled with `rows`, the rows the reading answered.
 */
export interface ClientAgentEventWords {
  readonly fields: readonly string[];
  readonly headline: ClientAgentText;
  readonly detail: ClientAgentText;
}

/**
 * The words of the curated readings a statement language declared as data states, by their stored spellings, each
 * read with `Object.hasOwn`: `evidence`, the event a reading that answered rows writes, by its kind; `refusalEvents`, the
 * event a refusal writes, by its kind; `refusalHeadlines`, what a refusal is called, by its code; and `shortfalls`,
 * what a verdict says of a shortfall, by its id. Every text but an event's is filled with no value.
 */
export interface ClientAgentReadingWords {
  readonly evidence: Readonly<Record<string, ClientAgentEventWords>>;
  readonly refusalEvents: Readonly<Record<string, ClientAgentEventWords>>;
  readonly refusalHeadlines: Readonly<Record<string, ClientAgentText>>;
  readonly shortfalls: Readonly<Record<string, ClientAgentText>>;
  /** The words of the language's recommendation card, present exactly where it states one. */
  readonly card?: ClientAgentCardWords;
}

/**
 * What the timeline says of a recommendation a statement language's card recorded: `change`, the word the card's stored
 * event carries; `fields`, the card's fields as it states them, by which the browser reads a stored event's values
 * (`readAgentCardValues` of the SDK); `headline` and `caveat`, lines filled with no value, the caveat shown after the
 * event's rationale; and `quoted`, the change as the person reads it, filled with the card's leaves and its groups of
 * leaves by path (`declaredCardFills` in src/lib/agent/languages/declared-client.ts). Written out rather than imported
 * from the SDK, for the reason the rail's members are.
 */
export interface ClientAgentCardWords {
  readonly change: string;
  readonly fields: readonly ClientAgentCardField[];
  readonly headline: ClientAgentText;
  readonly caveat: ClientAgentText;
  readonly quoted: ClientAgentText;
}

/** A value of a recommendation card the model writes: a text of at most `maxLength` code units, or a DNS label. */
export interface ClientAgentCardLeaf {
  readonly name: string;
  readonly kind: "text" | "dnsLabel";
  readonly required: boolean;
  readonly maxLength?: number;
}

/** A group of a card's leaves, the deepest a card's fields go. */
export interface ClientAgentCardLeafGroup {
  readonly name: string;
  readonly kind: "group";
  readonly fields: readonly ClientAgentCardLeaf[];
}

/** A field at the top of a card: a leaf, or a group of leaves and groups of leaves. */
export type ClientAgentCardField =
  | ClientAgentCardLeaf
  | {
      readonly name: string;
      readonly kind: "group";
      readonly fields: readonly (ClientAgentCardLeaf | ClientAgentCardLeafGroup)[];
    };

/**
 * The SQL text of an engine the browser reads, served where its record's grant says a register row reviewed the grammar
 * it declares: the record's declared SQL text, by reference, which holds no
 * redaction, and how the confirmation gate reads its grammar's explain claim. The browser composes its grammar row from
 * `declared` (`sqlTextOf` in src/lib/db/sql-grammar), and the gate reads it with the grants the entry serves beside it.
 */
export interface ClientSqlText {
  readonly declared: NonNullable<EngineRecord["sqlText"]>;
  readonly explainReading: EngineRecord["explainReading"];
}

/** What a question to the agent can be limited to on an engine, by the words of the engine's own levels. */
export interface ClientAgentContainers {
  /** The levels, the outer one first. Of a connection that reaches a whole server, those below its database. */
  readonly levels: readonly { readonly label: string; readonly labelPlural: string }[];
  /** What a question without a choice covers: every container, or only the one the connection opens on. */
  readonly reads: "all" | "default";
}

/**
 * One served engine as the browser reads it: its id, its client facts as its record holds them, its grants, its SQL
 * text where a register row reviewed its grammar, its agent rail's words, its declared relatives, its declared
 * presentation, whether its package declares a catalog capture, a reading of its columns' values and the object tree,
 * and what a question to the agent can be limited to.
 */
export interface ClientEngine {
  readonly id: string;
  readonly client: EngineRecord["client"];
  readonly grants: ClientEngineGrants;
  /**
   * The engine's declared SQL text and explain reading, served only where `grants.reviewedGrammar` holds and its record
   * states SQL text; null otherwise, and every browser reader of its statements then reads them with no grammar.
   */
  readonly sqlText: ClientSqlText | null;
  /**
   * The compatible products the engine's package declares as its relatives, as its record holds them (declared data):
   * each product, its tested versions and its notes. Empty for an engine whose package declares none.
   */
  readonly relatives: EngineRecord["relatives"];
  /**
   * How the engine's package declares Studio draws it, as its record holds it (declared data):
   * its labels, its icon's shapes and its identity colour. Null where it declares none.
   */
  readonly presentation: EngineRecord["presentation"];
  /**
   * Whether the engine's package declares a catalog capture on the dialect its register row grants (declared data,
   * `grantedDialect` in src/lib/db/granted-dialect.ts), which is exactly where the server composes the engine's
   * grounding as a composed catalog read. No browser module of Studio reads it.
   */
  readonly declaredCatalogCapture: boolean;
  /**
   * Whether that dialect declares a reading of the values of columns with few different values (declared data): the AI
   * access panel draws the setting only where it does.
   */
  readonly declaredColumnValues: boolean;
  /**
   * Whether the engine's package offers the object tree (`objects.tree`, declared data), so its sessions list objects:
   * the connection dialog offers the choice not to read the object list on connect only where it does. An object model
   * alone does not say it, since a package may state one for its key scan and offer no tree.
   */
  readonly declaredObjectTree: boolean;
  /**
   * What a question can be limited to, as the route that takes a choice reads it (`questionLimitOf` in
   * src/lib/db/question-limit.ts): null where the engine has no level of containers, where its record says that an
   * agent's session lists nothing, and where Studio cannot tell which tables a request names.
   */
  readonly agentContainers: ClientAgentContainers | null;
  /**
   * Null where the engine is granted no statement language or a module language, whose words are Studio's code.
   * The published library's catalog (`LIBRARY_CATALOG` in src/workspace/library-catalog.ts) serves null for every
   * engine, one granted a language declared as data included: composing the words would load agent modules into the
   * package, which tests/unit/agent-package-boundary.test.ts refuses, and no library component draws the agent panel.
   */
  readonly agentRail: ClientAgentRail | null;
}

/** An engine only refused packages name, with the codes they were refused with and no package name. */
export interface UnavailableEngine {
  readonly id: string;
  readonly codes: readonly string[];
}

/**
 * An engine that is on the server and not in use, as a list and a search name it: its display name, the compatible
 * products its package declares, and the starts of an address that are its own.
 */
export interface EngineNotInUse {
  readonly id: string;
  readonly name: string;
  readonly products: readonly string[];
  readonly pastePrefixes: readonly string[];
}

/**
 * The answer of `GET /api/engines`: every served engine in the catalog's order, the unavailable ids in its order, and
 * the engines not in use in the picker's order, a member left out where every engine is in use.
 */
export interface ClientCatalog {
  readonly engines: readonly ClientEngine[];
  readonly unavailable: readonly UnavailableEngine[];
  readonly notInUse?: readonly EngineNotInUse[];
}

/** What the login page draws of the catalog, composed on the server (`loginCatalogFacts`). */
export interface LoginCatalogFacts {
  /** The served engines whose location is external. */
  readonly databaseEngines: number;
  /** The served engines on which Studio grants agent execution. */
  readonly agentExecutionEngines: number;
  /** The wire-compatible products' names: each served engine's declared relatives in catalog order. */
  readonly wireCompatibleNames: readonly string[];
  /**
   * Every served engine the login page's showcase draws, in the order distribution/showcase-order.json states, then
   * each one it does not list in the picker's order (`loginShowcaseOf` in ./login-showcase).
   */
  readonly showcase: readonly ShowcaseEntry[];
}

/** What a list shows beside a connection of a refused engine: whether it cannot be opened, or is one not in use. */
export type RefusalWord = "Unavailable" | "Not in use";

/**
 * Why `engineRefusal` refuses a value, with the word a list shows for it: one of the three FND-1 reasons, an engine only
 * refused packages name, or an engine that is on the server and not in use.
 */
export type EngineRefusal =
  | (TypeIdRefusal & { readonly word: "Unavailable" })
  | {
      readonly reason: "not-in-use";
      readonly typeId: string;
      readonly name: string;
      readonly sentence: string;
      readonly word: "Not in use";
    }
  | {
      readonly reason: "unavailable";
      readonly typeId: string;
      readonly codes: readonly string[];
      readonly sentence: string;
      readonly word: "Unavailable";
    };

/** A catalog's engines by id, served, unavailable and not in use. */
interface CatalogIndex {
  readonly served: ReadonlyMap<string, ClientEngine>;
  readonly unavailable: ReadonlyMap<string, UnavailableEngine>;
  readonly notInUse: ReadonlyMap<string, EngineNotInUse>;
}

/** Each catalog's index, built on its first lookup; a catalog is never changed once read. */
const INDEXES = new WeakMap<ClientCatalog, CatalogIndex>();

/**
 * `catalog`'s index.
 *
 * @throws {Error} For an id the catalog names twice, in one list or in two: a host defect.
 */
function indexOf(catalog: ClientCatalog): CatalogIndex {
  const known = INDEXES.get(catalog);
  if (known !== undefined) return known;
  const served = new Map<string, ClientEngine>();
  const unavailable = new Map<string, UnavailableEngine>();
  const notInUse = new Map<string, EngineNotInUse>();
  const named = (id: string): void => {
    if (served.has(id) || unavailable.has(id) || notInUse.has(id)) {
      throw new Error(
        `The engine catalog names ${JSON.stringify(id)} more than once, served, unavailable or not in use: a host defect, since the server's composition refuses it.`,
      );
    }
  };
  for (const engine of catalog.engines) {
    named(engine.id);
    served.set(engine.id, engine);
  }
  for (const engine of catalog.unavailable) {
    named(engine.id);
    unavailable.set(engine.id, engine);
  }
  for (const engine of catalog.notInUse ?? []) {
    named(engine.id);
    notInUse.set(engine.id, engine);
  }
  const index = { served, unavailable, notInUse };
  INDEXES.set(catalog, index);
  return index;
}

/** The served engine `value` names in `catalog`, or null: a value that is not exactly an id the catalog serves. */
export function engineOf(catalog: ClientCatalog, value: unknown): ClientEngine | null {
  return typeof value === "string" ? (indexOf(catalog).served.get(value) ?? null) : null;
}

/**
 * null for an id `catalog` serves; otherwise why it is refused, in this order: absent (undefined, null or ""),
 * malformed (not a string), unavailable (an id only refused packages name, with its codes and the server's sentence),
 * not in use (with its name and the server's sentence), unknown.
 *
 * @throws {Error} For a catalog that names an id twice, in one list or in two: a host defect.
 */
export function engineRefusal(catalog: ClientCatalog, value: unknown): EngineRefusal | null {
  return engineOf(catalog, value) === null ? unservedRefusal(catalog, value) : null;
}

/**
 * Why `catalog` refuses `value`, which it does not serve: `engineRefusal`'s answer for every such value, which both it
 * and `servedEngine` read, so neither reads a refusal that could be null for a value the catalog does not serve.
 */
function unservedRefusal(catalog: ClientCatalog, value: unknown): EngineRefusal {
  if (value === undefined || value === null || value === "")
    return { reason: "absent", sentence: ABSENT_TYPE_SENTENCE, word: "Unavailable" };
  if (typeof value !== "string") return { reason: "malformed", sentence: MALFORMED_TYPE_SENTENCE, word: "Unavailable" };
  const index = indexOf(catalog);
  const unavailable = index.unavailable.get(value);
  if (unavailable !== undefined) {
    return {
      reason: "unavailable",
      typeId: value,
      codes: unavailable.codes,
      sentence: unavailableTypeSentence(value, unavailable.codes),
      word: "Unavailable",
    };
  }
  const unused = index.notInUse.get(value);
  if (unused !== undefined) {
    const { name } = unused;
    return { reason: "not-in-use", typeId: value, name, sentence: notInUseTypeSentence(name), word: "Not in use" };
  }
  return { reason: "unknown", typeId: value, sentence: unknownTypeSentence(value), word: "Unavailable" };
}

/**
 * The error `refusal` is raised as: `ProviderUnavailableError` for an engine only refused packages name, with its id
 * and codes, as the server raises it; `EngineNotInUseError` for one not in use, as the server raises it; otherwise
 * `UnknownProviderError`, as the closed union's gate raises it. A reason without an error here does not compile.
 */
export function engineRefusalError(
  refusal: EngineRefusal,
): UnknownProviderError | ProviderUnavailableError | EngineNotInUseError {
  switch (refusal.reason) {
    case "unavailable":
      return new ProviderUnavailableError(refusal.sentence, refusal.typeId, refusal.codes);
    case "not-in-use":
      return new EngineNotInUseError(refusal.name, refusal.typeId);
    case "absent":
    case "malformed":
    case "unknown":
      return new UnknownProviderError(refusal);
  }
}

/**
 * The served engine `value` names in `catalog`. A browser read refuses what the server refuses for the same value, with
 * the same error: `engineRefusal`'s refusal raised as the server's `servedEngineRecord` raises it. A reader past the
 * availability gate (the connection manager decides a connection with `engineRefusal` before it opens it) only ever
 * holds a served engine's id, so any other value is a defect of the caller, raised by name rather than read as some
 * default engine.
 *
 * @throws {UnknownProviderError} For an absent, malformed or unknown value, with the FND-1 sentence.
 * @throws {ProviderUnavailableError} For an id only refused packages name, with the server's sentence and codes.
 * @throws {EngineNotInUseError} For an engine that is not in use, with the server's sentence.
 * @throws {Error} For a catalog that names an id twice, in one list or in two: a host defect.
 */
export function servedEngine(catalog: ClientCatalog, value: unknown): ClientEngine {
  const engine = engineOf(catalog, value);
  if (engine !== null) return engine;
  throw engineRefusalError(unservedRefusal(catalog, value));
}

/**
 * The names of the connection fields the engine `value` names in `catalog` declares for itself
 * (`client.connection.declaredFields`), in declaration order, less each field its declaration states cosmetic: what a
 * connection of that engine holds beside core's fields that decides where it reaches, so the payload's resolution key
 * reads them (`connectionResolutionKey` in src/hooks/use-connection-payload.ts). A cosmetic field changes only how the
 * connection is presented, so an editable seed copy differing in it alone still resolves to its seed. Empty for an
 * engine that declares none, and for a value `catalog` does not serve, whose connection is read by core's fields alone.
 */
export function declaredFieldNames(catalog: ClientCatalog, value: unknown): readonly string[] {
  const engine = engineOf(catalog, value);
  return engine === null
    ? []
    : engine.client.connection.declaredFields.filter(({ cosmetic }) => !cosmetic).map(({ name }) => name);
}

/**
 * Why a component cannot read the connection a host describes with `databaseType` and `capabilities`, or null when it
 * can: an engine `catalog` serves, with or without capabilities, or neither value, which is no connection open.
 * Capabilities without a type are refused as `absent` with `UNTYPED_CAPABILITIES_SENTENCE`, since an engine's facts are
 * read by its type; any other type as `engineRefusal` refuses it.
 */
export function connectionEngineRefusal(
  catalog: ClientCatalog,
  databaseType: unknown,
  capabilities: unknown,
): EngineRefusal | null {
  if (databaseType === undefined) {
    return capabilities === undefined
      ? null
      : { reason: "absent", sentence: UNTYPED_CAPABILITIES_SENTENCE, word: "Unavailable" };
  }
  return engineRefusal(catalog, databaseType);
}

/** A body of GET /api/engines that is not a client catalog. */
export class ClientCatalogShapeError extends Error {
  constructor(reason: string) {
    super(`The body GET /api/engines answered is not a client catalog: it ${reason}.`);
    this.name = "ClientCatalogShapeError";
  }
}

/** Whether `value` is an object and not an array. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is an array of texts. */
function isTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((member) => typeof member === "string");
}

/**
 * The body of GET /api/engines as a `ClientCatalog`, the same object: it checks what the store reads (an object with an
 * `engines` and an `unavailable` array, each engine an object with a string `id` and a `client` and a `grants` object,
 * each unavailable engine an object with a string `id` and an array of string `codes`, and, where the body has a
 * `notInUse`, an array of objects with a string `id` and `name` and arrays of string `products` and `pastePrefixes`, no
 * id twice) and never the client facts, which the server's census holds.
 *
 * @throws {ClientCatalogShapeError} Naming the first member that is not as the store reads it.
 */
export function readClientCatalog(body: unknown): ClientCatalog {
  if (!isObject(body)) throw new ClientCatalogShapeError("is not an object");
  const { engines, unavailable, notInUse = [] } = body;
  if (!Array.isArray(engines)) throw new ClientCatalogShapeError("has no engines array");
  if (!Array.isArray(unavailable)) throw new ClientCatalogShapeError("has no unavailable array");
  if (!Array.isArray(notInUse)) throw new ClientCatalogShapeError("has a notInUse that is not an array");
  const ids = new Set<string>();
  const named = (id: string): void => {
    if (ids.has(id)) throw new ClientCatalogShapeError(`names ${JSON.stringify(id)} twice`);
    ids.add(id);
  };
  engines.forEach((engine: unknown, at) => {
    if (!isObject(engine)) throw new ClientCatalogShapeError(`engine ${at} is not an object`);
    if (typeof engine.id !== "string") throw new ClientCatalogShapeError(`engine ${at} has no string id`);
    if (!isObject(engine.client)) throw new ClientCatalogShapeError(`engine ${at} has no client object`);
    if (!isObject(engine.grants)) throw new ClientCatalogShapeError(`engine ${at} has no grants object`);
    named(engine.id);
  });
  unavailable.forEach((engine: unknown, at) => {
    if (!isObject(engine)) throw new ClientCatalogShapeError(`unavailable engine ${at} is not an object`);
    if (typeof engine.id !== "string") throw new ClientCatalogShapeError(`unavailable engine ${at} has no string id`);
    if (!isTexts(engine.codes)) {
      throw new ClientCatalogShapeError(`unavailable engine ${at} has no array of string codes`);
    }
    named(engine.id);
  });
  notInUse.forEach((engine: unknown, at) => {
    const refuse = (reason: string) => new ClientCatalogShapeError(`engine ${at} not in use ${reason}`);
    if (!isObject(engine)) throw refuse("is not an object");
    if (typeof engine.id !== "string") throw refuse("has no string id");
    if (typeof engine.name !== "string") throw refuse("has no string name");
    if (!isTexts(engine.products)) throw refuse("has no array of string products");
    if (!isTexts(engine.pastePrefixes)) throw refuse("has no array of string pastePrefixes");
    named(engine.id);
  });
  return body as unknown as ClientCatalog;
}
