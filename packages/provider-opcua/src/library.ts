/**
 * The library bridge: the only module of this package that imports `node-opcua-client` (#1677 O-S1).
 *
 * WHAT IT IS FOR. `session.ts` states this provider's rules over the `OpcuaLibraryBridge` interface
 * and never touches a library object. This file is that interface filled in, so the eight-service
 * seam stays a type: a caller reaching for `write`, `call` or `createSubscription2` would have to
 * widen the interface there first, which is a reviewable change rather than a forgettable one.
 *
 * THREE LIBRARY DEFAULTS ARE OVERRIDDEN HERE, each because it was measured and each in the opposite
 * direction from the default:
 *
 *  1. The certificate manager. `getDefaultCertificateManager` is built with
 *     `automaticallyAcceptUnknownCertificate: true` and shared process-wide: a SignAndEncrypt
 *     connect to a server nobody had ever seen succeeded and wrote that server's certificate into
 *     `PKI/trusted/certs`, and after the server was recreated with a new certificate the next
 *     connect trusted that one too, with no prompt. Part 4 6.1.3: "Applications shall never
 *     communicate with another application that they do not trust."
 *  2. The PKI location. The default is the platform's config directory, which in the product image
 *     is `/nonexistent` and cannot be created (uid 1001, `EACCES`). The root is given explicitly.
 *  3. `endpointMustExist`. True makes the connect fail whenever the server advertises an endpoint
 *     URL different from the typed one, which is every OPC PLC and every Milo behind a port map.
 *     False, with the endpoint never taken from GetEndpoints, is what O-S7 asks for.
 *
 * AND ONE LIBRARY DEFECT IS WHY THIS IMPORT IS LATE. `node-opcua-hostname` calls `prepareFQDN()` at
 * module scope without awaiting it, and inside it `dns.lookupService(ip, 0, …)` is called with
 * whatever `dns.lookup(os.hostname())` answered. Measured on the development host: Node 24.14.0
 * answered `::1` and nothing happened; Bun 1.4.2 answered `fe80::18aa:2794:76e0:ef24%15`, and
 * `lookupService` threw `ERR_INVALID_ARG_VALUE` inside the callback, where the library's own
 * try/catch cannot see it. Bun printed it and survived; a test runner attributed it to whichever
 * test happened to be running. So this module is reached only through wire.ts, the driver chunk's entry, whose FIRST
 * import installs the guard (hostname-guard.ts) before this module and the library are evaluated, and the record
 * imports wire.ts when a session is opened rather than when the package is loaded, so nothing that merely loads the
 * package loads the library. A test that imports this module directly imports the guard first.
 *
 * AND EVERY SOCKET IT OPENS GOES THROUGH THE CALL'S EGRESS SERVICE. The library dials with no lookup of its own, so each
 * client is built with the package's transport (transport.ts) as its documented `transportFactory`, the GetEndpoints
 * dial and the session's dial alike, and a dial the service refused rejects with the service's refusal itself.
 */
import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
// The certificate manager lives in its own package of the same library; it is the one the client
// takes, and the strict construction below is the whole point of naming it here (O-S2).
import { OPCUACertificateManager } from "node-opcua-certificate-manager";
import {
  HistoryReadRequest,
  HistoryReadValueId,
  MessageSecurityMode,
  NodeClass,
  OPCUAClient,
  ReadRawModifiedDetails,
  TimestampsToReturn,
  UserTokenType,
  type BrowseResult,
  type ClientSession,
  type DataValue,
  type EndpointDescription,
  type HistoryReadResult,
  type UserIdentityInfo,
} from "node-opcua-client";
import { OPCUA_LIMIT_NODES, OPCUA_POLICY_NONE, OPCUA_READ_ATTRIBUTES, OPCUA_WALK_ATTRIBUTES } from "./constants";
import type { OpcuaDataValue, OpcuaEndpoint, OpcuaReadOnlyClient, OpcuaServerLimits } from "./client";
import type { OpcuaConnectionOptions, OpcuaSessionOptions } from "./connection-options";
import { OpcuaConfigError } from "./errors";
import {
  OpcuaClientSetupError,
  OpcuaServerUnreached,
  openReadOnlySession,
  OPCUA_TRANSPORT_SETTINGS,
  type OpcuaLibraryBridge,
} from "./session";
import { egressTransportFactory, OpcuaDial } from "./transport";

/**
 * The bridge over `node-opcua-client` 2.187.26, and the only code of this package that imports it.
 *
 * It is the three overrides at the top of this file in executable form: a STRICT certificate
 * manager rooted where the installation says, `endpointMustExist: false`, and the typed endpoint
 * rather than the advertised one. Everything it hands back is already in this provider's own shape,
 * so nothing above it ever sees a library object - which is what keeps the eight-service seam a
 * type rather than a convention.
 */
const SECURITY_MODES: Readonly<Record<OpcuaConnectionOptions["mode"], MessageSecurityMode>> = Object.freeze({
  None: MessageSecurityMode.None,
  Sign: MessageSecurityMode.Sign,
  SignAndEncrypt: MessageSecurityMode.SignAndEncrypt,
});

/**
 * The SHA-256 thumbprint of a DER certificate as 64 lowercase hex: what a pin is written in (O-S2).
 *
 * SHA-256 AND NOT SHA-1, which is what an OPC UA thumbprint usually means and what this computed
 * first. Two scanners read the SHA-1 as a weak algorithm on a trust path and both were right that
 * the algorithm is weak, whatever the pin's threat model is: defeating a pin of an existing
 * certificate needs a second preimage, which SHA-1 still resists, but there is no reason to write a
 * NEW pin in a hash whose collision resistance is broken. Nothing shipped with a SHA-1 pin, so
 * nothing had to be kept working. An operator reads the value out of
 * `openssl x509 -fingerprint -sha256`, and the digest HAS TO BE NAMED: measured on OpenSSL 3.6.3,
 * `-fingerprint` with no digest still prints the SHA-1 one. That command prints upper case with
 * colons, `B9:43:2E:...`, which `normaliseThumbprint` takes as it stands.
 */
function thumbprintOf(der: Buffer | Uint8Array | null | undefined): string | undefined {
  if (der === null || der === undefined || der.length === 0) return undefined;
  return createHash("sha256").update(Buffer.from(der)).digest("hex");
}

/** The status code's own name, which is what the error table is keyed on, never the object. */
function statusName(status: { readonly name?: string | null; toString(): string } | null | undefined): string {
  if (status === null || status === undefined) return "BadNoAnswer";
  return status.name ?? status.toString();
}

/** An instant as ISO 8601, or absent where the server sent none. */
function instant(when: Date | null | undefined): string | undefined {
  return when === null || when === undefined ? undefined : when.toISOString();
}

/**
 * The certificate manager, built strict and rooted where the installation says (O-S2, O-S4).
 *
 * `automaticallyAcceptUnknownCertificate` is FALSE here against the library's own default of true:
 * measured, the shared default manager accepted a server nobody had ever seen on a SignAndEncrypt
 * connect, wrote its certificate into `PKI/trusted/certs`, and then trusted a different certificate
 * from the same host after the server was recreated, with no prompt. Part 4 6.1.3: "Applications
 * shall never communicate with another application that they do not trust."
 */
async function certificateStore(root: string): Promise<OPCUACertificateManager> {
  const manager = new OPCUACertificateManager({
    rootFolder: root,
    automaticallyAcceptUnknownCertificate: false,
  });
  /*
   * NOTHING IS WRITTEN HERE, measured: with the root's parent read-only, both the construction and
   * this call succeed and the `EACCES` arrives later, from the dial - the manager creates its
   * directories lazily. So the refusal for a root that cannot be written is `session.ts`'s, where the
   * dial's throw is translated, and not this function's.
   */
  await manager.initialize();
  return manager;
}

/**
 * One dial: the client and the certificate store built for it alone, which are let go together, and its record of the
 * egress service's refusal, if the service refused its socket.
 */
interface Dial {
  readonly client: OPCUAClient;
  readonly store: OPCUACertificateManager;
  readonly record: OpcuaDial;
}

/**
 * Dispose a store this module built, which closes its folder watchers.
 *
 * THE CLIENT'S DISCONNECT DOES NOT DO IT. The client counts itself as a holder of the store it is handed, and its
 * disconnect only gives that count back: the dispose that closes the watchers runs at a count of zero, and nothing
 * else calls it. A dial that failed to connect does not even give the count back, since its disconnect returns
 * before reaching the store. So Studio disposes the store once the client is disconnected. Each store here is built
 * for one client and is let go only once that client is disconnected or was never built, so no holder is left and
 * the count is set to zero rather than trusted.
 */
async function releaseStore(store: OPCUACertificateManager): Promise<void> {
  store.referenceCounter = 0;
  await store.dispose();
}

/** Disconnect a dial's client, then release its store, whether or not the disconnect succeeded. */
async function hangUp(dial: Dial): Promise<void> {
  try {
    await dial.client.disconnect();
  } finally {
    await releaseStore(dial.store);
  }
}

/**
 * A client for one dial, in one security mode and one policy.
 *
 * THE MODE AND THE POLICY TRAVEL TOGETHER, and getting that wrong is why this takes both: the
 * library matches the endpoint by the PAIR. Measured against OPC PLC 2.15.10: a dial asking for
 * `Sign` while the policy stayed `#None` answered "Cannot find an Endpoint matching security
 * mode: 2 policy: …#None" and never reached the server's Sign endpoints at all, and a GetEndpoints
 * dial that carried the connection's `Basic256Sha256` with mode None answered
 * `BadSecurityChecksFailed` because the unsecured channel presents no certificate to verify. So
 * the first dial is None+None, and the session's dial carries the policy of the endpoint chosen.
 */
async function clientFor(
  options: OpcuaSessionOptions,
  mode: MessageSecurityMode,
  policyUri: string,
  serverCertificate?: Buffer,
): Promise<Dial> {
  await requireIdentityFiles(options);
  const store = await certificateStore(options.pkiRoot);
  const record = new OpcuaDial();
  try {
    // The trust list decides a secured channel only: a None channel is secured by no certificate, and base checked none.
    if (serverCertificate !== undefined && mode !== MessageSecurityMode.None)
      await requireTrusted(store, serverCertificate);
    const client = OPCUAClient.create({
      ...(serverCertificate === undefined ? {} : { serverCertificate }),
      // Every socket this client opens resolves its host through the call's egress service (transport.ts).
      transportFactory: egressTransportFactory(options.egress, record),
      applicationName: "LibreDB Studio",
      clientCertificateManager: store,
      // The supplied identity, each file checked to be a non-empty regular file first (`requireIdentityFiles`).
      ...(options.clientCertificatePath === undefined ? {} : { certificateFile: options.clientCertificatePath }),
      ...(options.clientPrivateKeyPath === undefined ? {} : { privateKeyFile: options.clientPrivateKeyPath }),
      securityMode: mode,
      securityPolicy: policyUri,
      // False, and the endpoint is never taken from GetEndpoints either (O-S7): true fails the connect
      // whenever the server advertises a URL other than the typed one, which is every OPC PLC and
      // every Milo behind a port map.
      endpointMustExist: false,
      transportSettings: OPCUA_TRANSPORT_SETTINGS,
      // One dial, no retry loop: a refusal is a sentence for the reader rather than a reconnect.
      connectionStrategy: { maxRetry: 0 },
      // A disconnect never sends CloseSession of its own: a session's `close` below sends it where the channel can
      // still carry it, and the library would otherwise send it again on a channel that drops its answers.
      keepPendingSessionsOnDisconnect: true,
    });
    return { client, store, record };
  } catch (error) {
    await releaseStore(store);
    throw error;
  }
}

/**
 * Each client identity file the connection supplies must be a non-empty regular file, refused by field before any
 * certificate store or client is built.
 *
 * THE LIBRARY WOULD WRITE THERE. Handed a `certificateFile` that names nothing or an empty file, node-opcua-client
 * creates a certificate of its own at that path, and a lock file beside it, when the client connects
 * (`createDefaultCertificate`): measured, against the manifest's grant of these fields as files read from the host.
 * Studio's host admits a host path field's absolute path without reading the file, so this is the first check of it.
 * `stat` follows a link, so a mounted secret's link is read as the file it names. A file that passes is then opened
 * for reading and closed, the read the library will make: a file Studio cannot read is refused by field and error code
 * here, not later inside the library's setup as a fault of its contents. Each sentence names the field and neither the
 * path nor anything of the file.
 *
 * @throws OpcuaConfigError naming the field, before anything is built or dialled.
 */
async function requireIdentityFiles(options: OpcuaSessionOptions): Promise<void> {
  const supplied = [
    ["clientCertificatePath", options.clientCertificatePath],
    ["clientPrivateKeyPath", options.clientPrivateKeyPath],
  ] as const;
  for (const [field, file] of supplied) {
    if (file === undefined) continue;
    let why: string | undefined;
    try {
      // oxlint-disable-next-line no-await-in-loop -- the certificate is checked before the key, so the first fault is named.
      const found = await stat(file);
      if (!found.isFile()) why = "it is not a regular file";
      else if (found.size === 0) why = "it is empty";
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      why =
        code === "ENOENT"
          ? "nothing is there"
          : `it could not be read (${typeof code === "string" ? code : "no code"})`;
    }
    if (why !== undefined) {
      throw new OpcuaConfigError(
        `The ${field} this connection supplies does not name a non-empty regular file: ${why}. No OPC UA client is ` +
          "set up and nothing is dialled. Point it at the certificate or private key file itself, in PEM or DER.",
      );
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- the certificate is checked before the key, so the first fault is named.
      const handle = await open(file, "r");
      // oxlint-disable-next-line no-await-in-loop -- closed before the next file is opened.
      await handle.close();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      throw new OpcuaConfigError(
        `The ${field} this connection supplies names a file Studio cannot read (${typeof code === "string" ? code : "no code"}). ` +
          "No OPC UA client is set up and nothing is dialled. Give the user Studio runs as read access to it.",
      );
    }
  }
}

/**
 * The failure a dial rejects with: the egress service's refusal where one stopped it (`OpcuaDial.outcome`); else a dial
 * whose socket failed before it connected, which reached no server, as `OpcuaServerUnreached` with the library's error
 * as its cause; else, on a connection that supplies a client identity, a failure before the dial's transport was asked
 * to connect, which is the client's own setup, as `OpcuaClientSetupError` with the library's error as its cause; else
 * the library's error.
 */
function dialFailure(dial: Dial, options: OpcuaSessionOptions, error: unknown): unknown {
  const outcome = dial.record.outcome(error);
  if (outcome !== error) return outcome;
  if (dial.record.socketFailed) return new OpcuaServerUnreached(error);
  if (dial.record.reached) return error;
  const suppliesIdentity = options.clientCertificatePath !== undefined || options.clientPrivateKeyPath !== undefined;
  return suppliesIdentity ? new OpcuaClientSetupError(error) : error;
}

/**
 * The server certificate a secured dial is handed, checked against this connection's trust list first.
 *
 * WHY THE DIAL IS HANDED THE CERTIFICATE. A client of a secured mode that holds no server certificate fetches one
 * itself before its channel, and it does so through a temporary client of its own (`fetchServerCertificate` in
 * node-opcua-client 2.187.26) that is built without the `transportFactory` its parent was given: measured against the
 * in-process server, a Sign dial opened three sockets and only two of them resolved through the egress service. The
 * certificate the chosen endpoint presented is already in hand from the package's own GetEndpoints dial, which went
 * through the service, so the session's dial is handed it and fetches nothing. A None dial is handed it too where the
 * endpoint presented one: the library fetches for None as well when its environment forces endpoint discovery
 * (`NODEOPCUA_CLIENT_FORCE_ENDPOINT_DISCOVERY`, read once when the library loads), and a client that holds the
 * certificate fetches nothing whatever that variable says. The GetEndpoints dial itself cannot be handed one, since it
 * is the dial that reads it, so an open is refused by name while that variable is set, before any client is built
 * (connection-options.ts, `OPCUA_FORCED_ENDPOINT_DISCOVERY`).
 *
 * AND THE CHECK THE FETCH MADE IS MADE HERE, for a secured mode, the same one: the library's fetch verifies the certificate it fetched with
 * the certificate manager's public `checkCertificate` and refuses anything but Good with
 * "server Certificate verification failed with err <status>", which is what this throws, so the trust list decides
 * exactly as it did (an untrusted certificate is written into the root's rejected folder by that call) and the session's
 * refusal wording reads the status code the same way.
 */
async function requireTrusted(store: OPCUACertificateManager, certificate: Buffer): Promise<void> {
  const status = await store.checkCertificate(certificate);
  if (!status.isGood()) throw new Error(`server Certificate verification failed with err ${status.toString()}`);
}

/**
 * A GetEndpoints answer in this provider's shape: the GetEndpoints dial's and the session's own channel's alike, so the
 * two are compared field for field.
 */
function shapedEndpoints(endpoints: readonly EndpointDescription[]): OpcuaEndpoint[] {
  // oxlint-disable-next-line no-map-spread -- each answer is a NEW object in this provider's own shape, never a library object with fields added to it.
  return endpoints.map((endpoint) => ({
    // Recorded and never dialled: OPC PLC advertises its own container name here.
    advertisedUrl: endpoint.endpointUrl ?? "",
    securityMode: MessageSecurityMode[endpoint.securityMode] as OpcuaEndpoint["securityMode"],
    securityPolicyUri: endpoint.securityPolicyUri ?? "",
    ...(endpoint.serverCertificate === null || endpoint.serverCertificate === undefined
      ? {}
      : {
          serverCertificate: new Uint8Array(endpoint.serverCertificate),
          serverCertificateThumbprint: thumbprintOf(endpoint.serverCertificate),
        }),
    userIdentityTokens: (endpoint.userIdentityTokens ?? []).map((token) => ({
      tokenType: UserTokenType[token.tokenType] as "Anonymous" | "UserName" | "Certificate" | "IssuedToken",
      // Null means the channel's own policy, which is the distinction Part 4 7.41 draws and the
      // one a plaintext refusal turns on: stock asyncua declares None here.
      securityPolicyUri: token.securityPolicyUri ?? null,
    })),
  }));
}

/** One identity token for ActivateSession, from the fields the dialog filled. */
function identityOf(options: OpcuaConnectionOptions): UserIdentityInfo {
  if (options.identity === "anonymous" || options.user === undefined) return { type: UserTokenType.Anonymous };
  return {
    type: UserTokenType.UserName,
    userName: options.user,
    password: options.password ?? "",
  };
}

/** The library's own bridge: every call out of it is already in this provider's shape. */
export const OPCUA_LIBRARY_BRIDGE: OpcuaLibraryBridge = {
  /**
   * GetEndpoints, on its own unsecured channel and before any session exists.
   *
   * An unsecured channel because this is the call that READS the server's certificate: a pin cannot
   * be checked against a channel that is already secured by it. The client is disconnected before
   * this returns, so nothing is left open on the way to the session.
   */
  readEndpoints: async (options) => {
    // None AND #None: this is the call that READS the server's certificate, so the channel carrying
    // it cannot be secured by one. Measured: None with the connection's own policy answered
    // BadSecurityChecksFailed, and the server logged BadCertificateInvalid, "the sender's
    // certificate was not specified".
    const dial = await clientFor(options, MessageSecurityMode.None, OPCUA_POLICY_NONE);
    try {
      await dial.client.connect(options.endpointUrl);
      return shapedEndpoints(await dial.client.getEndpoints());
    } catch (error) {
      // The egress service's refusal in place of the library's wrapper of it, as the very object.
      throw dialFailure(dial, options, error);
    } finally {
      await hangUp(dial).catch(() => undefined);
    }
  },

  /**
   * Connect and activate one session, closing the channel with it.
   *
   * The returned object is the narrow `LibrarySession` and nothing else, so even inside this file a
   * later edit cannot reach `write`, `call` or `createSubscription2` without widening that interface
   * first. Its `close` closes the session AND disconnects the client, then releases the client's certificate
   * store: a session closed with the channel left open holds a socket the server counts.
   *
   * Where the session's rules hand `admitChannel` (a password that may cross a channel that does not encrypt it), the
   * endpoints are read again on this dial's own channel, by the library's public `getEndpoints`, after the connect and
   * before the session is created: the library replaces the endpoints it encrypts the password by with that answer. A
   * throw of the check hangs the dial up and rejects with it, so nothing reaches ActivateSession.
   */
  openSession: async (options, admitChannel) => {
    // The policy of the endpoint the session chose, which `session.ts` resolved from GetEndpoints:
    // a mode without its policy matches no endpoint (see `clientFor`).
    // The dial is handed the certificate its endpoint presented, so the library fetches none through a client of its
    // own (`requireTrusted`); an endpoint of a secured mode that presented none cannot secure a channel.
    if (options.mode !== "None" && options.serverCertificate === undefined) {
      throw new Error(
        `The server presented no certificate on the ${options.mode} endpoint this connection chose, so no channel can be secured with it.`,
      );
    }
    const dial = await clientFor(
      options,
      SECURITY_MODES[options.mode],
      options.policyUri ?? OPCUA_POLICY_NONE,
      options.serverCertificate === undefined ? undefined : Buffer.from(options.serverCertificate),
    );
    let session: ClientSession;
    // The connect inside the try as well: a dial that reached no server still holds the store built for it.
    try {
      await dial.client.connect(options.endpointUrl);
      // The endpoints this channel answers, which the library replaces its own with and encrypts a password by, read
      // before the session is created where the session's rules ask for them.
      if (admitChannel !== undefined) admitChannel(shapedEndpoints(await dial.client.getEndpoints()));
      session = await dial.client.createSession(identityOf(options));
    } catch (error) {
      await hangUp(dial).catch(() => undefined);
      throw dialFailure(dial, options, error);
    }
    /*
     * A CHANNEL THAT LEFT A REQUEST UNANSWERED IS NOT WAITED ON TO CLOSE THE SESSION. Its answers may be late or
     * never come, so waiting for the CloseSession answer could cost a whole transaction timeout before the disconnect
     * runs. The CloseSession is still sent, since a request still reaches the server, and the server ends the session
     * on it rather than keeping it until its own session timeout. The library announces each request it stopped
     * waiting for, before the caller sees the failure, so `close` reads this.
     */
    let unanswered = false;
    dial.client.on("timed_out_request", () => {
      unanswered = true;
    });
    return {
      browse: async (nodesToBrowse) => client_browse(session, nodesToBrowse),
      // The library takes a continuation point only as a Buffer and throws on the Uint8Array this provider carries,
      // so each is handed back as a Buffer, as the history read does with its own point.
      browseNext: async (points, release) =>
        session.browseNext(
          points.map((point) => Buffer.from(point)),
          release,
        ),
      // `read` is overloaded on a single node, so the answer is always read back as the list it is.
      read: async (nodesToRead) => (await session.read(nodesToRead as never)) as unknown as readonly unknown[],
      // HistoryRead itself: the library's `readHistoryValue` convenience takes no
      // `releaseContinuationPoints`, so a release through it would hold the server's slot until the
      // session closed. The request is built here and nowhere else.
      historyRead: async (request) => {
        const response = (await session.historyRead(
          new HistoryReadRequest({
            historyReadDetails: new ReadRawModifiedDetails({
              isReadModified: request.isReadModified,
              returnBounds: request.returnBounds,
              numValuesPerNode: request.valuesPerPage,
              startTime: request.startTime ?? new Date(0),
              endTime: request.endTime ?? new Date(),
            }),
            // Both timestamps, because a row shows both and a history read is where they differ.
            timestampsToReturn: TimestampsToReturn.Both,
            releaseContinuationPoints: request.releaseContinuationPoints ?? false,
            nodesToRead: [
              new HistoryReadValueId({
                nodeId: request.nodeId,
                ...(request.continuationPoint === undefined
                  ? {}
                  : { continuationPoint: Buffer.from(request.continuationPoint) }),
              }),
            ],
          }),
        )) as { results?: readonly unknown[] };
        return response.results ?? [];
      },
      close: async (deleteSubscriptions) => {
        try {
          const closing = session.close(deleteSubscriptions ?? true);
          // Sent either way; its answer is not waited for on a channel that left a request unanswered, and the
          // channel is closed below, which ends the wait for it.
          if (unanswered) void closing.catch(() => undefined);
          else await closing;
        } finally {
          await hangUp(dial);
        }
      },
    };
  },

  /**
   * The server's published operational limits, read once per session.
   *
   * Every one of the five is read in ONE request, and every answer that is not Good with a non-zero
   * number is reported as absent: Part 5 6.3.11 says a provided limit "shall have a non zero value",
   * and three of the four servers measured break it (open62541 publishes eight zeros, asyncua six
   * empty Variants, OPC PLC MaxSessions as 0). `statedLimit` is what turns that into "no limit".
   */
  readLimits: async (session) => {
    const names = Object.keys(OPCUA_LIMIT_NODES) as (keyof typeof OPCUA_LIMIT_NODES)[];
    const answers = (await session.read(
      names.map((name) => ({
        nodeId: OPCUA_LIMIT_NODES[name],
        attributeId: 13,
      })) as never,
    )) as unknown as readonly DataValue[];
    const limits: Record<string, number | undefined> = {};
    for (const [at, name] of names.entries()) {
      const answer = answers[at];
      const value: unknown = answer?.value?.value;
      limits[name] = statusName(answer?.statusCode) === "Good" && typeof value === "number" ? value : undefined;
    }
    return limits as OpcuaServerLimits;
  },

  /** Browse answers in this provider's shape, with the folder flag derived from the node class. */
  shapeBrowse: (answers, nodeIds) =>
    // oxlint-disable-next-line no-map-spread -- a row is a new object, built from the answers; nothing of the library's is modified.
    (answers as unknown as readonly BrowseResult[]).map((answer, at) => ({
      nodeId: nodeIds[at] ?? "",
      // oxlint-disable-next-line no-map-spread -- each reference is a new object; the type definition is spread only where the server gave one.
      references: (answer.references ?? []).map((reference) => ({
        // `nsu=` where the server gave one, because a namespace INDEX is a per-session position.
        nodeId: reference.nodeId.toString(),
        browseName: reference.browseName.name ?? "",
        displayName: reference.displayName?.text ?? reference.browseName.name ?? "",
        nodeClass: NodeClass[reference.nodeClass] ?? "Unspecified",
        referenceTypeId: reference.referenceTypeId.toString(),
        // Derived, because a server publishes no such flag; Method is the one class never browsed.
        mayHaveChildren: NodeClass[reference.nodeClass] !== "Method",
        // A reference with no type definition carries the null node id, which names no type.
        ...(reference.typeDefinition === null ||
        reference.typeDefinition === undefined ||
        reference.typeDefinition.isEmpty()
          ? {}
          : { typeDefinition: reference.typeDefinition.toString() }),
      })),
      ...(answer.continuationPoint === null || answer.continuationPoint === undefined
        ? {}
        : { continuationPoint: new Uint8Array(answer.continuationPoint) }),
      statusCode: statusName(answer.statusCode),
    })),

  /**
   * Read answers in this provider's shape: nine attributes back to one row per node.
   *
   * The answers arrive in the order the request named them, node by node and attribute by attribute,
   * which is what `OPCUA_READ_ATTRIBUTES` fixes. A node whose Value is Bad is still a row: its
   * status travels with it, because dropping it would say the node does not exist.
   */
  shapeRead: (answers, nodeIds) => {
    const per = OPCUA_READ_ATTRIBUTES.length;
    const values = answers as unknown as readonly DataValue[];
    return nodeIds.map((nodeId, at) => {
      const slice = values.slice(at * per, at * per + per);
      const [
        value,
        nodeClass,
        dataType,
        valueRank,
        arrayDimensions,
        accessLevel,
        userAccessLevel,
        historizing,
        description,
        displayName,
      ] = slice;
      const numberOf = (answer: DataValue | undefined): number | undefined =>
        typeof answer?.value?.value === "number" ? answer.value.value : undefined;
      const textOf = (answer: DataValue | undefined): string | undefined => {
        const raw: unknown = answer?.value?.value;
        if (typeof raw === "string") return raw;
        if (raw !== null && typeof raw === "object" && "text" in raw) {
          const text = (raw as { text?: string | null }).text;
          return text ?? undefined;
        }
        return undefined;
      };
      const dimensions: unknown = arrayDimensions?.value?.value;
      return {
        nodeId,
        value: value?.value?.value ?? null,
        // The server's own word for what this node is, so a Source tab never calls a Method a
        // Variable: the attribute answers the NodeClass number, which the enum names.
        ...(typeof nodeClass?.value?.value === "number"
          ? { nodeClass: NodeClass[nodeClass.value.value] ?? "Unspecified" }
          : {}),
        ...(dataType?.value?.value === null || dataType?.value?.value === undefined
          ? {}
          : { dataTypeId: String(dataType.value.value) }),
        ...(numberOf(valueRank) === undefined ? {} : { valueRank: numberOf(valueRank) }),
        // A numeric array arrives from the library as a TYPED array, not an Array: measured, the
        // ArrayDimensions of a 100x100 matrix answer as a `Uint32Array`, which `Array.isArray`
        // reads as false and `JSON.stringify` writes as an object keyed by index.
        ...(Array.isArray(dimensions) || ArrayBuffer.isView(dimensions)
          ? {
              arrayDimensions: Array.from(dimensions as ArrayLike<number>, Number),
            }
          : {}),
        ...(numberOf(accessLevel) === undefined ? {} : { accessLevel: numberOf(accessLevel) }),
        ...(numberOf(userAccessLevel) === undefined ? {} : { userAccessLevel: numberOf(userAccessLevel) }),
        ...(typeof historizing?.value?.value === "boolean" ? { historizing: historizing.value.value } : {}),
        ...(textOf(description) === undefined ? {} : { description: textOf(description) }),
        ...(textOf(displayName) === undefined ? {} : { displayName: textOf(displayName) }),
        ...(instant(value?.sourceTimestamp) === undefined ? {} : { sourceTimestamp: instant(value?.sourceTimestamp) }),
        ...(instant(value?.serverTimestamp) === undefined ? {} : { serverTimestamp: instant(value?.serverTimestamp) }),
        statusCode: statusName(value?.statusCode),
      } as OpcuaDataValue;
    });
  },

  /**
   * The read roots walk's facts in this provider's shape: `OPCUA_WALK_ATTRIBUTES` per node back to one row. The row's
   * status is the NodeClass attribute's, the DataType's is kept apart since a server may refuse it alone, and the
   * BrowseName keeps its namespace index. No value is read.
   */
  shapeFacts: (answers, nodeIds) => {
    const per = OPCUA_WALK_ATTRIBUTES.length;
    const values = answers as unknown as readonly DataValue[];
    return nodeIds.map((nodeId, at) => {
      const [nodeClass, dataType, browseName, displayName] = values.slice(at * per, at * per + per);
      const classNumber: unknown = nodeClass?.value?.value;
      const typeId: unknown = dataType?.value?.value;
      const qualified: unknown = browseName?.value?.value;
      const text: unknown = displayName?.value?.value;
      return {
        nodeId,
        value: null,
        ...(typeof classNumber === "number" ? { nodeClass: NodeClass[classNumber] ?? "Unspecified" } : {}),
        ...(typeId === null || typeId === undefined ? {} : { dataTypeId: String(typeId) }),
        dataTypeStatusCode: statusName(dataType?.statusCode),
        ...(qualifiedName(qualified) === undefined ? {} : { browseName: qualifiedName(qualified) }),
        ...(localizedText(text) === undefined ? {} : { displayName: localizedText(text) }),
        statusCode: statusName(nodeClass?.statusCode),
      } as OpcuaDataValue;
    });
  },

  /** One history page in this provider's shape, with the continuation point it did or did not give. */
  shapeHistory: (answers, nodeId) => {
    const [answer] = answers as unknown as readonly HistoryReadResult[];
    const data = answer?.historyData as { dataValues?: readonly DataValue[] } | undefined;
    return {
      nodeId,
      // oxlint-disable-next-line no-map-spread -- a historical value is a new object in this provider's shape, not a changed DataValue.
      values: (data?.dataValues ?? []).map((entry) => ({
        value: entry.value?.value ?? null,
        ...(instant(entry.sourceTimestamp) === undefined ? {} : { sourceTimestamp: instant(entry.sourceTimestamp) }),
        ...(instant(entry.serverTimestamp) === undefined ? {} : { serverTimestamp: instant(entry.serverTimestamp) }),
        statusCode: statusName(entry.statusCode),
      })),
      ...(answer?.continuationPoint === null || answer?.continuationPoint === undefined
        ? {}
        : { continuationPoint: new Uint8Array(answer.continuationPoint) }),
      statusCode: statusName(answer?.statusCode),
    };
  },
};

/** A QualifiedName's namespace index and name, or undefined for anything else. */
function qualifiedName(raw: unknown): { readonly namespaceIndex: number; readonly name: string } | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const { namespaceIndex, name } = raw as { namespaceIndex?: unknown; name?: unknown };
  return typeof namespaceIndex === "number" && typeof name === "string" ? { namespaceIndex, name } : undefined;
}

/** A LocalizedText's text, or undefined for anything else. */
function localizedText(raw: unknown): string | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const { text } = raw as { text?: unknown };
  return typeof text === "string" ? text : undefined;
}

/**
 * Browse through the library, named so the call site above reads as one line.
 *
 * `session.browse` takes the descriptions this provider built in `openReadOnlySession`, which is
 * where the reference type, the direction and the result mask are decided.
 */
async function client_browse(session: ClientSession, nodesToBrowse: readonly unknown[]): Promise<readonly unknown[]> {
  return (await session.browse(nodesToBrowse as never)) as unknown as readonly unknown[];
}

/** One read-only session over the real library: what the record's open reaches through the wire. */
export async function openLibrarySession(options: OpcuaConnectionOptions): Promise<OpcuaReadOnlyClient> {
  return openReadOnlySession(OPCUA_LIBRARY_BRIDGE, options);
}
