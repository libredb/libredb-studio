/**
 * This provider's own rules over the library, stated without touching it (#1677 O-S1, O-S2, O-S7).
 *
 * THIS MODULE IMPORTS NO LIBRARY AT ALL, and `tests/unit/seam-guard.test.ts` asserts it: the one
 * module allowed to import `node-opcua-client` is `library.ts`, which fills in the
 * `OpcuaLibraryBridge` interface declared here. The library's own session carries `write`, `call`,
 * `historyUpdate`, `addNodes` and `createSubscription2` on the same object as the eight reads;
 * handing that object to the provider would make the read-only guarantee a habit. This file closes
 * over the bridge and returns the eight-service interface instead.
 *
 * THE SPLIT IS MEASURED RATHER THAN TIDY. `node-opcua-hostname` calls `prepareFQDN()` at module
 * scope without awaiting it, and its `dns.lookupService` throws inside a callback the library's own
 * try/catch cannot see: measured under Bun 1.4.2, where this host's name resolved to a zone-indexed
 * link-local address, the error arrived as an uncaught one. A test of the rules below therefore has
 * to be able to run with the library outside its import graph, and it can.
 *
 * WHAT THIS FILE DECIDES, and what `library.ts` only carries out: the endpoint is chosen by the
 * mode the reader asked for and never downgraded; the certificate pin is checked before the session
 * exists; every library throw becomes this provider's own sentence, message only; a continuation
 * point is released rather than abandoned; and the transport's message ceiling is named here.
 */
import type {
  OpcuaBrowseResult,
  OpcuaDataValue,
  OpcuaEndpoint,
  OpcuaHistoryPage,
  OpcuaNodeId,
  OpcuaReadOnlyClient,
  OpcuaServerLimits,
} from "./client";
import type { OpcuaConnectionOptions, OpcuaSessionOptions } from "./connection-options";
import {
  OPCUA_HISTORY_READ_MODIFIED,
  OPCUA_HISTORY_RETURN_BOUNDS,
  OPCUA_HIERARCHICAL_REFERENCES,
  OPCUA_MAX_MESSAGE_BYTES,
  OPCUA_POLICY_NONE,
  OPCUA_READ_ATTRIBUTES,
  OPCUA_SECURED_POLICY_PREFERENCE,
  OPCUA_SECURITY_POLICIES,
  OPCUA_WALK_ATTRIBUTES,
  type OpcuaSecurityPolicy,
} from "./constants";
import { isEgressRefusal, OPCUA_NO_EGRESS_SERVICE } from "./egress";
import {
  errorForStatus,
  messageOf,
  OpcuaConfigError,
  OpcuaConnectionError,
  OpcuaQueryError,
  OpcuaUnansweredError,
} from "./errors";
import {
  credentialMayCrossUnencrypted,
  effectiveTokenPolicies,
  pinRefusal,
  plaintextIdentityRefusal,
} from "./security";

/**
 * The library surface this module uses, declared rather than imported as a type.
 *
 * `node-opcua-client` ships its own declarations, so this is not about missing types: it is about
 * naming the eight calls and nothing else even inside this file, so a later edit here cannot reach
 * `write` without first widening this.
 */
interface LibrarySession {
  browse(nodesToBrowse: readonly unknown[]): Promise<readonly unknown[]>;
  browseNext(
    continuationPoints: readonly Uint8Array[],
    releaseContinuationPoints: boolean,
  ): Promise<readonly unknown[]>;
  read(nodesToRead: readonly unknown[]): Promise<readonly unknown[]>;
  /**
   * HistoryRead itself, rather than the library's `readHistoryValue` convenience.
   *
   * THE CONVENIENCE CANNOT RELEASE A CONTINUATION POINT. Its options are
   * `numValuesPerNode`, `returnBounds`, `isReadModified` and `timestampsToReturn` and nothing else,
   * so `releaseContinuationPoints` passed there is silently ignored - the slot stays held until the
   * session closes, and OPC PLC publishes a hundred of them shared with the plant's own clients.
   * The service takes it, so the service is what this seam names, and the three cases below are one
   * call with different fields.
   */
  historyRead(options: {
    readonly nodeId: string;
    readonly startTime?: Date;
    readonly endTime?: Date;
    readonly valuesPerPage: number;
    readonly continuationPoint?: Uint8Array;
    readonly releaseContinuationPoints?: boolean;
    readonly isReadModified: boolean;
    readonly returnBounds: boolean;
  }): Promise<readonly unknown[]>;
  close(deleteSubscriptions?: boolean): Promise<void>;
}

/** What `openSession` needs of the library, so a test can stand in for it without a server. */
export interface OpcuaLibraryBridge {
  /** GetEndpoints, before any session: what the server offers and the certificate it presents. */
  readEndpoints(options: OpcuaSessionOptions): Promise<readonly OpcuaEndpoint[]>;
  /**
   * Connect and activate a session, with the strict certificate manager and the given PKI root. Where `admitChannel` is
   * given, the endpoints the session's own channel answers are read after the connect and handed to it before the
   * session is created, in this provider's shape; a throw of it hangs the dial up and rejects with it, so nothing
   * reaches ActivateSession.
   */
  openSession(
    options: OpcuaSessionOptions,
    admitChannel?: (channel: readonly OpcuaEndpoint[]) => void,
  ): Promise<LibrarySession>;
  /** The server's published operation limits, read once. */
  readLimits(session: LibrarySession): Promise<OpcuaServerLimits>;
  /** Shape the library's own answers into this provider's, which is where decoding lives. */
  shapeBrowse(answers: readonly unknown[], nodeIds: readonly OpcuaNodeId[]): readonly OpcuaBrowseResult[];
  shapeRead(answers: readonly unknown[], nodeIds: readonly OpcuaNodeId[]): readonly OpcuaDataValue[];
  /** The facts read's answers, `OPCUA_WALK_ATTRIBUTES` per node, as one row per node. */
  shapeFacts(answers: readonly unknown[], nodeIds: readonly OpcuaNodeId[]): readonly OpcuaDataValue[];
  shapeHistory(answers: readonly unknown[], nodeId: OpcuaNodeId): OpcuaHistoryPage;
}

/**
 * Open one session and return the read-only client over it.
 *
 * THE PIN IS CHECKED BEFORE THE SESSION EXISTS. Measured: the library calls
 * `certificateManager.checkCertificate` exactly once and before CreateSession, so a wrong pin
 * refuses with zero CreateSessionRequest on the wire. This reads the thumbprint from GetEndpoints
 * and refuses here, which is the same point in the exchange and does not depend on the library
 * keeping that call where it is.
 */
/**
 * `bridge.openSession`, with the same translation every other call gets (O-S8).
 *
 * Measured before this existed: a dead port, a mode mismatch and a username where the server offers
 * no UserName token each arrived as the library's own `Error`, so five of the nine status codes the
 * error table maps as configuration errors - `BadUserAccessDenied`, `BadIdentityTokenInvalid`,
 * `BadIdentityTokenRejected`, `BadCertificateUntrusted`, `BadSecurityChecksFailed` - could never be
 * produced by this provider at all.
 */
async function openGuarded(
  bridge: OpcuaLibraryBridge,
  options: OpcuaSessionOptions,
  admitChannel: ((channel: readonly OpcuaEndpoint[]) => void) | undefined,
) {
  try {
    return await bridge.openSession(options, admitChannel);
  } catch (error) {
    throw dialRefusal(error, options);
  }
}

/**
 * GetEndpoints, with the same translation (O-S8), BECAUSE IT IS THE CALL THAT MEETS A DEAD SERVER.
 *
 * This was the one library call in this module with no guard on it, and it is the first one the
 * provider makes - so the most ordinary failure on a plant floor, a wrong host or port or a server
 * that is down, was the one case the provider did not own. Measured through the query route against
 * a closed port: HTTP 500 `INTERNAL_ERROR` carrying three lines of the library's own prose and
 * `Err = (connect ECONNREFUSED 127.0.0.1:54999)`, newlines inside the JSON error field included.
 * A 500 reads as "Studio broke"; this is a server the dial did not reach, answered as a connection failure with the
 * address in it.
 */
async function endpointsGuarded(bridge: OpcuaLibraryBridge, options: OpcuaSessionOptions) {
  try {
    return await bridge.readEndpoints(options);
  } catch (error) {
    throw dialRefusal(error, options);
  }
}

/**
 * A dial that failed because the client's own PKI DIRECTORY could not be written, as its own
 * sentence, or undefined where the dial failed for any other reason.
 *
 * A DIRECTORY FAULT IS NOT AN ENDPOINT FAULT, and it was answered as one. The certificate manager
 * creates its directories LAZILY - measured, both its construction and `initialize()` succeed under
 * a read-only parent - so the `EACCES` arrives here, with the endpoint in hand and the directory
 * only in the library's own text, and the reader was told "This connection could not be opened to
 * opc.tcp://... Check the endpoint URL" about a server that was listening. The default root is
 * inside the data directory (the manifest's state directory, which Studio's host resolves), so this is what a
 * read-only data mount, or a host directory owned by another uid, produces on the first connect of an installation.
 *
 * BOTH HALVES ARE REQUIRED, so an unrelated `EACCES` - a socket the kernel refuses, a tunnel key
 * that cannot be read - is not relabelled as a directory fault: the message must carry a filesystem
 * code AND this connection's own PKI root.
 */
function pkiRefusal(message: string, options: OpcuaSessionOptions): Error | undefined {
  if (!/\b(EACCES|EPERM|EROFS|ENOSPC|ENOTDIR)\b/.test(message)) return undefined;
  /*
   * BOTH SIDES FLATTENED THE SAME WAY. The message reaching here has had every whitespace run
   * collapsed to one space (see `dialRefusal`), so a root that holds two spaces of its own - a
   * directory somebody named that way - would no longer appear in it verbatim, this guard would say
   * no, and the reader would get the generic endpoint sentence instead of the one naming the
   * directory they have to fix. The sentence below still prints the real root.
   */
  if (!message.includes(options.pkiRoot.replaceAll(/\s+/g, " "))) return undefined;
  return new OpcuaConfigError(
    `The OPC UA client's certificate directory could not be prepared at ${options.pkiRoot}: ${message}. Studio ` +
      "writes its own key pair and its trust list there, so a connection cannot be opened without it. Make that " +
      "directory writable by this process, or point LIBREDB_OPCUA_PKI_ROOT at one that is.",
  );
}

/**
 * One library throw on the way to a session, as this provider's own sentence, or the egress service's refusal as the
 * very object it is (egress.ts).
 *
 * A refusal the package made inside the dial passes on as itself, and a failure in the client's own setup on a
 * connection that supplies a client identity is the identity's (`OpcuaClientSetupError`). A status code in the message
 * becomes that code's sentence from the error table. Anything else names the endpoint, as a connection failure where
 * the bridge marked a dial whose socket reached no server (`OpcuaServerUnreached`) and as a configuration fault
 * otherwise, because what the reader can act on is the address: the library's own text is
 * kept after it rather than replaced, since it is often the only thing that says WHICH part of the
 * dial failed - but it is flattened to one line, because a newline in a JSON error field is read by
 * nothing that draws it.
 */
function dialRefusal(error: unknown, options: OpcuaSessionOptions): Error {
  /*
   * `\s+`, NOT `\s*\n\s*`, and the difference is measured rather than stylistic. `\s` already
   * matches a newline, so in `\s*\n\s*` the first group eats a whole whitespace run, fails to find
   * the newline it still needs, and gives one character back per attempt, at every start position:
   * quadratic. Measured on this machine against a run of spaces ending in a non-space, which is what
   * a server's own diagnostic text can be: 2.6ms at 2,000 characters, 31.8ms at 8,000, 454ms at
   * 32,000 and 7.9 SECONDS at 128,000, against 0.07ms for `\s+` at that last size. The text comes
   * from a peer the reader has not authenticated yet, so a hostile server could hold the event loop
   * with nothing but whitespace. `\s+` collapses runs of spaces as well, which is what a message
   * drawn on one line wants anyway.
   */
  // The egress service's refusal is Studio's own answer, never the server's, so it passes on as the very object, and a
  // refusal the package made inside the dial (the session's channel check) is its own sentence already.
  if (isEgressRefusal(error) || error instanceof OpcuaConfigError) return error;
  /*
   * A FAILURE IN THE CLIENT'S OWN SETUP IS THE SUPPLIED IDENTITY'S, not the endpoint's: the bridge marks a dial that
   * failed before its transport was asked to connect, on a connection that supplies a client identity. A PKI root the
   * setup could not write still names the root; anything else names the identity's fields, and neither the path nor the
   * library's text. A PKI fault whose text lacks the root, on such a connection, is worded as the identity's.
   */
  if (error instanceof OpcuaClientSetupError) {
    const cause = messageOf(error.cause).replaceAll(/\s+/g, " ").trim();
    const unwritable = pkiRefusal(cause, options);
    if (unwritable !== undefined) return unwritable;
    if (options.clientCertificatePath !== undefined || options.clientPrivateKeyPath !== undefined)
      return new OpcuaConfigError(opcuaIdentityUnusable(options));
    return dialRefusal(error.cause, options);
  }
  // A dial whose socket reached no server is read as any dial failure is, and only its fallback's kind differs.
  const unreached = error instanceof OpcuaServerUnreached;
  const message = messageOf(unreached ? error.cause : error)
    .replaceAll(/\s+/g, " ")
    .trim();
  const code = /\b(Bad[A-Za-z]+)\b/.exec(message)?.[1];
  if (code !== undefined) return errorForStatus(code, options.pkiRoot);
  const unwritable = pkiRefusal(message, options);
  if (unwritable !== undefined) return unwritable;
  // The remedy is added only where the library gave none: node-opcua's own dial failure already
  // says to check that the server is up, and a sentence that says it twice reads as a machine.
  const remedy = /check/i.test(message)
    ? ""
    : " Check the endpoint URL, and whether anything between here and the server refuses that port.";
  const sentence = `This connection could not be opened to ${options.endpointUrl}: ${message}${remedy}`;
  return unreached ? new OpcuaConnectionError(sentence) : new OpcuaConfigError(sentence);
}

/**
 * The endpoint of `mode` a connection that names no policy dials: for None the None policy, for a secured mode the first
 * of `OPCUA_SECURED_POLICY_PREFERENCE` the server offers. Undefined where the mode offers none of them.
 */
function preferredEndpoint(endpoints: readonly OpcuaEndpoint[], mode: OpcuaSessionOptions["mode"]) {
  const order = mode === "None" ? [OPCUA_POLICY_NONE] : OPCUA_SECURED_POLICY_PREFERENCE;
  for (const uri of order) {
    const found = endpoints.find((endpoint) => endpoint.securityMode === mode && endpoint.securityPolicyUri === uri);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The policy of this provider's own table that `uri` names, or undefined for a URI outside it. */
function knownPolicy(uri: string): OpcuaSecurityPolicy | undefined {
  return OPCUA_SECURITY_POLICIES.find((policy) => policy.uri === uri);
}

/**
 * The policies of `uris` as a sentence names them: those this provider knows by their names, once each, and the rest
 * counted, never quoted. A policy URI is the server's text, so nothing of it reaches a sentence but a name from the
 * table, and the sentence's length does not grow with the server's answer. Empty where `uris` holds none.
 */
function policiesNamed(uris: readonly string[]): string {
  const distinct = [...new Set(uris)];
  const names = distinct.flatMap((uri) => knownPolicy(uri)?.name ?? []);
  const unknown = distinct.length - names.length;
  const counted = `${unknown} ${unknown === 1 ? "policy" : "policies"} this provider does not know`;
  if (names.length === 0) return unknown === 0 ? "" : counted;
  return `the policies: ${names.join(", ")}${unknown === 0 ? "" : `, and ${counted}`}`;
}

/**
 * The refusal of a connection that reaches the session with no PKI root: its open was handed no state directory, which
 * Studio's host resolves from the manifest's `runtime.stateDirectory` on every open of this package.
 */
export const OPCUA_PKI_ROOT_MISSING =
  "This OPC UA connection has no PKI root: Studio's host resolves the state directory where the client's key pair and trust list live and hands it to the open, and this open was handed none";

/**
 * The refusal of a dial that failed in the client's own setup, before its transport was asked to connect, on a
 * connection that supplies a client identity: the supplied certificate and private key, named by field, could not be
 * used. It names no path and quotes nothing of the library's text.
 */
export function opcuaIdentityUnusable(
  identity: Pick<OpcuaSessionOptions, "clientCertificatePath" | "clientPrivateKeyPath">,
): string {
  const fields = [
    ...(identity.clientCertificatePath === undefined ? [] : ["clientCertificatePath"]),
    ...(identity.clientPrivateKeyPath === undefined ? [] : ["clientPrivateKeyPath"]),
  ].join(" and ");
  return (
    `The client certificate and private key this connection supplies (${fields}) could not be used to set up the ` +
    "OPC UA client, so no client was set up with them. Check that the certificate is an X.509 certificate in PEM or " +
    "DER, that the private key is its own private key, unencrypted, in PEM, and that the two are a pair."
  );
}

/**
 * A dial that failed in the client's own setup, before its transport was asked to connect (`OpcuaDial.reached`), on a
 * connection that supplies a client identity. The library's error is kept as the cause, for the PKI root's own
 * refusal to read (`pkiRefusal`), and its message is never shown.
 */
export class OpcuaClientSetupError extends Error {
  constructor(cause: unknown) {
    super("The OPC UA client could not be set up before its dial.", { cause });
    this.name = "OpcuaClientSetupError";
  }
}

/**
 * A dial whose socket failed before it connected (`OpcuaDial.socketFailed`): the server was not reached, so the bridge
 * hands the session's refusal wording this mark with the library's error as its cause, and the wording answers it as a
 * connection failure (`OpcuaConnectionError`) in the words a dead endpoint has. The library's message is read only as
 * that wording reads any dial failure's.
 */
export class OpcuaServerUnreached extends Error {
  constructor(cause: unknown) {
    super("The OPC UA dial's socket reached no server.", { cause });
    this.name = "OpcuaServerUnreached";
  }
}

/**
 * The refusal of a session whose own channel lists no endpoint of the mode and policy this connection dialled, read
 * before ActivateSession, so no password was sent.
 */
export const OPCUA_CHANNEL_ENDPOINT_MISSING =
  "The server's answer on the session's own channel lists no endpoint of the security mode and policy this connection dialled, so no password was sent to it.";

/**
 * The refusal of a session whose own channel states UserName token policies other than the first dial's answer stated
 * for the same endpoint, read before ActivateSession, so no password was sent.
 */
export const OPCUA_CHANNEL_ANSWER_DIFFERS =
  "The server's answer on the session's own channel states other UserName token policies for the endpoint this connection dialled than its first answer did, so no password was sent to it: which policy would encrypt the password cannot be told. Choose Sign and Encrypt under security, or connect through an SSH tunnel.";

export async function openReadOnlySession(
  bridge: OpcuaLibraryBridge,
  connection: OpcuaConnectionOptions,
): Promise<OpcuaReadOnlyClient> {
  // Before the library is asked for anything: without a root it would have to guess a directory for the client's key.
  const pkiRoot = connection.pkiRoot;
  if (pkiRoot === undefined) throw new OpcuaConfigError(OPCUA_PKI_ROOT_MISSING);
  // And without the call's egress service no socket may be opened at all, so no client is built.
  const egress = connection.egress;
  if (egress === undefined) throw new OpcuaConfigError(OPCUA_NO_EGRESS_SERVICE);
  const options: OpcuaSessionOptions = { ...connection, pkiRoot, egress };
  const endpoints = await endpointsGuarded(bridge, options);
  /**
   * The endpoint this connection asks for: its mode, and its policy where the reader named one, else the strongest
   * policy of this provider's own order the mode offers (`preferredEndpoint`).
   *
   * THE PAIR IS THE ENDPOINT, NOT THE MODE. A server offers one endpoint per (mode, policy) pair -
   * measured on OPC PLC, seven of them for three modes - and the library matches on both. Choosing
   * by mode alone and then dialling with no policy is how a `SignAndEncrypt` connection came to
   * answer "Cannot find an Endpoint matching security mode: 3 policy: …#None": the mode was the
   * reader's and the policy was the default, and no endpoint carries that pair.
   */
  const chosen =
    options.policyUri === undefined
      ? preferredEndpoint(endpoints, options.mode)
      : endpoints.find(
          (endpoint) => endpoint.securityMode === options.mode && endpoint.securityPolicyUri === options.policyUri,
        );
  const ofMode = endpoints.filter((endpoint) => endpoint.securityMode === options.mode);
  if (chosen === undefined && options.policyUri === undefined && ofMode.length > 0) {
    throw new OpcuaConfigError(
      `The server offers ${options.mode} only with policies this provider does not choose on its own (${policiesNamed(
        ofMode.map((endpoint) => endpoint.securityPolicyUri),
      )}). Name one in the connection's securityPolicyUri to use it.`,
    );
  }
  if (chosen === undefined) {
    const offered = [...new Set(endpoints.map((endpoint) => endpoint.securityMode))].join(", ") || "none";
    const policies = policiesNamed(endpoints.map((endpoint) => endpoint.securityPolicyUri));
    const named = options.policyUri === undefined ? undefined : knownPolicy(options.policyUri);
    const asked =
      options.policyUri === undefined
        ? ""
        : named === undefined
          ? " with the policy this connection names, which this provider does not know"
          : ` with the policy ${named.name}`;
    throw new OpcuaConfigError(
      `The server offers no ${options.mode} endpoint${asked}. It offers the modes: ${offered}${
        policies === "" ? "" : `, with ${policies}`
      }. This provider never falls back to a weaker mode, because a connection meant to be encrypted must not ` +
        "become an unencrypted one without the reader saying so.",
    );
  }

  const refusal = pinRefusal(options.pinnedThumbprint, chosen.serverCertificateThumbprint);
  if (refusal !== undefined) throw new OpcuaConfigError(refusal);

  /*
   * A USERNAME WHERE THE SERVER TAKES NONE IS OUR SENTENCE, NOT THE LIBRARY'S. The dialog draws
   * Username and Password for every OPC UA connection, and plenty of servers - the fixture this
   * provider is measured against among them - offer Anonymous only. Measured through the query
   * route before this check existed: the reader was answered "Cannot find USERNAME user token
   * policy in end point description", which is node-opcua's internal string, grammar mistake
   * included, and says nothing a reader can do. The token list is already in hand here, so the
   * refusal names what the server does offer and what to do about it.
   */
  if (options.identity === "username" && !chosen.userIdentityTokens.some((token) => token.tokenType === "UserName")) {
    const offered = [...new Set(chosen.userIdentityTokens.map((token) => token.tokenType))].join(", ") || "none";
    throw new OpcuaConfigError(
      `This server takes no username on its ${options.mode} endpoint: it accepts ${offered}. Clear the username ` +
        "and password to connect anonymously, or ask whoever runs the server to enable a UserName identity token.",
    );
  }

  /**
   * And the credential is refused HERE, where the server's own token policies are first known (O-S3).
   *
   * The refusal cannot be made in `connection.ts`: whether a password is protected depends on the
   * UserName tokens' own `securityPolicyUri`, which only GetEndpoints answers (Part 4 7.41). It is
   * made before `openSession`, so nothing has been sent: measured through a proxy against stock
   * asyncua, whose token declares None, the password crossed the wire in the clear without it.
   */
  const credential = { host: options.host, tunnelled: options.tunnelled, mode: options.mode, kind: options.identity };
  const firstPolicies = effectiveTokenPolicies(chosen, options.identity);
  const plaintext = plaintextIdentityRefusal({ ...credential, effectivePolicies: firstPolicies });
  if (plaintext !== undefined) throw new OpcuaConfigError(plaintext);
  const dialledPolicy = options.policyUri ?? chosen.securityPolicyUri;

  /**
   * AND AGAIN ON THE SESSION'S OWN CHANNEL, before ActivateSession. The library encrypts the password by the endpoints
   * the session's own channel answers, not by this first dial's answer, and a server may answer the two differently. So
   * where the rule can refuse (`credentialMayCrossUnencrypted`), the bridge reads the endpoints again on that channel
   * and hands them here before any session is created: the channel must list the endpoint dialled, every UserName token
   * of it must pass the same rule, and they must state the policies the first answer stated. A refusal here is the
   * package's own and passes on as itself (`dialRefusal`). Nothing else is sent for an anonymous, encrypted, loopback or
   * tunnelled session.
   */
  const admitChannel = credentialMayCrossUnencrypted(credential)
    ? (channel: readonly OpcuaEndpoint[]): void => {
        const listed = channel.filter(
          (endpoint) => endpoint.securityMode === options.mode && endpoint.securityPolicyUri === dialledPolicy,
        );
        if (listed.length === 0) throw new OpcuaConfigError(OPCUA_CHANNEL_ENDPOINT_MISSING);
        const answered = listed.map((endpoint) => effectiveTokenPolicies(endpoint, options.identity));
        for (const policies of answered) {
          const refused = plaintextIdentityRefusal({ ...credential, effectivePolicies: policies });
          if (refused !== undefined) throw new OpcuaConfigError(refused);
        }
        const stated = new Set(firstPolicies);
        for (const policies of answered) {
          const now = new Set(policies);
          if (now.size !== stated.size || [...now].some((policy) => !stated.has(policy)))
            throw new OpcuaConfigError(OPCUA_CHANNEL_ANSWER_DIFFERS);
        }
      }
    : undefined;

  /**
   * The session, with the chosen endpoint's policy where the reader named none.
   *
   * Every library throw on this path becomes this provider's own sentence too: a dead port, a
   * refused identity and a certificate the server would not accept all arrive here, and before this
   * they arrived as the library's own Error - which is also the only path on which the library's
   * Error can carry the ActivateSessionRequest, and the username inside it.
   */
  const session = await openGuarded(
    bridge,
    {
      ...options,
      policyUri: dialledPolicy,
      // The certificate the chosen endpoint presented, which a secured dial is handed (library.ts, `clientFor`).
      ...(chosen.serverCertificate === undefined ? {} : { serverCertificate: chosen.serverCertificate }),
    },
    admitChannel,
  );
  let limits: OpcuaServerLimits | undefined;

  /** Every call out of here turns a library throw into our own sentence, message only (O-S8). */
  const guarded = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      const message = messageOf(error);
      const code = /\b(Bad[A-Za-z]+)\b/.exec(message)?.[1];
      // The root travels with the refusal here too: a secured session that is refused by the trust
      // list names the directory the reader has to act in (`errors.ts`).
      if (code !== undefined) throw errorForStatus(code, options.pkiRoot);
      /*
       * NO ANSWER AT ALL IS ITS OWN FACT, and the session pool acts on it. A secure channel can break in a way the
       * library does not report, and a request with no answer is the only sign of it that reaches Studio. The pool
       * replaces the session on this class, and `library.ts` closes it without waiting for an answer to its
       * CloseSession.
       */
      if (LIBRARY_TRANSACTION_TIMEOUT.test(message))
        throw new OpcuaUnansweredError(
          `${what} got no answer from the server: ${message}. The session it was sent on is closed without waiting ` +
            "for the server any longer, and a new session is opened for the next request.",
        );
      /*
       * A THROW WITH NOTHING IN IT STILL HAS TO SAY SOMETHING. Measured: a node id the library
       * rejected while building the request threw an Error whose `message` was the empty string,
       * and this line answered the reader "A read failed: " with nothing after the colon. Where the
       * library says nothing, the sentence says what it can - which operation, and that the library
       * gave no reason - rather than printing a colon and stopping.
       */
      if (message === "")
        throw new OpcuaQueryError(
          `${what} failed, and the client library gave no reason. The request may name a node id the ` +
            "library refuses to encode.",
        );
      throw new OpcuaQueryError(`${what} failed: ${message}`);
    }
  };

  return {
    endpoints: async () => endpoints,
    limits: async () => {
      limits ??= await guarded("Reading the server's operation limits", () => bridge.readLimits(session));
      return limits;
    },
    browse: async (nodeIds) =>
      guarded("A browse", async () =>
        bridge.shapeBrowse(
          await session.browse(
            nodeIds.map((nodeId) => ({
              nodeId,
              // Hierarchical references with every subtype, the measured reach, forward (0) to the children only.
              referenceTypeId: OPCUA_HIERARCHICAL_REFERENCES,
              includeSubtypes: true,
              browseDirection: 0,
              resultMask: 63,
            })),
          ),
          nodeIds,
        ),
      ),
    browseNext: async (points) =>
      guarded("A browse continuation", async () =>
        // The node ids of a continued answer are the ones whose points these are, which only the
        // caller knows; an empty list left every continued result carrying `nodeId: ""`, harmless
        // only because nothing read it. The caller's own node is what the shaping is given.
        bridge.shapeBrowse(
          await session.browseNext(points, false),
          points.map(() => ""),
        ),
      ),
    releaseBrowseContinuationPoints: async (points) => {
      // Released rather than abandoned: OPC PLC publishes ten, shared with the plant's own clients.
      await guarded("Releasing a browse continuation point", async () => {
        await session.browseNext(points, true);
      });
    },
    read: async (nodeIds, list = "values") =>
      guarded("A read", async () => {
        // One request for every attribute of the fixed list, per node, in the order it names: the value and the nine
        // beside it (`OPCUA_READ_ATTRIBUTES`), or the walk's four facts (`OPCUA_WALK_ATTRIBUTES`). One request per
        // attribute would be ten round trips for one row.
        const attributes = list === "facts" ? OPCUA_WALK_ATTRIBUTES : OPCUA_READ_ATTRIBUTES;
        const answers = await session.read(
          nodeIds.flatMap((nodeId) =>
            attributes.map((attributeId) => ({
              nodeId,
              attributeId,
            })),
          ),
        );
        return list === "facts" ? bridge.shapeFacts(answers, nodeIds) : bridge.shapeRead(answers, nodeIds);
      }),
    historyRead: async (request) =>
      guarded("A history read", async () =>
        bridge.shapeHistory(
          await session.historyRead({
            nodeId: request.nodeId,
            ...(request.startTime === undefined ? {} : { startTime: request.startTime }),
            ...(request.endTime === undefined ? {} : { endTime: request.endTime }),
            // Always set, never left to the server: Part 11 6.5.3 reads 0 as "no maximum", and the
            // library sends 0 when the caller says nothing, so the page was the server's.
            valuesPerPage: request.valuesPerPage,
            isReadModified: OPCUA_HISTORY_READ_MODIFIED,
            // Explicitly false: the library's convenience defaults it TRUE, which on open62541
            // turned a one-hour read into two rows whose value is null.
            returnBounds: OPCUA_HISTORY_RETURN_BOUNDS,
          }),
          request.nodeId,
        ),
      ),
    historyReadNext: async (request) =>
      guarded("A history continuation", async () =>
        bridge.shapeHistory(
          await session.historyRead({
            nodeId: request.nodeId,
            continuationPoint: request.continuationPoint,
            // The FIRST page's window, not a fresh one: measured, a continuation whose details
            // differ from the read that handed out the point answers BadContinuationPointInvalid.
            ...(request.startTime === undefined ? {} : { startTime: request.startTime }),
            ...(request.endTime === undefined ? {} : { endTime: request.endTime }),
            valuesPerPage: request.valuesPerPage,
            isReadModified: OPCUA_HISTORY_READ_MODIFIED,
            returnBounds: OPCUA_HISTORY_RETURN_BOUNDS,
          }),
          request.nodeId,
        ),
      ),
    releaseHistoryContinuationPoint: async (request) => {
      await guarded("Releasing a history continuation point", async () => {
        await session.historyRead({
          nodeId: request.nodeId,
          continuationPoint: request.continuationPoint,
          releaseContinuationPoints: true,
          ...(request.startTime === undefined ? {} : { startTime: request.startTime }),
          ...(request.endTime === undefined ? {} : { endTime: request.endTime }),
          valuesPerPage: request.valuesPerPage,
          isReadModified: OPCUA_HISTORY_READ_MODIFIED,
          returnBounds: OPCUA_HISTORY_RETURN_BOUNDS,
        });
      });
    },
    close: async () => {
      // GUARDED LIKE EVERY OTHER CALL (O-S8), and this one needs it most: the library's Error
      // carries the request that produced it, so an unguarded close could put the
      // ActivateSessionRequest - and the username in it - into whatever logged the failure.
      // `deleteSubscriptions` is true although this provider creates none: the server deletes
      // whatever it holds for the session rather than leaving it to a timeout.
      await guarded("Closing the session", async () => {
        await session.close(true);
      });
    },
  };
}

/**
 * How the library reports a request it stopped waiting for: `Transaction has timed out ( timeout = 15000 ms , request
 * = ReadRequest)`. It carries no status code, since no answer arrived to carry one, so the library's own words are
 * what is matched, at the start of the message only; `tests/integration/opcua-server.test.ts` holds this to the
 * library by making a real request go unanswered.
 */
const LIBRARY_TRANSACTION_TIMEOUT = /^Transaction has timed out\b/;

/** The client's own message ceiling, named here so a bridge can set it on the transport. */
export const OPCUA_TRANSPORT_SETTINGS = Object.freeze({
  maxMessageSize: OPCUA_MAX_MESSAGE_BYTES,
  /**
   * No chunk limit, which is what 0 means here and what the library would have used anyway.
   *
   * MEASURED IN THE LIBRARY, NOT ASSUMED: `node-opcua-transport`'s
   * `client_transport_base.js` reads `transportSettings.maxChunkCount || ClientTransportBase.defaultMaxChunk`
   * and its own default is `0 // 0 - no limits`, so passing 0 is passing nothing. It is stated
   * rather than omitted because the field beside it, `maxMessageSize`, IS enforced, and a reader of
   * these two settings should not have to guess which one bites. What bounds an answer's size is
   * the batch sizes in `constants.ts`.
   */
  maxChunkCount: 0,
});
