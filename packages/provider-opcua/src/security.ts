/**
 * What this provider refuses before it dials, and how a server's identity is settled (#1677 O-S2,
 * O-S3, O-S7, O-S8).
 *
 * EVERY RULE HERE EXISTS BECAUSE THE LIBRARY'S DEFAULT IS THE OPPOSITE. Measured on
 * `node-opcua-client` 2.187.3, and re-read in the 2.187.16 source (`getDefaultCertificateManager`):
 * the shared default certificate manager is built with
 * `automaticallyAcceptUnknownCertificate: true`, a SignAndEncrypt connect to a server nobody had
 * ever seen SUCCEEDED, and that server's certificate was written into `PKI/trusted/certs`. The
 * server was then recreated with a new certificate and the next connect trusted that one too, with
 * no prompt and no error. Part 4 6.1.3 says the opposite in as many words: "Applications shall
 * never communicate with another application that they do not trust", and "Applications shall rely
 * on lists of Certificates provided by the Administrator to determine trust."
 */
import { BlockList, isIP } from "node:net";
import { readHostEndpoint } from "@libredb/provider-sdk/net";
import type { OpcuaEndpoint } from "./client";
import { OPCUA_HOST_ENDPOINT_SCHEMES, OPCUA_POLICY_NONE } from "./constants";
import { OpcuaConfigError } from "./errors";

/** The loopback networks: the only addresses a password may reach with nothing encrypting it. */
const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addSubnet("::1", 128, "ipv6");

/**
 * An IPv6 address as eight four-digit groups, an IPv4 tail folded into the last two, so two spellings of one address
 * compare equal. The input is an address `isIP` read as family 6.
 */
function expandIPv6(host: string): string {
  let address = host.toLowerCase();
  const ipv4Tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  if (ipv4Tail) {
    const [a, b, c, d] = ipv4Tail.slice(1).map(Number) as [number, number, number, number];
    address = `${address.slice(0, ipv4Tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = address.split("::") as [string, string | undefined];
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const zeros = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill("0");
  return [...left, ...zeros, ...right].map((group) => group.padStart(4, "0")).join(":");
}

/**
 * Whether a host is this machine: an address in the loopback networks, bare or IPv4-mapped, or the exact name
 * `localhost` in any case, and nothing else. Brackets around an IPv6 literal are stripped first. Studio's rule for
 * every engine that carries a secret, of which the package states its own copy, since it imports nothing of Studio's.
 */
function isLoopbackHost(host: string): boolean {
  const address = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (address.toLowerCase() === "localhost") return true;
  const family = isIP(address);
  if (family === 4) return loopback.check(address, "ipv4");
  if (family !== 6) return false;
  const groups = expandIPv6(address).split(":");
  const mapped = groups.slice(0, 5).every((group) => group === "0000") && groups[5] === "ffff";
  if (!mapped) return loopback.check(address, "ipv6");
  const [high, low] = [groups[6] as string, groups[7] as string];
  const octets = [high.slice(0, 2), high.slice(2), low.slice(0, 2), low.slice(2)];
  return loopback.check(octets.map((octet) => Number.parseInt(octet, 16)).join("."), "ipv4");
}

/** The three security modes a connection may ask for. */
export type OpcuaSecurityMode = "None" | "Sign" | "SignAndEncrypt";

/** How the reader proves who they are. */
export type OpcuaIdentityKind = "anonymous" | "username";

/**
 * The endpoint a connection names, parsed from what the reader typed and never from what the server
 * advertises.
 *
 * O-S7 IS A MEASUREMENT, NOT A PRECAUTION. OPC PLC advertises `opc.tcp://<container id>:50000/`,
 * a name that resolves nowhere outside the container, and Milo advertises the client's own host
 * with the server's INTERNAL port. A client that reconnected to an advertised URL would be
 * redirected by the server; measured, this provider's dial makes zero DNS lookups of the
 * advertised host and opens one TCP connection, to the typed one, with a decoy listener never
 * touched. The package's transport dials the host and port read here (transport.ts, `endpointSocketTarget`).
 *
 * ONE READER WITH CORE. The manifest states that `host` holds an endpoint URL (`connection.hostEndpoint`, with
 * `OPCUA_HOST_ENDPOINT_SCHEMES`), and Studio's open check, its SSH tunnel's far end and the tunnel's local rewrite read
 * that URL with the SDK's `readHostEndpoint` over those schemes before the package's open; so the package reads it with
 * the same reader and the same schemes, and a text reads to one host and one port everywhere. The reader refuses
 * a text with any character outside printable ASCII (no surrounding white space is trimmed), another scheme, a
 * credential, a query or a fragment, a host the host rule refuses (a name outside ASCII, a percent escape, a numeric
 * label such as `127.1`) and a port outside 1 to 65,535, each with its own sentence, which quotes nothing of the text;
 * the port is the IANA one, 4840, where the URL names none. The host is in URL form: lower case, an IPv6 literal in
 * brackets. The one refusal of its own is an absent host, which core's host step does not read. Every reader of the
 * host takes this one: the credential rule's loopback check, the transport and the egress service.
 */
export function readEndpointUrl(raw: unknown): {
  host: string;
  port: number;
  path: string;
} {
  if (raw === undefined || raw === null || raw === "")
    throw new OpcuaConfigError("An OPC UA connection needs an endpoint URL.");
  const { host, port, path } = readHostEndpoint(
    raw,
    OPCUA_HOST_ENDPOINT_SCHEMES,
    (message) => new OpcuaConfigError(message),
  );
  return { host, port, path };
}

/**
 * Whether a credential may cross this connection, and the refusal when it may not (O-S3).
 *
 * NONE AUTHENTICATES NOBODY, and measured it is worse than that: with a strict certificate manager
 * a None connect still succeeds, and `checkCertificate` is never called at all, so a certificate
 * pin cannot be enforced on a None channel even in principle. This rule therefore carries the whole
 * weight rather than being a second line of defence.
 *
 * The password itself IS encrypted on a None channel where the server's UserName token declares its
 * own policy: captured on the wire against OPC PLC, 2,428 bytes written, the plaintext absent, the
 * token's `encryptionAlgorithm` `rsa-oaep` and the encrypted password 256 bytes. But stock asyncua
 * declares the UserName token's policy as None, and then nothing encrypts it. So the rule reads the
 * EFFECTIVE policy of each UserName token, which is the token's own or the endpoint's where the token's is null
 * (Part 4 7.41), and refuses where any of them is None.
 *
 * EVERY USERNAME TOKEN, NOT THE FIRST. An endpoint may list several UserName tokens, and the library picks the one it
 * encrypts the password by with its own ranking, not by the order the server lists them in, so the rule cannot know
 * which one will be used: it holds for every one.
 */
export function effectiveTokenPolicies(endpoint: OpcuaEndpoint, kind: OpcuaIdentityKind): readonly string[] {
  if (kind === "anonymous") return [];
  return endpoint.userIdentityTokens
    .filter((token) => token.tokenType === "UserName")
    .map((token) => token.securityPolicyUri ?? endpoint.securityPolicyUri);
}

/** What the password rule reads of a connection. */
interface CredentialChannel {
  readonly host: string;
  readonly tunnelled: boolean;
  readonly mode: OpcuaSecurityMode;
  readonly kind: OpcuaIdentityKind;
}

/**
 * Whether the password rule can refuse this connection at all: a username whose channel does not encrypt (None or
 * Sign), to a host that is not this machine, with no tunnel carrying it. Exempt where the credential does not leave the
 * machine or is carried by a tunnel, the rule every provider with a secret follows.
 */
export function credentialMayCrossUnencrypted(channel: CredentialChannel): boolean {
  if (channel.kind === "anonymous") return false;
  if (channel.tunnelled || isLoopbackHost(channel.host)) return false;
  return channel.mode !== "SignAndEncrypt";
}

/**
 * The refusal for a credential that would cross the network unprotected, or undefined: where the rule can refuse
 * (`credentialMayCrossUnencrypted`) and any UserName token's effective policy is None, or the endpoint lists none. The
 * sentence names the mode in hand: Sign signs the exchange and does not encrypt it.
 */
export function plaintextIdentityRefusal(
  options: CredentialChannel & { readonly effectivePolicies: readonly string[] },
): string | undefined {
  if (!credentialMayCrossUnencrypted(options)) return undefined;
  const tokenProtects =
    options.effectivePolicies.length > 0 && options.effectivePolicies.every((policy) => policy !== OPCUA_POLICY_NONE);
  if (tokenProtects) return undefined;
  const mode =
    options.mode === "Sign"
      ? "the security mode is Sign, which signs the exchange and does not encrypt it,"
      : "the security mode is None,";
  return (
    "This connection would send its password to a host that is not this machine with nothing encrypting it: " +
    `${mode} and a UserName token the server lists declares no policy that encrypts the password. ` +
    "Choose Sign and Encrypt under security, or connect through an SSH tunnel."
  );
}

/**
 * Whether the server presenting `thumbprint` is the one this connection pinned (O-S2).
 *
 * THE HOOK IS REAL AND IT IS THE RIGHT ONE. Measured: `certificateManager.checkCertificate` is
 * called exactly once and BEFORE CreateSession, so a wrong pin refuses with zero
 * CreateSessionRequest on the wire even when the certificate is otherwise trusted. The thumbprint
 * is SHA-256 over the DER as 64 lowercase hex, which is `openssl x509 -fingerprint -sha256` without the
 * colons, and it is readable before any session from `getEndpoints()[i].serverCertificate`.
 *
 * The comparison is case-insensitive on the hex and ignores colons and spaces, because an operator
 * pasting a thumbprint pastes whatever their tool printed.
 */
export function normaliseThumbprint(raw: string): string {
  return raw.trim().toLowerCase().replaceAll(":", "").replaceAll(" ", "");
}

export function pinRefusal(pinned: string | undefined, presented: string | undefined): string | undefined {
  if (pinned === undefined) return undefined;
  const want = normaliseThumbprint(pinned);
  if (!/^[0-9a-f]{64}$/.test(want))
    return "The pinned server certificate is not a SHA-256 thumbprint: it reads as 64 hexadecimal characters, which is what openssl x509 -fingerprint -sha256 prints without the colons.";
  if (presented === undefined)
    return `This connection pins the server certificate ${want}, and the server presented none. A None security mode presents a certificate but authenticates nobody with it, so a pin cannot be checked there.`;
  const got = normaliseThumbprint(presented);
  if (got !== want)
    return `This connection pins the server certificate ${want}, and the server presented ${got}. Nothing was sent to it. If the server's certificate was replaced on purpose, pin the new thumbprint.`;
  return undefined;
}
