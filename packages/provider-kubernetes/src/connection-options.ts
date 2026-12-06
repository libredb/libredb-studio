/**
 * Maps an open's context to the one `ClusterEndpoint` every request is built from, after every refusal of the connect
 * rules: the address, the API path, the TLS identity, the token, the TLS material, the namespace list and the default
 * namespace. No socket opens here: every refusal is a `DatabaseConfigError` raised before any client exists, and none
 * repeats the value it refuses, so a token never reaches a sentence.
 *
 * The facts come from the open's context alone: the connection's fields (`ctx.connection`), the SSL mode with its
 * material (`ctx.tls`), the far end of an SSH tunnel Studio opened (`ctx.tunnelFarEnd`), the two operator switches
 * through the declared environment (`ctx.env`, env-switches.ts), the statement timeout and the version of Studio. A
 * connection sent to Studio's API arrives as the caller wrote it, so each field is checked for its type before it is
 * read. A user name is refused by Studio before the package is called (the manifest's `connection.refused`), since
 * basic authentication is not taken, so this module never receives one.
 *
 * Through an SSH tunnel the origin dialled is the local forward, while the endpoint a sentence names, the host the
 * plaintext rule judges and the identity a certificate is checked against are the tunnel's far end. Every address
 * the package dials is judged by the call's socket egress service at the dial (egress.ts), and the statement timeout's
 * range is Studio's, so neither is read here.
 *
 * The parameter is `input`, the open's context; its connection's fields are read as `config`, the name the legacy
 * provider gave its parameter, so each rule reads as it did there.
 */
import type { ConnectionFieldValues, EnvReader, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import { type HttpOrigin, httpOrigin, type TlsMaterial, validateHost, validatePort } from "@libredb/provider-sdk/net";
import { KUBERNETES_ALLOW_INSECURE_TLS, KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT, operatorSwitchOn } from "./env-switches";
import { DatabaseConfigError } from "./failures";
import { KUBERNETES_DEFAULT_PORT, KUBERNETES_MAX_IN_FLIGHT, KUBERNETES_TREE_OBJECT_CAP } from "./limits";
import { isLoopbackHost } from "./plaintext";
import { secretForms } from "./server-text";
import { tlsMaterial } from "./tls";

/** What the endpoint is read from: the members of the open's context it reads, so the context itself is one. */
export interface ClusterEndpointInput {
  readonly connection: ConnectionFieldValues;
  readonly tls?: TlsSettings;
  readonly tunnelFarEnd?: TunnelFarEnd;
  /** The declared environment, where the two operator switches are read. */
  readonly env: EnvReader;
  /** The statement timeout the open is handed, kept to cap every request's deadline. */
  readonly statementTimeoutMs?: number;
  /** The version of Studio, for the user-agent; absent writes no version. */
  readonly studioVersion?: string;
}

/** Everything a request of this connection is built from, validated. */
export interface ClusterEndpoint {
  /** What is dialled: the validated host and port, the local forward under a tunnel; `https` exactly when TLS is on. */
  readonly origin: HttpOrigin;
  /** The API server as configured (the far end under a tunnel), an IPv6 literal unbracketed; what sentences name. */
  readonly endpoint: { readonly host: string; readonly port: number };
  /** The server path prefix, "" for none; never ends in `/`. */
  readonly apiPath: string;
  /** The SSL / TLS mode as the transport takes it, its identity checked as tls.ts states; null for plain HTTP. */
  readonly tls: TlsMaterial | null;
  /** The headers set once per connection: `authorization` when a token is set, and `user-agent`. */
  readonly headers: Readonly<Record<string, string>>;
  /**
   * TLS with neither a token nor a client certificate: the API server reads every request as the anonymous user.
   * False over plain HTTP, where the address is kubectl proxy on this machine, which signs in as the kubectl user.
   */
  readonly anonymous: boolean;
  /** The namespaces the tree lists, when the connection names them; undefined means the provider lists them. */
  readonly namespaces: readonly string[] | undefined;
  /** The session-default namespace: the Default namespace field, else `default`, as kubectl reads no context's. */
  readonly defaultNamespace: string;
  /** The provider's in-flight bound, which is the transport's socket bound. */
  readonly maxSockets: number;
  /** The open's statement timeout, which caps every request's deadline; absent where the open is handed none. */
  readonly callTimeoutMs?: number;
  /** `secretForms` of the token: empty with none. */
  readonly secretForms: readonly string[];
}

/** A DNS-1123 label: what a namespace name is. */
export const DNS1123_LABEL = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
/** One segment of an API path: the characters the final-path rule allows, and no `.` or `..`. */
const API_PATH_SEGMENT = /^[A-Za-z0-9._~:@-]+$/;
/** Segments that would route a request through the server's own API or a proxy subresource. */
const RESERVED_API_PATH_SEGMENTS: readonly string[] = Object.freeze([
  "api",
  "apis",
  "proxy",
  "namespaces",
  "nodes",
  "services",
  "pods",
  "openapi",
  "version",
]);
/** Visible ASCII: what an `authorization` header carries unchanged. */
const VISIBLE_ASCII = /^[\x21-\x7E]+$/;

/** Every fixed sentence this module throws, so the manifest's field rules can be held to the same words. */
export const KUBERNETES_CONNECTION_SENTENCES = Object.freeze({
  bearerPrefix: 'The Token starts with "Bearer": remove that word, because Studio adds it. Nothing was sent.',
  tokenNotVisible:
    "The Token holds a space, a line break or another character outside visible ASCII; paste the token alone. Nothing was sent.",
  apiPathShape:
    "API path must start with / and name segments of letters, digits, dots, hyphens, underscores, tildes, colons or @, with no //, . or .. segment, %, ? or #, such as /k8s/clusters/c-1. Nothing was sent.",
  apiPathReserved:
    "API path may not hold the segment api, apis, proxy, namespaces, nodes, services, pods, openapi or version: a prefix with one would route requests through the server's own API. Nothing was sent.",
  tlsServerName: "TLS server name must be a host name such as kubernetes.default.svc. Nothing was sent.",
  defaultNamespace:
    "Default namespace must be a DNS-1123 label: at most 63 lower-case letters, digits or hyphens, starting and ending with a letter or digit. Nothing was sent.",
  namespacesShape:
    "Namespaces must list DNS-1123 labels separated by commas or spaces: at most 63 lower-case letters, digits or hyphens each, starting and ending with a letter or digit. Nothing was sent.",
  namespacesRepeat: "Namespaces lists one namespace twice; remove the repeat. Nothing was sent.",
  namespacesTooMany:
    "Namespaces lists more than 1,000 namespaces, the most the tree shows; list fewer. Nothing was sent.",
  defaultOutsideList:
    "The default namespace is not in the Namespaces list: add it to the list, or set Default namespace to a listed one (an empty Default namespace means default). Nothing was sent.",
  plaintextRemote:
    "SSL mode disable sends Kubernetes requests in cleartext, which Studio allows only to this machine, for kubectl proxy. Choose an SSL mode under SSL / TLS. Nothing was sent.",
  plaintextLoopbackOff:
    "Plain HTTP to this machine (kubectl proxy) is off on this server: the operator turns it on with KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT=true, which the npx and desktop launchers set when Studio listens on this machine only. Nothing was sent.",
  insecureTlsOff:
    "SSL mode require, or a certificate check turned off, would send the token to a server whose certificate is not checked, which this server refuses unless the operator sets KUBERNETES_ALLOW_INSECURE_TLS=true. Choose verify-full with the cluster's CA, or verify-system. Nothing was sent.",
});

const S = KUBERNETES_CONNECTION_SENTENCES;

/**
 * The API path's refusal sentence, or undefined when it may be used; the dialog has no rule for this field. One
 * trailing `/` is removed, so `/` alone is the empty prefix.
 */
export function apiPathRefusal(value: string): string | undefined {
  if (!value.startsWith("/") || /[%?#]/.test(value)) return S.apiPathShape;
  if (value === "/") return undefined;
  const trimmed = value.endsWith("/") ? value.slice(0, -1) : value;
  const segments = trimmed.slice(1).split("/");
  if (
    segments.some((segment) => segment === "" || segment === "." || segment === ".." || !API_PATH_SEGMENT.test(segment))
  )
    return S.apiPathShape;
  if (segments.some((segment) => RESERVED_API_PATH_SEGMENTS.includes(segment.toLowerCase()))) return S.apiPathReserved;
  return undefined;
}

/**
 * The namespace list's entries, or the refusal sentence. A text of only white space and commas has no entries, which
 * `namespacesOf` reads as no list. The manifest's field rule for the dialog takes exactly the texts this reading does
 * not refuse for their shape, a text of no entries included. The count is checked here alone: the tree lists at most
 * 1,000 namespaces, so a longer list is refused, never cut.
 */
export function parseNamespaceList(value: string): readonly string[] | { readonly refusal: string } {
  const entries = value.split(/[\s,]+/).filter((entry) => entry !== "");
  if (entries.some((entry) => !DNS1123_LABEL.test(entry))) return { refusal: S.namespacesShape };
  if (new Set(entries).size !== entries.length) return { refusal: S.namespacesRepeat };
  if (entries.length > KUBERNETES_TREE_OBJECT_CAP) return { refusal: S.namespacesTooMany };
  return entries;
}

/**
 * Throws DatabaseConfigError for every refusal of the connect rules; never echoes a value.
 *
 * @throws {DatabaseConfigError} For every refusal, an operator switch set to neither on nor off included.
 */
export function readClusterEndpoint(input: ClusterEndpointInput): ClusterEndpoint {
  const config = input.connection;
  const farEnd = input.tunnelFarEnd;
  const dialled = httpOrigin("http", config.host, config.port ?? KUBERNETES_DEFAULT_PORT, configError);
  const endpoint =
    farEnd === undefined
      ? { host: unbracketed(dialled.host), port: dialled.port }
      : { host: unbracketed(validateHost(farEnd.host, configError)), port: validatePort(farEnd.port, configError) };
  const token = tokenOf(config);
  const apiPath = apiPathOf(config);
  const tlsServerName = tlsServerNameOf(config);
  const tls = tlsOf(input, endpoint.host, tlsServerName);
  const defaultNamespace = defaultNamespaceOf(config);
  const namespaces = namespacesOf(config);
  if (namespaces !== undefined && !namespaces.includes(defaultNamespace)) throw configError(S.defaultOutsideList);
  const version = input.studioVersion;
  return {
    origin: { scheme: tls === null ? "http" : "https", host: dialled.host, port: dialled.port },
    endpoint,
    apiPath,
    tls,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      "user-agent": version === undefined ? "libredb-studio (kubernetes)" : `libredb-studio/${version} (kubernetes)`,
    },
    anonymous: tls !== null && token === undefined && tls.cert === undefined,
    namespaces,
    defaultNamespace,
    maxSockets: KUBERNETES_MAX_IN_FLIGHT,
    ...(input.statementTimeoutMs === undefined ? {} : { callTimeoutMs: input.statementTimeoutMs }),
    secretForms: secretForms(token === undefined ? [] : [token]),
  };
}

function tokenOf(config: ConnectionFieldValues): string | undefined {
  const token = optionalText(config.password, "password");
  if (token === undefined) return undefined;
  if (/^bearer\s/i.test(token)) throw configError(S.bearerPrefix);
  if (!VISIBLE_ASCII.test(token)) throw configError(S.tokenNotVisible);
  return token;
}

function apiPathOf(config: ConnectionFieldValues): string {
  const value = optionalText(config.apiPath, "apiPath");
  if (value === undefined) return "";
  const refusal = apiPathRefusal(value);
  if (refusal !== undefined) throw configError(refusal);
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

function tlsServerNameOf(config: ConnectionFieldValues): string | undefined {
  const value = optionalText(config.tlsServerName, "tlsServerName");
  if (value === undefined) return undefined;
  return unbracketed(validateHost(value, () => configError(S.tlsServerName)));
}

/**
 * The TLS material, or null for plain HTTP. No settings and the mode `disable` are plain HTTP, which is accepted only
 * to this machine under KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT; a mode that does not verify the certificate is accepted
 * only under KUBERNETES_ALLOW_INSECURE_TLS. Each switch is read only where its rule is reached.
 */
function tlsOf(input: ClusterEndpointInput, host: string, tlsServerName: string | undefined): TlsMaterial | null {
  const tls = tlsMaterial(input.tls, tlsServerName ?? host);
  if (tls === null) {
    if (!isLoopbackHost(host)) throw configError(S.plaintextRemote);
    if (!operatorSwitchOn(input.env, KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT)) throw configError(S.plaintextLoopbackOff);
    return null;
  }
  const mode = (input.tls as TlsSettings).mode;
  if ((!tls.rejectUnauthorized || mode === "require") && !operatorSwitchOn(input.env, KUBERNETES_ALLOW_INSECURE_TLS))
    throw configError(S.insecureTlsOff);
  return tls;
}

function defaultNamespaceOf(config: ConnectionFieldValues): string {
  const value = optionalText(config.database, "database");
  if (value === undefined) return "default";
  if (!DNS1123_LABEL.test(value)) throw configError(S.defaultNamespace);
  return value;
}

function namespacesOf(config: ConnectionFieldValues): readonly string[] | undefined {
  const value = optionalText(config.namespaces, "namespaces");
  if (value === undefined) return undefined;
  const parsed = parseNamespaceList(value);
  if ("refusal" in parsed) throw configError(parsed.refusal);
  return parsed.length === 0 ? undefined : parsed;
}

function unbracketed(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw configError(`The connection's ${field} must be a string; nothing was sent.`);
  return value;
}

function configError(message: string): DatabaseConfigError {
  return new DatabaseConfigError(message);
}
