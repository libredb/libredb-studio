/**
 * The open context of an admitted provider package's engine: what core hands
 * a package's `open`, built here from a connection, the server catalog's record of its engine and the caller's
 * execution context, and from nothing else.
 *
 * `packageOpenContext` answers:
 * - `engine` and `connectionId`: the engine's id and the connection's id, and `seedId`, the seed's id, exactly where the
 *   connection is the operator's seed of that id (its id is `seed:` and its `seedId`). Every request that names a
 *   `seed:` id is resolved from the operator's seed file (`resolveServedConnection` in src/lib/seed/resolve-connection.ts),
 *   so a caller's own record never reaches the open with such an id, and a `seedId` an inline record carries is not
 *   handed on.
 * - `connection`: for each field the engine's declaration names (`connection.fields`) and each field it declares for
 *   itself with no dialog (`connection.operatorOnlyFields`, set only by the operator's seed file), the connection's own
 *   value where it sets one, a blank in a field that names the database at the record's server level read as none
 *   (`leavesBlank` in src/lib/db/server-level.ts), and nothing else, so a secret reaches a package only under a field
 *   name its declaration states. No SSH
 *   tunnel configuration, no agent credential field (`agentUser`, `agentPassword`), no field the declaration does not
 *   name and no host path field the record's grant names (`grants.hostPathFields`) is handed on: a host path reaches a
 *   package only as core admitted it, below. A read-only session's open is handed a copy whose `user` and `password` the factory set to
 *   the seed's agent credential (`agentSessionConnection` in src/lib/db/factory.ts), and reads that copy here as any
 *   other connection. A value outside
 *   the contract's value forms (a text, a finite number, a boolean, a list of texts) is refused by its field, never by
 *   its value. Where core opened the connection's SSH tunnel (the connection carries `TUNNEL_FAR_END`, which only
 *   `tunnelledConnection` in src/lib/db/factory.ts sets, from the tunnel's own `remoteHost` and `remotePort`), `host`
 *   and `port` are the tunnel's local end, the values that copy holds, handed whatever fields the declaration names,
 *   so a tunnel core opened is always usable; for an engine whose host is an endpoint URL, that `host` is the same URL
 *   at the tunnel's local end, its scheme and path kept (`hostAtLocalEnd` in src/lib/db/host-endpoint.ts).
 * - `admittedFile`: where the record's grant opens a local file (`grants.opensLocalFile`, which reads its
 *   restrictive value, true, for an engine with no register row), the file the connection names as core admitted it,
 *   by `admittedFile` in src/lib/db/provider-files.ts: read from `database`,
 *   or from the connection string, a leading `file:` removed, where the declaration accepts one; `:memory:` as it is;
 *   otherwise the absolute path, resolved against the working directory now. Studio's own storage files, a path in a
 *   providers directory, a path in a state directory a served engine record declares, a path the check cannot read, a
 *   NUL byte, a name that is not text and a connection string that
 *   names no file after its scheme are refused by name, naming no provider, the unreadable path by the filesystem's
 *   error code alone, never the path. A connection that names no file is handed none, and the package's own open
 *   refuses it in its own words. The member is set by the admission alone, never from a value the connection carries,
 *   and `database` and `connectionString` stay as the connection holds them.
 * - `admittedHostPaths`: exactly where the record offers host files (`offers.hostFiles`, which a package record holds
 *   where its register row names every host path field its grant holds), the files core admitted for the host path
 *   fields the record's grant names, by `admittedHostPaths` in
 *   src/lib/db/provider-files.ts: a frozen record of absolute paths, each resolved against the working directory now,
 *   empty where the connection sets none. Studio's own storage files, a path in a providers directory, a path the check
 *   cannot read, a NUL byte and a value that is not text are refused by name, `<field>: ` first where the path was
 *   read, naming no provider, the unreadable path by the filesystem's error code alone, never the path; a path in a
 *   declared state directory is admitted. The member is set by the admission alone, never from a value the connection
 *   carries. A record that offers no host files is handed none: the one ordered open check refuses a host path field
 *   such a connection sets (`assertOpenable` in src/lib/db/open-check.ts, step 9, which `openEngine` in ./open-engine
 *   runs before it builds this context).
 * - `agentReadRoots`: exactly where the record's grant states `readRootsRequired`, the caller's execution context asks
 *   for `readOnly` and the connection sets its `agentReadRoots`, a frozen copy of those roots, held to core's form rule
 *   (`handedReadRoots` in src/lib/db/read-roots.ts), and no key on any other open, the editor's included. A read-only
 *   statement session (`readOnly` and `sendsStatements`) of such a record whose connection sets none is refused here,
 *   whatever the caller checked before, so no package is ever opened to be sent statements with nothing to bound what
 *   it reads; a read-only metadata session of it is handed none. Roots that are not a well-formed list are refused by
 *   the field's name, never by a value.
 * - `stateDirectory`: exactly where the record declares a state directory, which the server catalog's composer leaves
 *   only for a package Studio's own distribution ships whose manifest states one (`runtime.stateDirectory`; any other
 *   package that states one is refused at every open by the open check's claims step), the root core resolved at this
 *   open (`packageStateDirectory` in src/lib/db/provider-files.ts): the variable's trimmed value
 *   where it is set and absolute, the variable read at each open, and otherwise `<name>` under Studio's data
 *   directory. A relative value, and a default root that is one of Studio's own storage files or lies in a providers
 *   directory, are refused by name, naming no provider and no path. Core creates nothing there.
 * - `serverLevel`: exactly where the request states it (`PackageOpenRequest.serverLevel`), the open of a server-level
 *   connection's server session, and no key on any other open: such a connection names no database in any of its
 *   server level's fields (`namesDatabase` in src/lib/db/server-level.ts), so the package
 *   is told it opens the server, whose databases it lists, and not a database of it.
 * - `tunnelFarEnd`: exactly where core opened the tunnel, a frozen copy of the address it forwards to, read off the
 *   tunnel and never off the record. `tunnelRoute` is never handed: no package keys anything on the bastion.
 * - `tls`: a copy of the connection's `ssl` when it sets one whose mode the declaration lists (`connection.tls.modes`),
 *   refused by name otherwise.
 * - `egress`: core's egress decision (src/lib/db/egress-decision.ts), with private hosts reachable for an entry of the
 *   operator's own seed file (`OPERATOR_SEED` in src/lib/types.ts), and `socketEgress`, the socket egress service built
 *   from it (`packageSocketEgress`), which every later call of the session gets too.
 * - `metadataEgress`: exactly where the package's manifest states a metadata endpoint (`runtime.metadataEndpoint`), the
 *   record's grant holds `metadataEndpoint`, the connection is an operator's seed whose credential text the server side
 *   wrote (`managed` exactly true and not a seed file row read in literal mode, the facts `policy.managed` and
 *   `policy.literalSeedFile` hand on) and the opt-in variable the endpoint names reads exactly `true` through the
 *   package's declared environment, a metadata egress service for the one host the endpoint declares
 *   (`metadataEgressOf`), and no key on any other open. It is handed on the open alone; `socketEgress` is unchanged. `trust`: core's trust material
 *   (src/lib/db/trust-material.ts) when the declaration reads it, an empty list otherwise, so the file
 *   `NODE_EXTRA_CA_CERTS` names is read only for such an engine.
 * - `policy`: a read-only statement session (both `readOnly` and `sendsStatements`) exactly where the caller's
 *   execution context asks for both, the provider factory's read-only statement session
 *   (`getOrCreateReadOnlyStatementSession` in src/lib/db/factory.ts); `readOnly` alone where the caller
 *   asks for `readOnly` without `sendsStatements`, the factory's read-only metadata session
 *   (`getOrCreateReadOnlyMetadataSession`); and neither otherwise: the editor's, the metadata session's
 *   and a one-shot run's; the caller's file-access posture as a definite boolean; the write refusal (`refuseWrites`)
 *   exactly where the connection's own read-only switch is on (`readOnly: true`, a seed's or the dialog's), whatever
 *   the session, since an engine whose grants reach no write keeps that mode and its package reads it (a package's
 *   read-only seed stage refuses a seed whose key resolved to nothing), while a read-only statement session's
 *   boundary is the package's; the operator's grant (`managed`) and the literal seed file marker.
 * - `pool`: core's defaults for a session every caller shares, or the owner's share for an owned one
 *   (docs/GOVERNANCE.md#per-user-providers), or the smaller pool the open asks for, the metadata session's, shared or
 *   owned alike (`PackageOpenRequest.pool`).
 * - `deadline` and `signal`: the caller's, the deadline being the open's start plus the engine's connect budget
 *   (`packageConnectBudget`).
 * - `env`: the package's declared environment (`packageEnvironment`), a variable declared as a path resolved against the
 *   directory Studio was started from, which every later call of the session gets too, beside `socketEgress`.
 * - `studioVersion`: Studio's version, read when the context is built, where the build reports one (`callStudioVersion`
 *   in src/lib/app-version.ts), and no key where it reports none, as every later call's context carries it.
 * - `statementTimeoutMs`: the statement timeout the open's caller states (`PackageOpenRequest.statementTimeoutMs`): a
 *   one-shot run's own (`withOneShotSession` in src/lib/api/one-shot-session.ts), and on every other Studio open the
 *   connection's query timeout or Studio's default (`connectionStatementTimeout` in src/lib/db/statement-timeout.ts);
 *   no key where a request states none, which `openEngine` refuses as a host defect. It is no deadline, and the package
 *   bounds its connect's waits by it.
 * - `operatorQueryTimeoutMs`: the connection's own query timeout, exactly where it sets one a call may run under.
 * No `tunnelRoute` or `timezone`: a tunnel core opens is handed as above.
 */
import { lookup as runtimeLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import {
  type ConfirmationConnection,
  confirmationConnection,
  type ConnectionFieldValue,
  type ConnectionFieldValues,
  DEFAULT_CONNECT_BUDGET_MS,
  type EnvReader,
  envReader,
  isStatementTimeout,
  type OpenContext,
  type SocketEgress,
  type TlsSettings,
} from "@libredb/provider-sdk/calls";
import type { MetadataEndpoint, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { callStudioVersion } from "@/lib/app-version";
import { egressDecision } from "@/lib/db/egress-decision";
import { DatabaseConfigError, markNotSent } from "@/lib/db/errors";
import { linkLocalRefusingSocketEgress, socketEgress } from "@/lib/db/http/egress-policy";
import { openedHostOf } from "@/lib/db/http/endpoint";
import { admittedFile, admittedHostPaths, type FileRefusalForm, packageStateDirectory } from "@/lib/db/provider-files";
import { handedReadRoots } from "@/lib/db/read-roots";
import { type EngineConnection, type EngineRecord, servedPackage } from "@/lib/db/server-catalog";
import { leavesBlank } from "@/lib/db/server-level";
import { trustMaterial } from "@/lib/db/trust-material";
import { DEFAULT_POOL_CONFIG, type EgressDecision, type ProviderExecutionContext } from "@/lib/db/types";
import {
  LITERAL_SEED_FILE,
  OPERATOR_SEED,
  TUNNEL_FAR_END,
  type TunnelFarEnd,
  type WithLiteralSeedFile,
  type WithOperatorSeed,
  type WithTunnelFarEnd,
} from "@/lib/types";
import { declaredPathValue, launchDirectory } from "./launch-directory";
import { recordSocketEgressRefusal } from "./socket-egress-refusals";

/** What `packageOpenContext` builds an open context from. */
export interface PackageOpenRequest {
  /** The connection, where core opened its SSH tunnel the copy `tunnelledConnection` makes (src/lib/db/factory.ts). */
  readonly connection: EngineConnection & WithLiteralSeedFile & WithOperatorSeed & WithTunnelFarEnd;
  readonly engine: EngineRecord;
  /**
   * The caller's file-access posture, under governance the owner and the owner's pool size, and, for a read-only
   * statement session, `readOnly` and `sendsStatements` both set, for a read-only metadata session `readOnly` alone.
   */
  readonly execution: ProviderExecutionContext;
  /** When the open must have answered: its start plus `packageConnectBudget(engine)`. */
  readonly deadline: number;
  readonly signal: AbortSignal;
  /**
   * The pool core chose for this session, when it chose one: the metadata session's, which opens none until a read asks
   * and holds at most `max`, shared or owned. Absent, the pool is core's defaults or the owner's share.
   */
  readonly pool?: { readonly min: 0; readonly max: number };
  /**
   * Set only on the open of a server-level connection's server session, the cached one
   * (`PACKAGE_SERVER_PLACE` in src/lib/db/factory.ts) or a one-shot run's (`OneShotRun.serverLevel` in
   * src/lib/api/one-shot-session.ts), handed to the package as `OpenContext.serverLevel`: the session lists the
   * server's databases and serves no other objects call.
   */
  readonly serverLevel?: true;
  /**
   * The statement timeout the open's caller runs under, checked by `openEngine` (./open-engine), which requires one on
   * every open of a package: a one-shot run's own, the connection's on every other. Absent only on a request built
   * outside `openEngine`, and the package then bounds its connect by the deadline alone.
   */
  readonly statementTimeoutMs?: number;
}

/** How long the host waits for an open of `engine`: the budget its declaration states, or the host's default. */
export function packageConnectBudget(engine: EngineRecord): number {
  return engine.catalog.connectBudgetMs ?? DEFAULT_CONNECT_BUDGET_MS;
}

/**
 * The package's declared environment: a reader that answers a name its manifest declares in `runtime.env` with what
 * Studio's process reads for it, and refuses any other name by name without reading it. A name declared
 * as a path (`path`) is answered by `declaredPathValue` in ./launch-directory: a relative value resolved against the
 * directory Studio was started from where its launcher stated one, and the value as set otherwise.
 *
 * @throws {DatabaseConfigError} From a read of a name declared as a path, when the launch directory is stated and is
 *   not absolute.
 */
export function packageEnvironment(manifest: ProviderManifest): EnvReader {
  const declared = manifest.runtime.env;
  const paths = new Set((declared ?? []).filter((declaration) => declaration.path === true).map(({ name }) => name));
  return envReader(declared, (name) =>
    paths.has(name) ? declaredPathValue(process.env[name], launchDirectory()) : process.env[name],
  );
}

/**
 * `error` marked not-sent, and recorded as core's own refusal where it is a `DatabaseConfigError`
 * (`recordSocketEgressRefusal` in ./socket-egress-refusals), so a package call that rejects with it is answered in the
 * sentence and code core raised it with.
 */
function recordedRefusal<E>(error: E): E {
  markNotSent(error);
  if (error instanceof DatabaseConfigError) recordSocketEgressRefusal(error);
  return error;
}

/** `checked`, with every error it hands the socket's callback marked and recorded as `recordedRefusal` does. */
function recordingLookup(checked: LookupFunction): LookupFunction {
  return (hostname, options, callback) => {
    checked(hostname, options, (error, ...answer) => {
      if (error !== null) recordedRefusal(error);
      (callback as (...args: unknown[]) => void)(error, ...answer);
    });
  };
}

/**
 * The socket egress service a package's calls are handed: core's socket rule, `linkLocalRefusingSocketEgress`, with
 * link-local and metadata addresses always refused, under `decision`, which the
 * service holds and nothing else; it reads no setting itself. `lookup(host)` throws core's refusal for a literal the
 * rule refuses, before any socket exists, and otherwise answers the lookup the socket dials through, which checks every
 * DNS answer and hands the checked address to the socket. Every refusal is core's `DatabaseConfigError` with core's
 * sentence, marked not-sent and recorded where it is raised (`recordSocketEgressRefusal` in ./socket-egress-refusals),
 * both the one `lookup` throws and the one the lookup hands the socket's callback, so a package call that rejects with
 * it is answered as core's own refusal from that record, in the sentence and code core raised it with, whatever the
 * object holds by then (`studioFailureAnswer` in src/lib/api/package-errors.ts). A resolver's own error, such as
 * `ENOTFOUND`, is no `DatabaseError` and passes as it is.
 */
function packageSocketEgress(decision: EgressDecision): SocketEgress {
  return Object.freeze({
    lookup(host: string): LookupFunction {
      let lookup: LookupFunction;
      try {
        lookup = linkLocalRefusingSocketEgress(host, decision);
      } catch (error) {
        throw recordedRefusal(error);
      }
      return recordingLookup(lookup);
    },
  });
}

/** The form of a metadata host variable's value: a host, an IPv6 literal in brackets, and an optional :port. */
const METADATA_HOST_VALUE = /^(\[[^\]]+\]|[^:[\]/@?#\s]+)(?::\d{1,5})?$/;

/** `host` as the metadata egress service compares it: lower case, an IPv6 literal's brackets removed. */
function comparedHost(host: string): string {
  const lower = host.toLowerCase();
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
}

/**
 * The one host `endpoint` declares, as `comparedHost` writes it: the host part of the value of the variable its
 * `hostEnv` names, read through `env` and trimmed, where that is set and not empty, else its `defaultHost`; null where
 * the value is not a host with an optional :port, so the service answers no host at all (the package's own reading of
 * the variable refuses such a value in its words before it dials).
 */
function declaredMetadataHost(endpoint: MetadataEndpoint, env: EnvReader): string | null {
  const value = endpoint.hostEnv === null ? undefined : env.get(endpoint.hostEnv)?.trim();
  if (value === undefined || value === "") return comparedHost(endpoint.defaultHost);
  const match = METADATA_HOST_VALUE.exec(value);
  return match === null ? null : comparedHost(match[1] as string);
}

/**
 * The metadata egress service: `lookup(host)` answers only for `declared`, the one host the package's metadata
 * endpoint declares, compared as `comparedHost` writes both, with core's socket rule under `decision` and its
 * link-local refusal off (the private host guard, where the decision
 * blocks private hosts, still refuses in its own sentence), and the runtime's own lookup where that rule answers none;
 * every other host, and every host where `declared` is null, is refused with `METADATA_HOST_REFUSED` before any socket
 * exists. Every refusal is not-sent and recorded as the socket egress service's are (`recordedRefusal`).
 */
function packageMetadataEgress(declared: string | null, decision: EgressDecision): SocketEgress {
  return Object.freeze({
    lookup(host: string): LookupFunction {
      if (declared === null || comparedHost(host) !== declared) {
        throw recordedRefusal(new DatabaseConfigError(METADATA_HOST_REFUSED));
      }
      let lookup: LookupFunction | undefined;
      try {
        lookup = socketEgress(host, { refusesLinkLocal: false }, decision);
      } catch (error) {
        throw recordedRefusal(error);
      }
      return recordingLookup(lookup ?? (runtimeLookup as unknown as LookupFunction));
    },
  });
}

/**
 * The metadata egress service of an open of `connection` on `engine`, or undefined: handed only where the package's
 * manifest states a metadata endpoint, the record's grant holds `metadataEndpoint`, `connection` is server-written (its
 * `managed` exactly true, and not a seed file row read in literal mode) and the endpoint's opt-in variable reads exactly
 * `true` through `env`, the package's declared environment, which is read only once the other three hold.
 */
function metadataEgressOf(
  connection: EngineConnection & WithLiteralSeedFile,
  engine: EngineRecord,
  decision: EgressDecision,
  env: EnvReader,
): SocketEgress | undefined {
  const endpoint = servedPackage(engine).manifest.runtime.metadataEndpoint;
  if (endpoint === undefined || !engine.grants.metadataEndpoint) return undefined;
  if (connection.managed !== true || connection[LITERAL_SEED_FILE] === true) return undefined;
  if (env.get(endpoint.optInEnv) !== "true") return undefined;
  return packageMetadataEgress(declaredMetadataHost(endpoint, env), decision);
}

/**
 * Core's sentence for a host the metadata egress service does not answer: every host but the one metadata server the
 * package declares (`metadataEgressOf`). It names no host, so no connection's address reaches it.
 */
export const METADATA_HOST_REFUSED =
  "Studio dials only the metadata server the provider package declares through its metadata egress service, and this host is not that server, so nothing was sent.";

/** A not-sent configuration error with `sentence`: the open was never called. */
function refused(sentence: string): DatabaseConfigError {
  const error = new DatabaseConfigError(sentence);
  markNotSent(error);
  return error;
}

/** Whether `value` is one of the contract's connection field value forms. */
function isFieldValue(value: unknown): value is ConnectionFieldValue {
  if (typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * The values of the fields `engine` declares that `connection` sets, its `fields` and the fields it declares with no
 * dialog (`operatorOnlyFields`), and no other, and, where `farEnd` is set (core opened the connection's tunnel), the
 * connection's `host` and `port`, the tunnel's local end (for an engine whose host is an endpoint URL, `host` is that URL
 * at the local end), whatever it declares. A host path field the record's grant
 * names is never one of them, even where the declaration lists it: its file reaches the package only as core admitted
 * it (`packageHostPaths`). Neither is a field that names the database at the server level the record grants, where the
 * connection holds a blank in it: Studio reads it as no name (`leavesBlank`), and a package that read it as one would
 * refuse the server's own session.
 *
 * @throws {DatabaseConfigError} Not-sent, naming the field, for a value outside the contract's value forms.
 */
function declaredValues(
  connection: EngineConnection,
  engine: EngineRecord,
  farEnd: TunnelFarEnd | undefined,
): ConnectionFieldValues {
  const values: Record<string, ConnectionFieldValue> = {};
  const record = connection as unknown as Readonly<Record<string, unknown>>;
  const hostPathFields: readonly string[] = engine.grants.hostPathFields;
  const level = engine.grants.serverLevelAtCatalogChoice;
  for (const field of [...engine.connection.fields, ...engine.connection.operatorOnlyFields]) {
    if (hostPathFields.includes(field)) continue;
    if (level !== null && leavesBlank(level, record, field)) continue;
    const value = Object.hasOwn(record, field) ? record[field] : undefined;
    if (value === undefined || value === null) continue;
    if (!isFieldValue(value)) {
      throw refused(
        `The connection's ${field} is not a value Studio hands a provider package: it takes a text, a finite number, true or false, or a list of texts.`,
      );
    }
    values[field] = Array.isArray(value) ? Object.freeze([...value]) : value;
  }
  // A bare host is handed as the open check read it, one `/` at its end left off; a host the engine states as an
  // endpoint URL or as a name of its own is the package's to read, and is handed as written (`openedHostOf`).
  if (typeof values.host === "string") values.host = openedHostOf(engine.connection, values.host) as string;
  if (farEnd !== undefined) {
    values.host = connection.host as string;
    values.port = connection.port as number;
  }
  return Object.freeze(values);
}

/** The members of a connection's `ssl` a package is handed, each with the type it must have. */
const TLS_MEMBERS = Object.freeze({
  caCert: "string",
  clientCert: "string",
  clientKey: "string",
  rejectUnauthorized: "boolean",
} as const);

/**
 * A copy of the connection's `ssl` for a mode `engine` declares, or undefined when it sets none.
 *
 * @throws {DatabaseConfigError} Not-sent, for an `ssl` whose mode the declaration does not list or whose member is not
 * of its type.
 */
function tlsOf(connection: EngineConnection, engine: EngineRecord): TlsSettings | undefined {
  const ssl: unknown = connection.ssl;
  if (ssl === undefined || ssl === null) return undefined;
  const settings = ssl as Readonly<Record<string, unknown>>;
  const modes: readonly unknown[] = engine.connection.tlsModes;
  // A saved or seeded ssl may leave out the mode (src/lib/seed/types.ts). It is read as verify-full, the mode that
  // verifies most, so a panel naming no mode opens wherever the engine lists verify-full and never with less checking
  // than a stated mode; an engine that does not list verify-full refuses it as any mode it does not declare.
  const mode = typeof ssl === "object" && settings.mode === undefined ? "verify-full" : settings.mode;
  if (typeof ssl !== "object" || !modes.includes(mode)) {
    throw refused(
      "The connection's TLS mode is not one its provider package declares for the engine, so Studio does not open it.",
    );
  }
  const copy: Record<string, unknown> = { mode };
  for (const [member, type] of Object.entries(TLS_MEMBERS)) {
    const value = settings[member];
    if (value === undefined) continue;
    if (typeof value !== type) {
      throw refused(`The connection's TLS ${member} is not a ${type === "string" ? "text" : "boolean"}.`);
    }
    copy[member] = value;
  }
  return Object.freeze(copy) as unknown as TlsSettings;
}

/**
 * The pool of the open: the one the open asks for over core's defaults, else core's defaults for a session every caller
 * shares, else the owner's share.
 */
function poolOf(
  asked: PackageOpenRequest["pool"],
  owner: string | undefined,
  execution: ProviderExecutionContext,
): OpenContext["pool"] {
  if (asked !== undefined) return { ...DEFAULT_POOL_CONFIG, min: asked.min, max: asked.max };
  if (owner === undefined) return { ...DEFAULT_POOL_CONFIG };
  return { ...DEFAULT_POOL_CONFIG, min: 0, max: execution.ownerPoolMax as number };
}

/**
 * The form of every refusal of a file core admits for a package: naming no provider, and, for a path the check cannot
 * read, the filesystem's error code alone, never the path.
 */
const PACKAGE_FILE_FORM: FileRefusalForm = Object.freeze({ provider: undefined, filesystemDetail: "code" });

/**
 * The file core admits for `connection` where `engine`'s grant opens a local file, null where it admits none
 * (`admittedFile` in src/lib/db/provider-files.ts), read in the package form (`PACKAGE_FILE_FORM`).
 *
 * @throws {DatabaseConfigError} Not-sent, for a file the admission refuses.
 */
function packageFile(connection: EngineConnection, engine: EngineRecord): string | null {
  try {
    return admittedFile(engine, connection, PACKAGE_FILE_FORM);
  } catch (error) {
    markNotSent(error);
    throw error;
  }
}

/**
 * The files core admits for `connection`'s host path fields where `engine` offers host files, read in the package form
 * (`admittedHostPaths` in src/lib/db/provider-files.ts, `PACKAGE_FILE_FORM`), and null for a record that offers none,
 * whose set host path field the open check already refused.
 *
 * @throws {DatabaseConfigError} Not-sent, for a file the admission refuses.
 */
function packageHostPaths(connection: EngineConnection, engine: EngineRecord): Readonly<Record<string, string>> | null {
  if (!engine.offers.hostFiles) return null;
  try {
    return admittedHostPaths(engine, connection, PACKAGE_FILE_FORM);
  } catch (error) {
    markNotSent(error);
    throw error;
  }
}

/**
 * The root of the state directory `engine`'s record declares, resolved at this open, and undefined where it declares
 * none (`packageStateDirectory` in src/lib/db/provider-files.ts).
 *
 * @throws {DatabaseConfigError} Not-sent, for a relative variable or a default root that is one of Studio's own paths.
 */
function stateDirectoryOf(engine: EngineRecord): string | undefined {
  try {
    return packageStateDirectory(engine);
  } catch (error) {
    markNotSent(error);
    throw error;
  }
}

/** Whether `connection` is the operator's seed its `seedId` names: its id is that seed's `seed:` id. */
function isOperatorSeed(connection: EngineConnection): connection is EngineConnection & { readonly seedId: string } {
  return typeof connection.seedId === "string" && connection.id === `seed:${connection.seedId}`;
}

/**
 * The connection context handed to a package's confirmation reader, built with the SDK's `confirmationConnection` from
 * the engine's granted field classes and host path fields and `declaredValues`, or undefined where the engine's
 * confirmation reader is not a `package-function`. Opens no session, reads no file, and dials nothing.
 *
 * @throws {DatabaseConfigError} Not-sent, naming the field, for a value outside the contract's value forms.
 * @throws {TypeError} A host defect raised by `confirmationConnection`.
 */
export function packageConfirmationConnection(
  connection: EngineConnection,
  engine: EngineRecord,
): ConfirmationConnection | undefined {
  if (engine.statementLanguageData?.confirmation.reader !== "package-function") return undefined;
  return confirmationConnection({
    readOnly: connection.readOnly === true,
    ...(isOperatorSeed(connection) ? { seedId: connection.seedId } : {}),
    fieldClasses: engine.grants.connectionFieldClasses,
    hostPathFields: engine.grants.hostPathFields,
    values: declaredValues(connection, engine, undefined),
  });
}

/**
 * The open context core hands `request.engine`'s package for `request.connection`; see the module's docblock.
 *
 * @throws {DatabaseConfigError} Not-sent: for a field value outside the contract's value forms, for a TLS setting the
 * declaration does not take, for a local file or a host path file core does not admit, for a state directory root it
 * refuses, for read roots that are not a well-formed list, for an invalid `DB_HTTP_BLOCK_PRIVATE_HOSTS`, and, for an
 * engine that reads trust material, for an invalid file `NODE_EXTRA_CA_CERTS` names.
 * @throws {StudioProfileRefusal} Not-sent, `READ_ROOTS_REQUIRED`, for a read-only statement session of a record whose
 * grant requires read roots on a connection that sets none.
 */
export function packageOpenContext(request: PackageOpenRequest): OpenContext & { readonly socketEgress: SocketEgress } {
  const { connection, engine, execution } = request;
  const owner = execution.owner;
  const tls = tlsOf(connection, engine);
  // sendsStatements never reaches a package alone: a session opened to be sent statements here is always read-only.
  const readOnly = execution.readOnly === true;
  const decision = egressDecision();
  // `DB_HTTP_BLOCK_PRIVATE_HOSTS` keeps whoever names a host off the server's private network, and the operator named
  // this one's, so its open reaches them. The mark decides, never the `seed:` id, which rows others wrote carry too. The
  // addresses no connection reaches stay refused by the socket egress whatever the decision says, and the metadata
  // endpoint keeps the process's.
  const dialDecision: EgressDecision =
    connection[OPERATOR_SEED] === true ? { ...decision, blocksPrivateHosts: false } : decision;
  const farEnd = connection[TUNNEL_FAR_END];
  const values = declaredValues(connection, engine, farEnd);
  const readRoots = handedReadRoots(engine, connection, execution);
  const file = packageFile(connection, engine);
  const hostPaths = packageHostPaths(connection, engine);
  const stateDirectory = stateDirectoryOf(engine);
  const studioVersion = callStudioVersion();
  const env = packageEnvironment(servedPackage(engine).manifest);
  const metadataEgress = metadataEgressOf(connection, engine, decision, env);
  return {
    engine: engine.id,
    connectionId: connection.id,
    ...(isOperatorSeed(connection) && { seedId: connection.seedId }),
    connection: values,
    ...(file !== null && { admittedFile: file }),
    ...(hostPaths !== null && { admittedHostPaths: hostPaths }),
    ...(readRoots !== undefined && { agentReadRoots: readRoots }),
    ...(stateDirectory !== undefined && { stateDirectory }),
    ...(request.serverLevel === true && { serverLevel: true as const }),
    ...(farEnd !== undefined && { tunnelFarEnd: Object.freeze({ host: farEnd.host, port: farEnd.port }) }),
    ...(tls !== undefined && { tls }),
    egress: dialDecision,
    socketEgress: packageSocketEgress(dialDecision),
    ...(metadataEgress !== undefined && { metadataEgress }),
    trust: engine.connection.readsTrustMaterial ? trustMaterial() : { certificates: [] },
    policy: {
      readOnly,
      sendsStatements: readOnly && execution.sendsStatements === true,
      allowExternalFileAccess: execution.allowExternalFileAccess === true,
      refuseWrites: connection.readOnly === true,
      managed: connection.managed === true,
      literalSeedFile: connection[LITERAL_SEED_FILE] === true,
    },
    pool: poolOf(request.pool, owner, execution),
    deadline: request.deadline,
    signal: request.signal,
    env,
    ...(studioVersion !== undefined && { studioVersion }),
    ...(request.statementTimeoutMs !== undefined && { statementTimeoutMs: request.statementTimeoutMs }),
    ...(connection.queryTimeout !== undefined &&
      isStatementTimeout(connection.queryTimeout) && { operatorQueryTimeoutMs: connection.queryTimeout }),
  };
}
