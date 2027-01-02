/**
 * The one ordered open check (issue #2537): what core refuses before a session of any engine opens, read from the
 * engine's record (`EngineRecord` in ./server-catalog), its grants, its connection tables and its offers, and never from
 * a table keyed by type or from who serves the engine. Every engine opens through the one open function (`openEngine`
 * in src/lib/provider-host/open-engine.ts), which runs `assertOpenable` before the record's open of a package engine's
 * session, so one connection is refused by one sentence whichever package serves
 * its engine. Every cached session of a package's record (`openPackageEntry` in ./factory) also runs it before its cache
 * key and before its SSH tunnel opens, on the context it then opens with, as `assertOpenableBeforeTunnel`, which takes a
 * tunnel that is on and not yet opened, since the caller opens it next. The one-shot open
 * (`openEngineOnce` in ./factory, read by `withOneShotSession` in src/lib/api/one-shot-session.ts) runs it through the one
 * open function before the open, and, for a record that offers an SSH tunnel, inside the one-shot tunnel scope
 * (`withEngineOneShotTunnel` in ./factory) after the tunnel opens.
 *
 * IN THIS ORDER, the first refusal thrown, each a `DatabaseConfigError` that names no provider type, as a package
 * record's refusal names none:
 *
 * 1. enabled: an enabled set (./enabled-providers) that leaves the record's id out (`assertProviderEnabled`);
 * 2. read-only: a `readOnly` that is not a boolean, or true where `grants.readOnlyEnforced` is false
 *    (`assertReadOnlyHonoured`);
 * 3. claims: a refusal `grants.ungrantedRefusals` holds (`assertClaimsGranted`);
 * 4. the connection is plain data (`assertConnectionIsPlainData` in ./provider-connection, a present tunnel first);
 * 5. the execution context is plain data (`assertExecutionContextIsPlainData`);
 * 6. an owner without a whole pool size (`assertOwnerPoolHonoured`);
 * 7. a denied file-access posture where `grants.deniedFileAccessRefusal` refuses one;
 * 8. the SSH tunnel: for a record whose `grants.sshTunnel` is null, the grant taking a tunnel, core's decision
 *    (`assertProviderTunnel` in ./tunnel-decision), a tunnel that is on required to have been opened to connect, and
 *    its far end, before it is opened, held to the host form rule and to the egress policy's always-on link-local
 *    refusal; for a record whose grant takes none, a tunnel that is on is refused with
 *    the sentence its `grants.sshTunnel` holds (the declaration's refusal, its grant row's, or
 *    `UNGRANTED_SSH_TUNNEL_SENTENCE` in ./claim-grants), and one that is off must hold its `host` and `username` as
 *    text, which the cache key's route frames;
 * 9. host files: for a record whose `offers.hostFiles` is false, a field `grants.hostPathFields` names, set; a record
 *    that offers host files, a package record whose register row names every host path field
 *    its grant holds, refuses nothing here, since its open admits each file by name after the check;
 * 10. the process's egress decision (./egress-decision), an invalid setting refused;
 * 11. Studio's storage location (`storageLocation` in @/lib/data-dir), taken so the first open of a process with no
 *     boot hook takes it, whatever its engine;
 * 12. to connect only: a field `connection.refused` names, set;
 * 13. to connect only: a required secret the record's field rules declare, left blank (`requiredSecretOf` in
 *     ./connection-field-rules);
 * 14. to connect only: a `host` or a `port` its connection fields name,
 *     set to a value the open context would hand on, neither undefined nor null, held to `validateHost` and
 *     `validatePort` (./http/endpoint) and refused with their sentences, naming no provider (`assertHostAndPort`); a
 *     bare host is read by `validateBareHost` (./http/endpoint), which leaves one `/` at its end off and refuses before
 *     the form rule a host holding `@` with its own sentence, which says the user name and password belong in their
 *     own fields and never repeats the value, and a host holding a scheme or a port with the sentence that says where
 *     they go; for a record whose host is a name of the engine's own (`connection.hostReading`), the host is read by
 *     `readHostName` (./connection-field-rules) and the host a form reads held to the host rule, while a text no form
 *     reads is left to the package, whose own open refuses it with the reading's sentence; for
 *     a record whose host is an endpoint URL (`connection.hostEndpoint`), the host is read by `hostEndpointOf`
 *     (./host-endpoint) instead, which refuses a text that is no endpoint URL of a scheme it lists with the SDK's own
 *     sentence and holds the URL's host and port to the same two rules. With a tunnel on, step 8's tunnel decision
 *     holds the far end, the endpoint URL's host or the connection's `host`, to the host rule first, so a malformed one
 *     is refused there, before steps 12 and 13.
 *
 * `purpose` is `"connect"` for an open that may connect, a package's open always, and `"declarations"` for an open
 * only to read what an engine declares, which skips 12 to 14 and takes a tunnel that is on and was not opened, since
 * it never signs in; the provider metadata route and the statement analysis route pass it
 * (src/app/api/db/provider-meta/route.ts, src/app/api/db/statement/analyze/route.ts).
 * `assertOpenableBeforeTunnel` runs every step of `"connect"`, and takes a tunnel that is on and was not opened, since
 * its caller opens it next and the open's own check then requires it opened.
 *
 * Wording reads the record's offers: the read-only and owner-pool sentences name a provider package's engine or
 * session, the tunnel refusal reads
 * `grants.sshTunnel`, and the host file refusal follows `offers.hostFiles`. Every refusal `assertOpenable` throws is marked not-sent:
 * nothing was opened. So is every refusal `assertOpenableBeforeTunnel` throws, run before a package session's cache key
 * and tunnel by its two callers, `openPackageEntry` in ./factory and the session's `validate` in
 * src/lib/provider-host/session-backed-provider.ts. The step functions it exports run outside this module in the
 * one-shot tunnel scope alone (`withEngineOneShotTunnel` in ./factory), ahead of its tunnel. They mark
 * nothing themselves: `withEngineOneShotTunnel` marks the refusals it raises before its dial not-sent, as
 * `assertOpenable` does.
 *
 * The record's open refuses further after the check: a package's open context refuses a value form or a TLS mode it cannot hand on, then, where the record's grant opens a local file,
 * admits the file the connection names, refusing by name one of Studio's own storage
 * files, a path in a providers directory, a path in a state directory a served engine record declares and a path it
 * cannot check (`admittedFile` in ./provider-files), and hands the package the admitted file, and, where the record
 * offers host files, admits each file its host path fields name, by the file admission's refusals
 * but the state directory's (`admittedHostPaths` in ./provider-files), and hands the package the admitted paths
 * (src/lib/provider-host/open-context.ts). A package's open is handed the root of the state directory its record
 * declares, a relative variable refused by name (`stateDirectoryRoot` in ./provider-files),
 * where its record declares one, a default root that is one of Studio's own storage files or lies in a providers
 * directory refused by name too (`packageStateDirectory` in ./provider-files).
 */
import { storageLocation } from "@/lib/data-dir";
import { type HostReading, readHostName, requiredSecretOf } from "./connection-field-rules";
import { egressDecision } from "./egress-decision";
import { enabledProviderTypes } from "./enabled-providers";
import { DatabaseConfigError, markNotSent } from "./errors";
import { validateBareHost, validateHost, validatePort } from "./http/endpoint";
import { hostEndpointOf } from "./host-endpoint";
import { assertConnectionIsPlainData, assertExecutionContextIsPlainData } from "./provider-connection";
import type { EngineConnection, EngineRecord } from "./server-catalog";
import { assertProviderTunnel } from "./tunnel-decision";
import type { ProviderExecutionContext } from "./types";

/** Strips the control characters a log line's framing is made of from a caller-supplied value. */
const sanitize = (value: string) => value.replace(/[\r\n]/g, " ").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");

/** A `DatabaseConfigError` with `sentence`, naming no provider type, as a provider package's engine is named. */
function refusal(sentence: string): DatabaseConfigError {
  return new DatabaseConfigError(sentence);
}

/** Whether `connection` sets `field` to a value: its own property, neither undefined, null nor empty. */
function sets(connection: EngineConnection, field: string): boolean {
  if (!Object.hasOwn(connection, field)) return false;
  const value: unknown = Reflect.get(connection, field);
  return value !== undefined && value !== null && value !== "";
}

/**
 * Refuse an engine the enabled set leaves out (./enabled-providers), before anything is built, loaded or dialled. Set
 * membership of the record's id: `LIBREDB_ENABLED_PROVIDERS` and the in-process list the VS Code backend sets both hold
 * engine ids of admitted provider packages; the variable may also name an engine only refused packages
 * name, which has no record to reach this check, since its connection is refused as unavailable first. No set refuses
 * nothing. A variable no open can be decided by raises the reader's `DatabaseConfigError`: under the choice a server's
 * boot recorded, one that names no engine of this server, and in a process without one, one with any entry that names
 * no engine the catalog knows.
 */
export function assertProviderEnabled(engine: EngineRecord): void {
  const enabled = enabledProviderTypes();
  if (enabled === null || enabled.some((type) => type === engine.id)) return;
  throw refusal(`The ${sanitize(engine.id)} provider is not available in this distribution of LibreDB Studio.`);
}

/**
 * Refuse a `readOnly` the engine cannot keep, before anything is built or dialled (#1089).
 *
 * A read-only connection is a promise its provider keeps by refusing every write before any request, so it is accepted
 * only where the record's `grants.readOnlyEnforced` is true, which Studio derives from its grant of the engine's write
 * reach (./claim-grants). Anywhere else the connection would open able to write under a mode that says
 * it cannot, which is refused rather than ignored. A value that is not a boolean is refused on every engine, because a
 * string read as true on one path and as absent on another is two modes. The message names the field and never echoes
 * the value.
 *
 * It reads the record rather than `getCapabilities()` because it runs before a provider exists, and
 * the grant is the register row's summary of the provider's write reach.
 *
 * WHERE IT RUNS. In `assertOpenable`, in `assertOpenableBeforeTunnel` ahead of the cached session's key
 * (`openPackageEntry` in ./factory), and in `withEngineOneShotTunnel` (./factory) ahead of `createSSHTunnel`: that scope
 * opens the tunnel before it builds, so a refusal raised only inside the build would dial the bastion for a connection
 * it then refuses. Ahead of the key too, because a mode that is not a
 * boolean keys as `read-write` (`providerCacheKey`), so the lookup would hand it the connection's cached read-write
 * provider without refusing it.
 */
export function assertReadOnlyHonoured(engine: EngineRecord, connection: EngineConnection): void {
  const readOnly: unknown = connection.readOnly;
  if (readOnly === undefined) return;
  if (typeof readOnly !== "boolean") throw refusal("readOnly must be true or false.");
  if (!readOnly || engine.grants.readOnlyEnforced) return;
  const id = sanitize(engine.id);
  throw refusal(
    `readOnly: true is refused for ${id}: its provider package's engine does not enforce a read-only mode in this LibreDB Studio, so the connection would open able to write. Remove readOnly from the connection, or connect with a database role that cannot write.`,
  );
}

/**
 * Refuse every open of an engine whose claims leave a refusal no grant covers,
 * with the sentence its record's `grants.ungrantedRefusals` holds: an engine whose single-writer file request is
 * not Studio's grant, whose second read-write handle on one file could lose committed rows, or an engine whose provider
 * package states a state directory and is not one Studio's own distribution ships (`UNGRANTED_STATE_DIRECTORY_SENTENCE`
 * in ./claim-grants), before Studio's storage location is read. It runs right after
 * `assertReadOnlyHonoured`, wherever that function runs, so a refused engine opens no cache entry, tunnel or provider.
 */
export function assertClaimsGranted(engine: EngineRecord): void {
  const sentence = engine.grants.ungrantedRefusals;
  if (sentence !== null) throw refusal(sentence);
}

/**
 * Refuse an owner without a pool size its provider can open with (docs/GOVERNANCE.md#per-user-providers), before
 * anything is built or dialled. An owned provider or session opens its pool with `min: 0` and `max: ownerPoolMax`, so
 * the size must be a whole number from 1: pg would open its default of 10 for 0, NaN or no size at all, and a pool
 * with a negative size never hands out a connection. `editorExecutionContext` always sets the owner and the size
 * together, so the refusal reaches only a context built elsewhere.
 */
export function assertOwnerPoolHonoured(engine: EngineRecord, execution: ProviderExecutionContext): void {
  if (execution.owner === undefined) return;
  const max: unknown = execution.ownerPoolMax;
  if (typeof max === "number" && Number.isInteger(max) && max >= 1) return;
  throw refusal(
    `ownerPoolMax must be a whole number from 1 when an owner is given: it is the most connections the owner's session may open.`,
  );
}

/** The refusal of an administrator the server's setting alone denies, on an engine that cannot confine a handle. */
export const ADMINISTRATOR_NOT_CONFINED_SENTENCE =
  "This engine's provider cannot keep an administrator's statements to the connection's own database file, so its connections open only where the server sets LIBREDB_ADMIN_FILE_ACCESS=full, which lets them reach every file the server can";

/**
 * The sentence an open under `execution` is refused with for its file access, or null: `grants.deniedFileAccessRefusal`
 * where the posture is denied. An administrator only the server's setting denies (`confinedAdministrator`) is no caller
 * that refusal is about: the engine opens confined where its package confines a denied handle
 * (`grants.confinesDeniedFileAccess`), and is refused with a sentence that names the setting where it cannot. MCP's
 * listing reads the same answer (src/lib/mcp/availability.ts), so a listed connection and its open agree.
 */
export function fileAccessRefusal(
  grants: Pick<EngineRecord["grants"], "deniedFileAccessRefusal" | "confinesDeniedFileAccess">,
  execution: ProviderExecutionContext,
): string | null {
  if (execution.allowExternalFileAccess !== false || grants.deniedFileAccessRefusal === null) return null;
  if (execution.confinedAdministrator !== true) return grants.deniedFileAccessRefusal;
  return grants.confinesDeniedFileAccess ? null : ADMINISTRATOR_NOT_CONFINED_SENTENCE;
}

/**
 * Refuse a denied file-access posture (`allowExternalFileAccess: false`, the provider's own condition) where the
 * record's `grants.deniedFileAccessRefusal` refuses one, with that sentence, before the storage location, the
 * connection's file or the engine is touched (FND-2 slice 3, docs/EMBEDDING.md, "Embedded file connection boundaries").
 * An absent posture is not a denied one here; the factory's cached paths frame an absent posture as denied before they
 * check it (`openWritable` and `openPackageEntry` in ./factory), so a cached open refuses it.
 */
function assertFileAccessPostureHonoured(engine: EngineRecord, execution: ProviderExecutionContext): void {
  const sentence = fileAccessRefusal(engine.grants, execution);
  if (sentence !== null) throw refusal(sentence);
}

/**
 * The tunnel step (8 in the module's docblock): the record's tunnel grant decides which refusal applies, and
 * `requireOpened` whether a tunnel that is on must have been opened. The grant is read rather than
 * `offers.sshTunnel`, which the composer sets exactly where the grant takes a tunnel (`grants.sshTunnel` null), so
 * one fact is read once and the refusal's sentence comes with it.
 */
function assertTunnelOffered(engine: EngineRecord, connection: EngineConnection, requireOpened: boolean): void {
  const sentence = engine.grants.sshTunnel;
  if (sentence === null) {
    assertProviderTunnel(connection, engine, requireOpened);
    return;
  }
  const tunnel: unknown = connection.sshTunnel;
  if (tunnel === undefined || tunnel === null) return;
  // The tunnel is plain data (step 4), so its fields are read as they stand.
  const { enabled, host, username } = tunnel as Readonly<Record<string, unknown>>;
  if (enabled !== false && enabled !== null && enabled !== undefined) throw refusal(sentence);
  // A tunnel that is off still has its route framed into the key (`tunnelRoute`), which reads both as text.
  if (typeof host !== "string" || typeof username !== "string") {
    throw refusal("The connection's sshTunnel.host and sshTunnel.username must be text; nothing was sent.");
  }
}

/**
 * The host files step (9 in the module's docblock). Only a package record offers no host files, so its sentence names
 * the provider package's engine whose register row does not grant them.
 */
function assertHostFilesOffered(engine: EngineRecord, connection: EngineConnection): void {
  if (engine.offers.hostFiles) return;
  for (const field of engine.grants.hostPathFields) {
    if (sets(connection, field)) {
      throw refusal(
        `No grant of this LibreDB Studio admits a host file for this provider package's engine, so it does not hand on ${field}.`,
      );
    }
  }
}

/**
 * The host step's reading of a host the record states as a name of its own under `reading` (`connection.hostReading`,
 * read by `readHostName` in ./connection-field-rules): the host a form reads is held to the host form rule, and a text
 * no form reads is left to the package, whose own open refuses it not-sent, so a refusal of such a text is the
 * package's own, as the library load check (scripts/check-lib-load.mjs) proves of a host no form reads. A host that
 * is no text is held to the host form rule as it is.
 */
function validateReadHost(reading: HostReading, host: unknown): void {
  if (typeof host !== "string") {
    validateHost(host);
    return;
  }
  const name = readHostName(reading, host);
  if (name !== null) validateHost(name);
}

/**
 * The host rule of the host and port step (14 in the module's docblock) for `engine`'s `host`: an endpoint URL read by
 * `hostEndpointOf` where the record states a host endpoint, a name of the engine's own read by `validateReadHost` where
 * it states a host reading, and a bare host read by `validateBareHost` otherwise. Governance admission reads it too
 * (src/lib/governance/admission.ts), so a governed row whose host no open would take is skipped rather than served.
 *
 * @throws {DatabaseConfigError} With core's sentence, naming no provider and never the value.
 */
export function assertHostRule(engine: EngineRecord, host: unknown): void {
  const reading = engine.connection.hostReading;
  if (engine.connection.hostEndpoint !== null) hostEndpointOf(engine, host);
  else if (reading !== null) validateReadHost(reading, host);
  else validateBareHost(engine.connection, host);
}

/**
 * The host and port step (14 in the module's docblock): a `host` and then
 * a `port` its connection fields name, whose own value is neither undefined nor null, the values a package's open
 * context hands on, held to the form rules core's own HTTP endpoint applies: a bare host by `validateBareHost`
 * (./http/endpoint), which leaves one `/` at its end off, refuses a host holding `@` with the userinfo sentence and one
 * holding a scheme or a port with the sentence that says where they go; a host stated as an endpoint URL read by
 * `hostEndpointOf` (./host-endpoint), whose reader refuses userinfo with its own sentence and holds the URL's host and
 * port to the same rules; and a host stated as a name of the engine's own read by its declared host reading
 * (`validateReadHost`). Their `DatabaseConfigError` is thrown as it is, with core's sentence and no provider, which is
 * what a package record's refusal names.
 */
function assertHostAndPort(engine: EngineRecord, connection: EngineConnection): void {
  const fields: readonly string[] = engine.connection.fields;
  for (const [field, validate] of [
    ["host", (host: unknown) => assertHostRule(engine, host)],
    ["port", validatePort],
  ] as const) {
    if (!fields.includes(field) || !Object.hasOwn(connection, field)) continue;
    const value: unknown = Reflect.get(connection, field);
    if (value !== undefined && value !== null) validate(value);
  }
}

/** Whether an open may connect (`"connect"`), or only reads what an engine declares (`"declarations"`). */
export type OpenPurpose = "connect" | "declarations";

/**
 * The steps of `assertOpenable`, in the order of the module's docblock. `tunnel` is `"opened"` where a tunnel that is
 * on must have been opened to connect, and `"opens-next"` where the caller opens it after the check.
 */
function runOpenChecks(
  engine: EngineRecord,
  connection: EngineConnection,
  execution: ProviderExecutionContext,
  purpose: OpenPurpose,
  tunnel: "opened" | "opens-next",
): void {
  assertProviderEnabled(engine);
  assertReadOnlyHonoured(engine, connection);
  assertClaimsGranted(engine);
  assertConnectionIsPlainData(connection);
  assertExecutionContextIsPlainData(execution);
  assertOwnerPoolHonoured(engine, execution);
  assertFileAccessPostureHonoured(engine, execution);
  assertTunnelOffered(engine, connection, purpose === "connect" && tunnel === "opened");
  assertHostFilesOffered(engine, connection);
  egressDecision();
  storageLocation();
  if (purpose === "declarations") return;
  for (const [field, sentence] of Object.entries(engine.connection.refused)) {
    if (sets(connection, field)) throw refusal(sentence as string);
  }
  const secret = requiredSecretOf(engine.fieldRules, connection);
  if (secret !== undefined) throw refusal(secret);
  assertHostAndPort(engine, connection);
}

/**
 * Refuses what core cannot open for `connection` of `engine` under `execution`, before anything is read from the host,
 * keyed or opened; see the module's docblock for the order. Every refusal answers `outcome` `not-sent`.
 *
 * @throws {DatabaseConfigError} Not-sent, with the sentence of the first check that refuses.
 */
export function assertOpenable(
  engine: EngineRecord,
  connection: EngineConnection,
  execution: ProviderExecutionContext,
  purpose: OpenPurpose,
): void {
  try {
    runOpenChecks(engine, connection, execution, purpose, "opened");
  } catch (error) {
    markNotSent(error);
    throw error;
  }
}

/**
 * Refuses what core cannot open for `connection` of `engine` under `execution` to connect, as `assertOpenable` does with
 * `"connect"`, step for step, except that a tunnel that is on is taken unopened: its caller, a package's cached session
 * (`openPackageEntry` in ./factory), runs it before its cache key and opens the tunnel next, and the open's own check
 * (`openEngine` in src/lib/provider-host/open-engine.ts) then requires the tunnel opened. A tunnel the record's grant
 * refuses, or one `decideTunnel` refuses, is refused here, before the key and any dial.
 *
 * @throws {DatabaseConfigError} Not-sent, with the sentence of the first check that refuses.
 */
export function assertOpenableBeforeTunnel(
  engine: EngineRecord,
  connection: EngineConnection,
  execution: ProviderExecutionContext,
): void {
  try {
    runOpenChecks(engine, connection, execution, "connect", "opens-next");
  } catch (error) {
    markNotSent(error);
    throw error;
  }
}
