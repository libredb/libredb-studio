/**
 * The one ordered open check (issue #2537): what core refuses before a session of any engine opens, read from the
 * engine's record (`EngineRecord` in ./server-catalog), its grants, its connection tables and its offers, and never from
 * a table keyed by type or from who serves the engine. Every engine opens through the one open function (`openEngine`
 * in src/lib/provider-host/open-engine.ts), which runs `assertOpenable` before the record's open, a legacy engine's
 * provider and a package engine's session alike, so one connection is refused by one sentence whichever source serves
 * its engine. Every cached session of a package's record (`openPackageEntry` in ./factory) also runs it before its cache
 * key and before its SSH tunnel opens, on the context it then opens with, as `assertOpenableBeforeTunnel`, which takes a
 * tunnel that is on and not yet opened, since the caller opens it next. Test Connection's one-shot open
 * (`openEngineOnce` in ./factory, read by `testConnection` in src/lib/api/test-connection.ts) runs it through the one
 * open function before the open, and, for a record that offers an SSH tunnel, inside the one-shot tunnel scope
 * (`withEngineOneShotTunnel` in ./factory) after the tunnel opens.
 *
 * IN THIS ORDER, the first refusal thrown, each a `DatabaseConfigError` naming the engine by `legacyProviderType`
 * (./server-catalog), a legacy record's type and nothing for a package record's:
 *
 * 1. enabled: an enabled set (./enabled-providers) that leaves the record's id out (`assertProviderEnabled`);
 * 2. read-only: a `readOnly` that is not a boolean, or true where `grants.readOnlyEnforced` is false
 *    (`assertReadOnlyHonoured`);
 * 3. claims: a refusal `grants.ungrantedRefusals` holds (`assertClaimsGranted`);
 * 4. the connection is plain data (`assertConnectionIsPlainData` in ./provider-connection, a present tunnel first);
 * 5. the execution context is plain data (`assertExecutionContextIsPlainData`);
 * 6. an owner without a whole pool size (`assertOwnerPoolHonoured`);
 * 7. a denied file-access posture where `grants.deniedFileAccessRefusal` refuses one;
 * 8. the SSH tunnel: for a record whose `offers.sshTunnel` is true, core's decision with the record's `grants.sshTunnel`
 *    (`assertProviderTunnel` in ./tunnel-decision), a tunnel that is on required to have been opened to connect, and
 *    its far end, before it is opened, held to the host form rule and to the egress policy's always-on link-local
 *    refusal, on a legacy record as on a package's; for a record that offers none, a tunnel that is on is refused with
 *    the sentence its `grants.sshTunnel` holds (the declaration's refusal, its grant row's, or
 *    `UNGRANTED_SSH_TUNNEL_SENTENCE` in ./claim-grants), and one that is off must hold its `host` and `username` as
 *    text, which the cache key's route frames;
 * 9. host files: for a record whose `offers.hostFiles` is false, a field `grants.hostPathFields` names, set; a record
 *    that offers host files, every legacy record and a package record whose register row names every host path field
 *    its grant holds, refuses nothing here, since its open admits each file by name after the check;
 * 10. the process's egress decision (./egress-decision), an invalid setting refused;
 * 11. Studio's storage location (`storageLocation` in @/lib/data-dir), taken so the first open of a process with no
 *     boot hook takes it, whatever its engine;
 * 12. to connect only: a field `connection.refused` names, set;
 * 13. to connect only: a required secret the record's field rules declare, left blank (`requiredSecretOf` in
 *     ./connection-field-rules);
 * 14. to connect only, for a record that offers no legacy provider: a `host` or a `port` its connection fields name,
 *     set to a value the open context would hand on, neither undefined nor null, held to `validateHost` and
 *     `validatePort` (./http/endpoint) and refused with their sentences, naming no provider (`assertHostAndPort`), a
 *     host holding `@` refused before the form rule with its own sentence, which says the user name and password
 *     belong in their own fields and never repeats the value; for
 *     a record whose host is an endpoint URL (`connection.hostEndpoint`), the host is read by `hostEndpointOf`
 *     (./host-endpoint) instead, which refuses a text that is no endpoint URL of a scheme it lists with the SDK's own
 *     sentence and holds the URL's host and port to the same two rules. With a tunnel on, step 8's tunnel decision
 *     holds the far end, the endpoint URL's host or the connection's `host`, to the host rule first, so a malformed one
 *     is refused there, before steps 12 and 13. A legacy record's provider checks its own host where no tunnel is on.
 *
 * `purpose` is `"connect"` for an open that may connect, a package's open always, and `"declarations"` for a legacy
 * provider built only to read what it declares (`readProviderDeclarations` in ./factory), which skips 12 to 14 and
 * takes a tunnel that is on and was not opened, since it never signs in and never hands its provider out.
 * `assertOpenableBeforeTunnel` runs every step of `"connect"`, and takes a tunnel that is on and was not opened, since
 * its caller opens it next and the open's own check then requires it opened.
 *
 * Wording reads the record's offers: the read-only and owner-pool sentences name a provider for a record that offers a
 * legacy provider and a provider package's engine or session for one that does not, the tunnel refusal reads
 * `offers.sshTunnel` and `grants.sshTunnel`, and the host file refusal follows `offers.hostFiles`. Every refusal `assertOpenable` throws is marked not-sent:
 * nothing was opened. The step functions it exports are the ones the factory's entry points also run ahead of their
 * cache key or tunnel (`openWritable`, `acquireExecutionProfileProvider`, `withEngineOneShotTunnel`); there they mark
 * nothing, as before.
 *
 * The record's open refuses further after the check: a legacy build admits the connection's file and host paths and
 * reads trust material (`openLegacyEngine` in src/lib/provider-host/legacy-adapter/open.ts), and a package's open
 * context refuses a value form or a TLS mode it cannot hand on, then, where the record's grant opens a local file,
 * admits the file the connection names exactly as a legacy build does, refusing by name one of Studio's own storage
 * files, a path in a providers directory, a path in a state directory a served engine record declares and a path it
 * cannot check (`admittedFile` in ./provider-files), and hands the package the admitted file, and, where the record
 * offers host files, admits each file its host path fields name exactly as a legacy build does, by the same refusals
 * but the state directory's (`admittedHostPaths` in ./provider-files), and hands the package the admitted paths
 * (src/lib/provider-host/open-context.ts). A legacy build is also handed the root of the state directory its record
 * declares, a relative variable refused by name (`stateDirectoryRoot` in ./provider-files), and so is a package's open,
 * where its record declares one, a default root that is one of Studio's own storage files or lies in a providers
 * directory refused by name too (`packageStateDirectory` in ./provider-files).
 */
import { storageLocation } from "@/lib/data-dir";
import { requiredSecretOf } from "./connection-field-rules";
import { egressDecision } from "./egress-decision";
import { enabledProviderTypes } from "./enabled-providers";
import { DatabaseConfigError, markNotSent } from "./errors";
import { validateHost, validatePort } from "./http/endpoint";
import { hostEndpointOf } from "./host-endpoint";
import { assertConnectionIsPlainData, assertExecutionContextIsPlainData } from "./provider-connection";
import { type EngineConnection, type EngineRecord, legacyProviderType } from "./server-catalog";
import { assertProviderTunnel } from "./tunnel-decision";
import type { ProviderExecutionContext } from "./types";

/** Strips the control characters a log line's framing is made of from a caller-supplied value. */
const sanitize = (value: string) => value.replace(/[\r\n]/g, " ").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");

/** A `DatabaseConfigError` with `sentence`, naming `engine` by its legacy type. */
function refusal(engine: EngineRecord, sentence: string): DatabaseConfigError {
  return new DatabaseConfigError(sentence, legacyProviderType(engine));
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
 * engine ids, bundled or from an admitted provider package; the variable may also name an engine only refused packages
 * name, which has no record to reach this check, since its connection is refused as unavailable first. No set refuses
 * nothing; a variable with an entry that names no engine the catalog knows raises the reader's `DatabaseConfigError`.
 */
export function assertProviderEnabled(engine: EngineRecord): void {
  const enabled = enabledProviderTypes();
  if (enabled === null || enabled.some((type) => type === engine.id)) return;
  throw refusal(engine, `The ${sanitize(engine.id)} provider is not available in this distribution of LibreDB Studio.`);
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
 * `tests/unit/db/read-only-enforced-capability.test.ts` holds each legacy engine's grant equal to the summary of its
 * provider's `writeReach`.
 *
 * WHERE IT RUNS. In `assertOpenable`, and in the factory's entry points right after the type check, ahead of their
 * cache lookup and of `createSSHTunnel`: those open the tunnel before they build, so a refusal raised only inside the
 * build would dial the bastion for a connection it then refuses. Ahead of the lookup too, because a mode that is not a
 * boolean keys as `read-write` (`providerCacheKey`), so the lookup would hand it the connection's cached read-write
 * provider without refusing it.
 */
export function assertReadOnlyHonoured(engine: EngineRecord, connection: EngineConnection): void {
  const readOnly: unknown = connection.readOnly;
  if (readOnly === undefined) return;
  if (typeof readOnly !== "boolean") throw refusal(engine, "readOnly must be true or false.");
  if (!readOnly || engine.grants.readOnlyEnforced) return;
  const id = sanitize(engine.id);
  throw refusal(
    engine,
    engine.offers.legacyProvider
      ? `readOnly: true is refused for ${id}: its provider does not enforce a read-only mode, so the connection would open able to write. Remove readOnly from the connection, or connect with a database role that cannot write.`
      : `readOnly: true is refused for ${id}: its provider package's engine does not enforce a read-only mode in this LibreDB Studio, so the connection would open able to write. Remove readOnly from the connection, or connect with a database role that cannot write.`,
  );
}

/**
 * Refuse every open of an engine whose claims leave a refusal no grant covers (docs/providers/CONTRACT.md, clause
 * M-54), with the sentence its record's `grants.ungrantedRefusals` holds: an engine whose single-writer file request is
 * not Studio's grant, whose second read-write handle on one file could lose committed rows, or an engine whose provider
 * package states a state directory and is not one Studio's own distribution ships (`UNGRANTED_STATE_DIRECTORY_SENTENCE`
 * in ./claim-grants), before Studio's storage location is read. It runs right after
 * `assertReadOnlyHonoured`, wherever that function runs, so a refused engine opens no cache entry, tunnel or provider.
 */
export function assertClaimsGranted(engine: EngineRecord): void {
  const sentence = engine.grants.ungrantedRefusals;
  if (sentence !== null) throw refusal(engine, sentence);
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
    engine,
    `ownerPoolMax must be a whole number from 1 when an owner is given: it is the most connections the owner's ${engine.offers.legacyProvider ? "provider" : "session"} may open.`,
  );
}

/**
 * Refuse a denied file-access posture (`allowExternalFileAccess: false`, the provider's own condition) where the
 * record's `grants.deniedFileAccessRefusal` refuses one, with that sentence, before the storage location, the
 * connection's file or the engine is touched (FND-2 slice 3, docs/SECURITY.md "Embedded file connection boundaries").
 * An absent posture is not a denied one here; the factory's cached paths frame an absent posture as denied before they
 * check it (`openWritable` and `openPackageEntry` in ./factory), so a cached open refuses it.
 */
function assertFileAccessPostureHonoured(engine: EngineRecord, execution: ProviderExecutionContext): void {
  const sentence = engine.grants.deniedFileAccessRefusal;
  if (sentence !== null && execution.allowExternalFileAccess === false) throw refusal(engine, sentence);
}

/**
 * The tunnel step (8 in the module's docblock): the record's tunnel offer decides which refusal applies, and
 * `requireOpened` whether a tunnel that is on must have been opened.
 *
 * @throws {Error} A host defect, for a record that offers no tunnel while its grant takes one: the composer offers a
 *   package's engine a tunnel exactly where its grant takes one, and every legacy record offers one, so no sentence is
 *   answered for it.
 */
function assertTunnelOffered(engine: EngineRecord, connection: EngineConnection, requireOpened: boolean): void {
  if (engine.offers.sshTunnel) {
    assertProviderTunnel(connection, engine, requireOpened);
    return;
  }
  const tunnel: unknown = connection.sshTunnel;
  if (tunnel === undefined || tunnel === null) return;
  // The tunnel is plain data (step 4), so its fields are read as they stand.
  const { enabled, host, username } = tunnel as Readonly<Record<string, unknown>>;
  if (enabled !== false && enabled !== null && enabled !== undefined) {
    const sentence = engine.grants.sshTunnel;
    if (sentence === null) {
      throw new Error(
        `The engine record of ${JSON.stringify(engine.id)} offers no SSH tunnel while its grant takes one: a host defect.`,
      );
    }
    throw refusal(engine, sentence);
  }
  // A tunnel that is off still has its route framed into the key (`tunnelRoute`), which reads both as text.
  if (typeof host !== "string" || typeof username !== "string") {
    throw refusal(engine, "The connection's sshTunnel.host and sshTunnel.username must be text; nothing was sent.");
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
        engine,
        `No grant of this LibreDB Studio admits a host file for this provider package's engine, so it does not hand on ${field}.`,
      );
    }
  }
}

/** The refusal of a bare host holding `@`: no connection's host carries a user name or password. */
const USERINFO_IN_HOST =
  "Invalid host: a user name or password belongs in the connection's user and password fields, not in the host";

/**
 * A bare host, one a record that states no host endpoint takes: a text holding `@` is refused with
 * `USERINFO_IN_HOST`, which never repeats the value, before the form rule (`validateHost` in ./http/endpoint), which
 * would refuse it too, with a sentence that does not say where the user name or password goes.
 */
function validateBareHost(host: unknown): void {
  if (typeof host === "string" && host.includes("@")) throw new DatabaseConfigError(USERINFO_IN_HOST);
  validateHost(host);
}

/**
 * The host and port step (14 in the module's docblock): for a record that offers no legacy provider, a `host` and then
 * a `port` its connection fields name, whose own value is neither undefined nor null, the values a package's open
 * context hands on, held to the form rules core's own HTTP endpoint applies, a bare host holding `@` refused first
 * with the userinfo sentence (`validateBareHost`), and a host stated as an endpoint URL read by `hostEndpointOf`
 * (./host-endpoint), whose reader refuses userinfo with its own sentence and holds the URL's host and port to the same
 * rules. Their `DatabaseConfigError` is thrown as it is, with core's sentence and no provider, which is what a package
 * record's refusal names.
 */
function assertHostAndPort(engine: EngineRecord, connection: EngineConnection): void {
  if (engine.offers.legacyProvider) return;
  const fields: readonly string[] = engine.connection.fields;
  const hostRule =
    engine.connection.hostEndpoint === null ? validateBareHost : (host: unknown) => hostEndpointOf(engine, host);
  for (const [field, validate] of [
    ["host", hostRule],
    ["port", validatePort],
  ] as const) {
    if (!fields.includes(field) || !Object.hasOwn(connection, field)) continue;
    const value: unknown = Reflect.get(connection, field);
    if (value !== undefined && value !== null) validate(value);
  }
}

/** Whether an open may connect (`"connect"`), or only reads a legacy provider's declarations (`"declarations"`). */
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
    if (sets(connection, field)) throw refusal(engine, sentence as string);
  }
  const secret = requiredSecretOf(engine.fieldRules, connection);
  if (secret !== undefined) throw refusal(engine, secret);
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
