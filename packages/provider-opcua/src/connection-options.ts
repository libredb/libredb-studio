/**
 * What a connection is, read from the open context and refused before anything is dialled (#1677 section 4).
 *
 * EVERY REFUSAL IS A SENTENCE A READER CAN ACT ON, and each one is here rather than in the session,
 * because a refusal before a socket exists costs nothing and a refusal after it has already told
 * the server who is asking.
 *
 * The facts come from the call's context, never from Studio's types: the connection's fields as the host rewrote them
 * (`ctx.connection`), the tunnel's far end where the host opened one (`ctx.tunnelFarEnd`), the files the connection's
 * host path fields name as the host admitted them (`ctx.admittedHostPaths`), the PKI root the host resolved from the
 * manifest's state directory (`ctx.stateDirectory`) and the call's socket egress service (`ctx.socketEgress`), each
 * carried as it is, and the one variable of the library's environment the open refuses, read through the call's
 * declared environment (`ctx.env`): nothing here reads the process's environment itself or resolves a path.
 */
import type {
  AdmittedHostPaths,
  ConnectionFieldValues,
  EnvReader,
  SocketEgress,
  TunnelFarEnd,
} from "@libredb/provider-sdk/calls";
import { OPCUA_SCHEME } from "./constants";
import { OpcuaConfigError } from "./errors";
import { clientIdentitySource } from "./pki";
import { normaliseThumbprint, type OpcuaIdentityKind, type OpcuaSecurityMode, readEndpointUrl } from "./security";

/** What the connection is read from: the members of the open context this module reads. */
export interface OpcuaConnectionInput {
  readonly connection: ConnectionFieldValues;
  /** The call's declared environment, where the library's forced endpoint discovery is read. */
  readonly env: EnvReader;
  readonly tunnelFarEnd?: TunnelFarEnd;
  readonly admittedHostPaths?: AdmittedHostPaths;
  readonly stateDirectory?: string;
  readonly socketEgress?: SocketEgress;
}

/** What the session is built from, with nothing left to be decided later. */
export interface OpcuaConnectionOptions {
  /**
   * The endpoint dialled: the one the reader typed, or the tunnel's local end carrying its path.
   *
   * A TUNNEL REWRITES THE ADDRESS BEFORE A PROVIDER SEES IT. Studio's host replaces `host` with the
   * tunnel's local host and `port` with the local port, and hands the real pair as the open context's
   * `tunnelFarEnd`. For this engine `host` IS the whole endpoint URL,
   * so the rewrite leaves a bare address where a URL was: measured, a tunnelled connection was
   * refused with "An endpoint URL reads opc.tcp://host:port/path, and this one could not be read at
   * all". The URL is rebuilt here instead, keeping the path the reader typed and dialling the local
   * end - which is what every other provider whose address is a URL does with the same far end.
   */
  readonly endpointUrl: string;
  readonly host: string;
  readonly port: number;
  readonly mode: OpcuaSecurityMode;
  /**
   * The policy URI, or undefined for the strongest policy of the provider's own order the mode offers
   * (`OPCUA_SECURED_POLICY_PREFERENCE`); a deprecated policy, or one outside the provider's table, only when named here.
   */
  readonly policyUri?: string;
  readonly identity: OpcuaIdentityKind;
  readonly user?: string;
  readonly password?: string;
  /** The pinned server certificate's SHA-256 thumbprint, 64 lowercase hex (O-S2). */
  readonly pinnedThumbprint?: string;
  /**
   * Where the client's own key pair and trust store live (O-S4): the root Studio's host resolved from the state
   * directory the manifest states (`runtime.stateDirectory`) and handed the open as `ctx.stateDirectory`. Absent on an
   * open the host gave no state directory, whose session is refused by name (`openReadOnlySession`).
   */
  readonly pkiRoot?: string;
  /** The client certificate and private key Studio's host admitted: absolute paths on Studio's host. */
  readonly clientCertificatePath?: string;
  readonly clientPrivateKeyPath?: string;
  readonly tunnelled: boolean;
  /**
   * The call's socket egress service, through which every socket the library opens resolves its host. Absent on an
   * open whose context carries none, whose session is refused by name before any client is built.
   */
  readonly egress?: SocketEgress;
}

/**
 * The OPC UA library's own variable that makes every connect discover endpoints first, which the open refuses.
 *
 * node-opcua-client 2.187.26 reads it once, when it is loaded (`forceEndpointDiscoveryOnConnect` in its client base),
 * and while it is set every client that holds no server certificate fetches one before it dials, through a temporary
 * client of its own (`fetchServerCertificate`) that is built without the `transportFactory` its parent was given: that
 * socket resolves its host through the system's resolver and never through the call's egress service. The package's
 * GetEndpoints dial is such a client on every open, since it is the dial that reads the server's certificate, so no
 * open can keep its sockets inside the service while the variable is set.
 */
const LIBRARY_FORCED_DISCOVERY_VARIABLE = "NODEOPCUA_CLIENT_FORCE_ENDPOINT_DISCOVERY";

/** The refusal of an open while the library's environment forces endpoint discovery. */
export const OPCUA_FORCED_ENDPOINT_DISCOVERY =
  `${LIBRARY_FORCED_DISCOVERY_VARIABLE} is set in Studio's environment, which makes the OPC UA library fetch each server's certificate through a connection of its own that bypasses Studio's egress rules, so this provider opens no OPC UA connection while it is set. ` +
  "Unset it, or set it to 0, and restart Studio: the library reads it once, when it is loaded.";

/**
 * Whether the declared environment sets the library's forced endpoint discovery, by the library's own rule: the value
 * read as a decimal integer from its start, and anything but zero or no number at all forces it.
 */
function forcesEndpointDiscovery(env: EnvReader): boolean {
  const parsed = Number.parseInt(env.get(LIBRARY_FORCED_DISCOVERY_VARIABLE) ?? "0", 10);
  return !Number.isNaN(parsed) && parsed !== 0;
}

/** The options a session is opened with: a connection's, with the PKI root and the egress service it needs. */
export type OpcuaSessionOptions = OpcuaConnectionOptions & {
  readonly pkiRoot: string;
  readonly egress: SocketEgress;
  /**
   * The certificate the chosen endpoint presented on GetEndpoints, which the session's dial of a secured mode is handed,
   * so the library dials nothing of its own to fetch it (library.ts, `clientFor`).
   */
  readonly serverCertificate?: Uint8Array;
};

const MODES: ReadonlySet<string> = new Set(["None", "Sign", "SignAndEncrypt"]);

/**
 * The security mode a connection asks for.
 *
 * Studio's own SSL modes do not map onto OPC UA's, so the field is OPC UA's own name rather than a
 * translation: `require` and `verify-full` have no meaning to a server that offers None, Sign and
 * SignAndEncrypt with a policy each. A mode this does not know is a mistake rather than a default,
 * because defaulting would silently weaken a connection the reader meant to secure.
 */
function readMode(raw: unknown): OpcuaSecurityMode {
  const mode = typeof raw === "string" ? raw.trim() : "";
  if (mode === "") return "SignAndEncrypt";
  if (!MODES.has(mode))
    throw new OpcuaConfigError(
      `An OPC UA security mode is None, Sign or SignAndEncrypt, and this one reads ${mode}. ` +
        "There is no default for an unknown mode: a connection meant to be encrypted must not fall back to None.",
    );
  return mode as OpcuaSecurityMode;
}

/**
 * The sentence of a host path field the connection sets and the host did not admit: a package reads a file on
 * Studio's host only through the path the host admitted for it (`ctx.admittedHostPaths`).
 */
export const OPCUA_HOST_PATH_NOT_ADMITTED =
  "this connection names a file Studio's host did not admit, so the OPC UA provider reads none: the host admits the files a connection's host path fields name before the open";

/**
 * The path the host admitted for `field`, where the connection sets it, refused by name where the host admitted none.
 * An absent field, or one of white space alone, sets no path and needs no admission, the rule the pair check
 * (`clientIdentitySource`) reads a path by.
 */
function admittedPath(input: OpcuaConnectionInput, field: string): string | undefined {
  const named = input.connection[field];
  if (named === undefined || named === null || (typeof named === "string" && named.trim() === "")) return undefined;
  const admitted = input.admittedHostPaths?.[field];
  if (admitted === undefined) throw new OpcuaConfigError(`${field}: ${OPCUA_HOST_PATH_NOT_ADMITTED}`);
  return admitted;
}

/**
 * A connection, or the refusal.
 *
 * The connection's own fields the declaration declares for itself (`securityMode` and `serverCertificateThumbprint`,
 * each checked whatever it holds, `securityPolicyUri`, read where it is text, and the client certificate and private
 * key paths, read through the files the host admitted for them) are read by name. The PKI root and the egress service
 * are carried into the options as the context holds them.
 */
export function readConnection(input: OpcuaConnectionInput): OpcuaConnectionOptions {
  // First, before anything else is read: while it holds, no open keeps its sockets inside the call's egress service.
  if (forcesEndpointDiscovery(input.env)) throw new OpcuaConfigError(OPCUA_FORCED_ENDPOINT_DISCOVERY);
  const config = input.connection;
  const pkiRoot = input.stateDirectory;
  // The endpoint is the whole address: host and port are read FROM it rather than beside it, so
  // there is one place a reader can be wrong and one place to correct.
  const typed = typeof config.host === "string" && config.host.trim() !== "" ? config.host.trim() : "";
  // Whether a tunnel carries the connection is its far end alone, which the host hands only when it opened the tunnel;
  // the host refuses a tunnel that is on and was not opened before any open (FND-2 slice 5).
  const farEnd = input.tunnelFarEnd;
  const tunnelled = farEnd !== undefined;
  /**
   * The URL a tunnelled connection dials.
   *
   * The far end holds the address the READER typed, because the rewrite already happened; the URL's
   * own path and scheme are kept, and only the authority moves to the local end.
   */
  const endpointUrl = farEnd === undefined ? typed : tunnelledEndpointUrl(config, farEnd);
  const endpoint = readEndpointUrl(endpointUrl);

  /**
   * THE FIELD THE DIALOG WRITES, which is `securityMode` and not `sslMode`.
   *
   * Studio's own SSL modes - disable, require, verify-ca, verify-full - are a different vocabulary,
   * and reading them here is how a reader who picked **None** got a SignAndEncrypt dial and a
   * refusal that blamed the server: measured, the dialog's choice never reached this function. The
   * SSL panel's own `ssl.mode` is not read either, for the same reason: `require` is not a word an
   * OPC UA server knows, and reading it refused every connection with a vocabulary the OPC UA panel
   * never offered.
   */
  const mode = readMode(config.securityMode);

  const user = typeof config.user === "string" && config.user.trim() !== "" ? config.user.trim() : undefined;
  const password = typeof config.password === "string" && config.password !== "" ? config.password : undefined;
  const identity: OpcuaIdentityKind = user === undefined ? "anonymous" : "username";
  if (user === undefined && password !== undefined)
    throw new OpcuaConfigError(
      "A password with no username names no identity. Clear the password for an anonymous session, or type the username it belongs to.",
    );

  const pinnedRaw =
    typeof config.serverCertificateThumbprint === "string" ? config.serverCertificateThumbprint.trim() : "";
  const pinnedThumbprint = pinnedRaw === "" ? undefined : normaliseThumbprint(pinnedRaw);
  if (pinnedThumbprint !== undefined && !/^[0-9a-f]{64}$/.test(pinnedThumbprint))
    throw new OpcuaConfigError(
      "A pinned server certificate is a SHA-256 thumbprint: 64 hexadecimal characters, which is what " +
        "openssl x509 -fingerprint -sha256 prints without the colons. Colons and spaces are ignored.",
    );

  /*
   * A PIN ON A `None` CHANNEL IS REFUSED, because this provider already measured that it cannot be
   * enforced there and then enforced it anyway. `security.ts` records the measurement: with a
   * strict certificate manager a None connect succeeds and `checkCertificate` is never called, so
   * the trust list is never consulted - and the thumbprint the pin is compared against came from an
   * unsigned, unauthenticated GetEndpoints reply, which any host answering on that address can
   * write. The check therefore catches an honest certificate rotation and nothing an attacker does.
   *
   * Measured before this refusal: `None` + the right pin opened a session, `None` + a wrong pin was
   * refused by name - which teaches an operator that the pin is protecting them - while the dialog's
   * own hint and the engine's doc both say a certificate cannot be pinned on a None
   * channel. Three surfaces, two of them wrong. The pair is refused here, before any socket, and
   * the sentence names the two ways out.
   */
  if (pinnedThumbprint !== undefined && mode === "None") {
    throw new OpcuaConfigError(
      "A pinned server certificate cannot be enforced on a None channel: nothing signs or encrypts " +
        "the exchange, so the thumbprint this connection would check against is read from a reply " +
        "anybody on the address can write, and the server's certificate is never checked against the " +
        "trust list at all. Choose Sign or Sign and Encrypt to make the pin mean something, or clear " +
        "the pin to connect unprotected on purpose.",
    );
  }

  const certificatePath = typeof config.clientCertificatePath === "string" ? config.clientCertificatePath : undefined;
  const privateKeyPath = typeof config.clientPrivateKeyPath === "string" ? config.clientPrivateKeyPath : undefined;
  // Refuses one without the other, which cannot open a secured channel.
  clientIdentitySource({
    ...(certificatePath === undefined ? {} : { certificatePath }),
    ...(privateKeyPath === undefined ? {} : { privateKeyPath }),
  });
  // The files the library reads are the ones Studio's host admitted (`ctx.admittedHostPaths`): absolute, and never one
  // of Studio's own storage files. A path the host did not admit is refused by name, so an open without the host's
  // admission reads none.
  const admittedCertificate = admittedPath(input, "clientCertificatePath");
  const admittedKey = admittedPath(input, "clientPrivateKeyPath");

  return {
    endpointUrl,
    host: endpoint.host,
    port: endpoint.port,
    mode,
    ...(typeof config.securityPolicyUri === "string" && config.securityPolicyUri.trim() !== ""
      ? { policyUri: config.securityPolicyUri.trim() }
      : {}),
    identity,
    ...(user === undefined ? {} : { user }),
    ...(password === undefined ? {} : { password }),
    ...(pinnedThumbprint === undefined ? {} : { pinnedThumbprint }),
    ...(pkiRoot === undefined ? {} : { pkiRoot }),
    ...(admittedCertificate === undefined ? {} : { clientCertificatePath: admittedCertificate }),
    ...(admittedKey === undefined ? {} : { clientPrivateKeyPath: admittedKey }),
    tunnelled,
    ...(input.socketEgress === undefined ? {} : { egress: input.socketEgress }),
  };
}

/**
 * The endpoint URL to dial through an open tunnel: the reader's own URL at the local end.
 *
 * WHICH SIDE HOLDS WHAT, because getting it backwards is how this was wrong twice. Studio's host hands an open:
 *
 *   `connection.host` = the forward's LOCAL host, `connection.port` = its LOCAL port - the address to dial;
 *   `tunnelFarEnd` = the address the forward was opened FOR, which is the connection's own `host` and `port` as the
 *   reader typed them - and for this engine that `host` is the whole endpoint URL.
 *
 * So the URL is parsed from the FAR END, which is where the reader's text now lives, and dialled at
 * the local pair. Parsing the rewritten `host` instead reads a bare `127.0.0.1` as a URL and
 * refuses every tunnelled connection, which is exactly what the first attempt at this did.
 */
function tunnelledEndpointUrl(config: ConnectionFieldValues, farEnd: TunnelFarEnd): string {
  // The reader's own URL, validated as theirs: a mistyped scheme is heard as that rather than as a
  // sentence about the tunnel. The path is theirs too - OPC PLC answers on `/`, a Milo demo on `/milo`.
  const endpoint = readEndpointUrl(farEnd.host);
  const localHost = typeof config.host === "string" && config.host.trim() !== "" ? config.host.trim() : "127.0.0.1";
  const localPort = typeof config.port === "number" ? config.port : endpoint.port;
  return `${OPCUA_SCHEME}//${localHost}:${localPort}${endpoint.path}`;
}
