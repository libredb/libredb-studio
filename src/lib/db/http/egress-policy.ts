/** Optional outbound address policy for HTTP database transports. */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type RequestOptions } from "node:http";
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { PassThrough, Readable } from "node:stream";
import { urlToHttpOptions } from "node:url";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { type TlsConnectOptions, tlsIdentityOptions } from "@libredb/provider-sdk/net";
import { DatabaseConfigError, DatabaseError } from "@/lib/db/errors";
import type { EgressDecision } from "@/lib/db/types";

/**
 * The decision type, re-exported for `src/lib/db/auth`, whose seam guard (AUTH1 in
 * tests/unit/db/auth/seam-guard.test.ts) lets it import `@/lib/db/http/*` but not `@/lib/db/types`.
 */
export type { EgressDecision };

/** The guard's refusal of a non-public destination, worded for any transport the guard serves: it names no protocol. */
export const BLOCKED_HOST = "Invalid host: this database destination is blocked by DB_HTTP_BLOCK_PRIVATE_HOSTS";

/**
 * The loopback networks, read by two rules: the blocked list below, and `plaintextSecretRefusal` in `./endpoint`,
 * which lets a secret travel without TLS only to these addresses.
 */
export const LOOPBACK_NETWORKS: readonly (readonly [network: string, prefix: number, family: "ipv4" | "ipv6"])[] = [
  ["127.0.0.0", 8, "ipv4"],
  ["::1", 128, "ipv6"],
];

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["100:0:0:1::", 64],
  ["2001::", 32],
  ["2001:2::", 48],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
  ["5f00::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  blocked.addSubnet(network, prefix, "ipv6");
for (const [network, prefix, family] of LOOPBACK_NETWORKS) blocked.addSubnet(network, prefix, family);

/**
 * Whether the guard refuses an address of family 4 or 6. An IPv6 address with a zone index is refused whatever its
 * address: the zone makes it link-scoped, and Bun's BlockList ignores the zone, so ::1%lo would pass it there.
 */
function isBlocked(address: string, family: number): boolean {
  if (family === 6 && address.includes("%")) return true;
  return blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * The refusal of a provider asked to build a guarded transport or dial with no egress decision, or of a node transport
 * built without one in its options' `egress`: built outside the provider factory, which hands core's decision to every
 * provider that takes a context (`ProviderBuildContext` in `@/lib/db/types`).
 */
export const EGRESS_DECISION_MISSING =
  "This provider was built without the egress decision Studio takes from DB_HTTP_BLOCK_PRIVATE_HOSTS, so it dials nothing";

/**
 * The decision a provider was built with, for the guard: `egress` itself, or, when the provider was built without one,
 * a `DatabaseConfigError` with `EGRESS_DECISION_MISSING`. A provider calls it when it builds its transport or dial, never
 * at construction, and the shared node transport calls it when it is built (`createNodeTransport` and
 * `createNodeByteTransport` in `./node-transport`); there is no default decision.
 */
export function requireEgressDecision(egress: EgressDecision | undefined): EgressDecision {
  if (egress === undefined) throw new DatabaseConfigError(EGRESS_DECISION_MISSING);
  return egress;
}

/** Block all non-public address forms before a socket can be opened, when `egress` blocks private destinations. */
export function assertPublicLiteralHost(host: string, egress: EgressDecision): void {
  if (!egress.blocksPrivateHosts) return;
  const address = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const family = isIP(address);
  if (family !== 0 && isBlocked(address, family)) {
    throw new DatabaseConfigError(BLOCKED_HOST);
  }
}

/** All DNS answers must be safe: a mixed A/AAAA result must not be partially accepted. */
export function assertPublicDnsAnswers(addresses: readonly LookupAddress[]): void {
  if (
    addresses.length === 0 ||
    addresses.some(({ address, family }) => {
      if (family !== 4 && family !== 6) return true;
      if (isIP(address) !== family) return true;
      return isBlocked(address, family);
    })
  )
    throw new DatabaseConfigError(BLOCKED_HOST);
}

/**
 * A lookup that resolves with all: true, runs `check` over every answer, and hands the checked answer to the socket
 * itself, so the address dialled is the address checked and a second lookup cannot rebind it.
 */
function checkedLookup(check: (addresses: readonly LookupAddress[]) => void): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) {
        callback(error, []);
        return;
      }
      try {
        check(addresses);
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      } catch (refusal) {
        callback(refusal as NodeJS.ErrnoException, []);
      }
    });
  };
}

/** The checked DNS answer is returned to the socket itself, preventing a second lookup/rebind. */
export const publicAddressLookup: LookupFunction = checkedLookup(assertPublicDnsAnswers);

/**
 * Disable socket reuse so an earlier unguarded connection cannot bypass lookup, when `egress` blocks private
 * destinations; with an allowing decision the options are empty.
 */
export function guardedNodeOptions(
  hostname: string | null | undefined,
  egress: EgressDecision,
): Pick<RequestOptions, "lookup" | "agent"> {
  if (!egress.blocksPrivateHosts) return {};
  if (!hostname) throw new DatabaseConfigError(BLOCKED_HOST);
  assertPublicLiteralHost(hostname, egress);
  return { lookup: publicAddressLookup, agent: false };
}

export const LINK_LOCAL_HOST =
  "Invalid host: this connection never reaches a link-local address or AWS's IPv6 instance metadata address, whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says";
export const UNUSABLE_ANSWER = "Invalid host: the name did not resolve to a usable IP address";

/**
 * The three sentences of the shared egress refusal. A provider that wraps its own failures passes a DatabaseConfigError
 * whose message is one of these through unchanged, so the user reads the guard's own words. The invalid-flag sentence,
 * `INVALID_EGRESS_SETTING` in `@/lib/db/egress-decision`, is not among them: it is a configuration fault of the server,
 * not a refused destination. Nor is `EGRESS_DECISION_MISSING`: it names a provider built outside the factory, not a
 * refused destination.
 */
export const EGRESS_REFUSAL_SENTENCES: ReadonlySet<string> = new Set([BLOCKED_HOST, LINK_LOCAL_HOST, UNUSABLE_ANSWER]);

/**
 * The addresses a byte transport never reaches, whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says (byte transport design 3.9):
 * IPv4 link-local, where the EC2, Azure and GCP metadata address 169.254.169.254 sits; IPv6 link-local; AWS's IPv6
 * instance metadata address; and 169.254.0.0/16 behind the NAT64 well-known prefix, which BlockList does not map.
 * IPv4-mapped forms need no row: BlockList matches them against the IPv4 subnet. Loopback and private addresses stay
 * reachable, so a local object store works.
 */
export const LINK_LOCAL_NETWORKS: readonly (readonly [network: string, prefix: number, family: "ipv4" | "ipv6"])[] = [
  ["169.254.0.0", 16, "ipv4"],
  ["fe80::", 10, "ipv6"],
  ["fd00:ec2::254", 128, "ipv6"],
  ["64:ff9b::a9fe:0", 112, "ipv6"],
];

const linkLocal = new BlockList();
for (const [network, prefix, family] of LINK_LOCAL_NETWORKS) linkLocal.addSubnet(network, prefix, family);

/**
 * Whether an address of family 4 or 6 is in LINK_LOCAL_NETWORKS or is an IPv6 address with a zone index. A zone is
 * refused whatever its address, because the runtimes disagree on it: Node's BlockList matches fe80::1%eth0 against
 * fe80::/10 and Bun's does not, and an address an object store is reached at never needs one.
 */
function isLinkLocal(address: string, family: number): boolean {
  if (family === 6 && address.includes("%")) return true;
  return linkLocal.check(address, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Whether `host` is an IP literal inside LINK_LOCAL_NETWORKS (brackets stripped, IPv4-mapped forms included) or an
 * IPv6 literal with a zone index; a name is not. Exported for the tunnel decision (`decideTunnel` in
 * ../tunnel-decision), which holds a tunnel's far end to this rule and raises the refusal itself.
 */
export function isLinkLocalLiteral(host: string): boolean {
  const address = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  const family = isIP(address);
  return family !== 0 && isLinkLocal(address, family);
}

/**
 * Refuses an IP literal inside LINK_LOCAL_NETWORKS (brackets stripped, IPv4-mapped forms included) and any IPv6
 * literal with a zone index, as `isLinkLocalLiteral` judges it; a name passes.
 */
export function assertNotLinkLocalLiteral(host: string): void {
  if (isLinkLocalLiteral(host)) throw new DatabaseConfigError(LINK_LOCAL_HOST);
}

/** Refuses an answer set holding any such address or a zoned IPv6 address, or holding no usable address. */
export function assertNoLinkLocalDnsAnswer(addresses: readonly LookupAddress[]): void {
  if (
    addresses.length === 0 ||
    addresses.some(({ address, family }) => (family !== 4 && family !== 6) || isIP(address) !== family)
  ) {
    throw new DatabaseConfigError(UNUSABLE_ANSWER);
  }
  if (addresses.some(({ address, family }) => isLinkLocal(address, family))) {
    throw new DatabaseConfigError(LINK_LOCAL_HOST);
  }
}

/** Resolves and pins the answer as publicAddressLookup does, refusing link-local and metadata answers instead. */
export const linkLocalRefusingLookup: LookupFunction = checkedLookup(assertNoLinkLocalDnsAnswer);

/**
 * The byte transport's lookup with DB_HTTP_BLOCK_PRIVATE_HOSTS on: both checks on every answer, the guard's first, so
 * its sentence wins where both refuse, a zoned address such as fe80::1%lo included.
 */
export const guardedLinkLocalRefusingLookup: LookupFunction = checkedLookup((addresses) => {
  assertPublicDnsAnswers(addresses);
  assertNoLinkLocalDnsAnswer(addresses);
});

/**
 * The egress rule for one socket dial to `host`, which may be an IPv6 literal with or without its brackets. `egress` is
 * the decision the dialling provider was built with; the rule reads no setting. The literal checks run first, because
 * an IP literal never reaches a lookup: with a decision that blocks private destinations the guard's, which also
 * refuses an empty host, and then with `refusesLinkLocal` the link-local check whatever the decision says, so the
 * guard's sentence wins where both refuse. The answer is the lookup the socket dials through, which checks the address
 * it dials and hands that address to the socket: both checks with a blocking decision and `refusesLinkLocal`, the
 * link-local one alone with an allowing decision, the guard's alone without `refusesLinkLocal`, and undefined, the
 * runtime's own lookup, with neither.
 */
export function socketEgress(
  host: string,
  rules: { readonly refusesLinkLocal: boolean },
  egress: EgressDecision,
): LookupFunction | undefined {
  if (rules.refusesLinkLocal) return linkLocalRefusingSocketEgress(host, egress);
  return guardedNodeOptions(host, egress).lookup;
}

/**
 * `socketEgress` with `refusesLinkLocal` on, which always answers a lookup: both checks with a blocking decision, the
 * link-local one alone with an allowing decision.
 */
export function linkLocalRefusingSocketEgress(host: string, egress: EgressDecision): LookupFunction {
  const { lookup: guardLookup } = guardedNodeOptions(host, egress);
  assertNotLinkLocalLiteral(host);
  return guardLookup === undefined ? linkLocalRefusingLookup : guardedLinkLocalRefusingLookup;
}

/**
 * A body the server named gzip, deflate or br that did not decode. zlib's reason and code are in the message and its
 * error is the cause, so a caller that reports only a code still finds one; the error carries no zlib code of its own,
 * because `Readable.toWeb` replaces an error with a zlib code by a TypeError with an empty message.
 */
class AnswerDecodingError extends DatabaseError {
  constructor(encoding: string, failure: Error & { readonly code?: string }) {
    super(`The server's ${encoding} answer could not be decoded: ${failure.message} (${failure.code})`);
    this.cause = failure;
    this.name = "AnswerDecodingError";
    Object.setPrototypeOf(this, AnswerDecodingError.prototype);
  }
}

/**
 * A 101 that switched the connection to another protocol, which no HTTP database transport reads. Not a
 * DatabaseConfigError, so each caller wraps it as its own network failure.
 */
class SwitchedProtocolsError extends DatabaseError {
  constructor() {
    super("The server switched the connection to another protocol instead of answering, so no answer was read");
    this.name = "SwitchedProtocolsError";
    Object.setPrototypeOf(this, SwitchedProtocolsError.prototype);
  }
}

/** Node's code for a certificate that does not name the host it was checked against. */
const CERTIFICATE_NAME_MISMATCH = "ERR_TLS_CERT_ALTNAME_INVALID";

/**
 * A certificate that does not name the SSH tunnel's far end, the host the connection's record names. The request
 * dialled the tunnel's local forward, so a sentence naming the address dialled would point at the wrong name, and
 * Node's own sentence lists the names the certificate carries, which come from the server. This one names only the
 * host checked. It carries no `code`, so a caller that words a coded failure by its code alone keeps this sentence.
 */
export class TunnelCertificateNameError extends Error {
  constructor(farEnd: string) {
    super(
      `the server's certificate does not name ${farEnd}, the host the SSH tunnel forwards to (${CERTIFICATE_NAME_MISMATCH})`,
    );
    this.name = "TunnelCertificateNameError";
    Object.setPrototypeOf(this, TunnelCertificateNameError.prototype);
  }
}

/**
 * The name half of the TLS options through an SSH tunnel: the SDK's `tlsIdentityOptions` of the far end, whose name
 * check answers a certificate that does not name the far end with TunnelCertificateNameError. Node destroys the socket
 * with whatever error the check returns, so the request fails with it as it would with Node's own.
 */
export function tunnelTlsIdentityOptions(
  farEnd: string,
): Pick<TlsConnectOptions, "servername" | "checkServerIdentity"> {
  const options = tlsIdentityOptions(farEnd);
  return {
    ...options,
    checkServerIdentity: (dialled, certificate) => {
      const failure: (Error & { code?: unknown }) | undefined = options.checkServerIdentity?.(dialled, certificate);
      return failure?.code === CERTIFICATE_NAME_MISMATCH ? new TunnelCertificateNameError(farEnd) : failure;
    },
  };
}

/**
 * The name an https request checks its server's certificate against when it is not the URL's host: through an SSH
 * tunnel the URL names the tunnel's local forward, and `identity` is the tunnel's far end (`tlsIdentityOf` in
 * `./node-transport`).
 */
export interface HttpTransportTls {
  readonly identity: string;
}

/**
 * The restricted mode uses Node's request socket so its DNS lookup can validate and
 * pin the address. Without it, a request with no TLS identity takes the transport's
 * native fetch, including its test injection point and normal local-network behavior,
 * and the native fetch checks the certificate against the URL's host. An https request
 * with a TLS identity (`tls`, null for none) takes Node's request socket on either path,
 * because the native fetch takes no other name to check: it verifies the certificate
 * against the runtime's store, as the native fetch does, and checks that it names the
 * identity rather than the URL's host, failing with TunnelCertificateNameError when it
 * does not. A plain http request carries no certificate, so it takes the path it takes
 * without one. On Node's request socket a 101 that announces
 * an upgrade rejects at once with SwitchedProtocolsError, as the native fetch fails one
 * at once. `egress` is the decision the calling provider was built with, and it decides
 * whether the guard's lookup checks the address the request dials.
 */
export function httpTransportFetch(
  input: string | URL,
  init: RequestInit,
  egress: EgressDecision,
  tls: HttpTransportTls | null,
): Promise<Response> {
  if (!egress.blocksPrivateHosts && tls === null) return globalThis.fetch(input, init);
  const url = new URL(String(input));
  const identity = tls !== null && url.protocol === "https:" ? tls.identity : null;
  if (!egress.blocksPrivateHosts && identity === null) return globalThis.fetch(input, init);

  if (url.protocol !== "http:" && url.protocol !== "https:") throw new DatabaseConfigError(BLOCKED_HOST);
  const target = urlToHttpOptions(url);
  const options: HttpsRequestOptions = {
    ...target,
    ...guardedNodeOptions(target.hostname, egress),
    ...(identity === null ? {} : { rejectUnauthorized: true, ...tunnelTlsIdentityOptions(identity) }),
    method: init.method ?? "GET",
    headers: Object.fromEntries(new Headers(init.headers)),
    signal: init.signal ?? undefined,
  };

  return new Promise<Response>((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(options, (incoming) => {
      try {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
          else if (value !== undefined) headers.set(name, value);
        }
        const encoding = headers.get("content-encoding")?.toLowerCase();
        const createDecoder =
          encoding === "gzip"
            ? createGunzip
            : encoding === "deflate"
              ? createInflate
              : encoding === "br"
                ? createBrotliDecompress
                : undefined;
        if (createDecoder !== undefined) {
          headers.delete("content-encoding");
          headers.delete("content-length");
        }
        const status = incoming.statusCode ?? 0;
        let body: Readable | null = incoming;
        // request.method is Node's own upper-cased value, so the body decision matches its parser's.
        if ([204, 205, 304].includes(status) || request.method === "HEAD") {
          // The answer has no body, so the message is closed here and no decoder is built: a decoder fed
          // no input fails with "unexpected end of file", and with no reader to take that error it would
          // be thrown out of the stream's event handler instead of reaching the caller.
          incoming.destroy();
          body = null;
        } else if (encoding !== undefined && createDecoder !== undefined) {
          const decoder = createDecoder();
          const decoded = new PassThrough();
          incoming.pipe(decoder).pipe(decoded);
          // The decoded stream goes to the reader below in this same turn, so it always has a listener and
          // its failures reach whoever reads the body. A decoding failure reaches it as a named error, a
          // socket failure as itself. A capped reader may cancel it: tear down the decoder and the source
          // socket too.
          decoder.on("error", (failure) => decoded.destroy(new AnswerDecodingError(encoding, failure)));
          incoming.on("error", (error) => decoded.destroy(error));
          decoded.on("close", () => {
            decoder.destroy();
            incoming.destroy();
          });
          body = decoded;
        }
        resolve(
          new Response(body === null ? null : (Readable.toWeb(body) as unknown as ReadableStream<Uint8Array>), {
            status,
            statusText: incoming.statusMessage,
            headers,
          }),
        );
      } catch (error) {
        incoming.destroy();
        reject(error);
      }
    });
    request.on("error", reject);
    // node:http hands a 101 that announces an upgrade (Connection: upgrade and an Upgrade header) to this event, never
    // to the response callback, and without a listener it emits no error either, so the promise would never settle.
    // The switched socket is no longer the request's, so it is destroyed here.
    request.on("upgrade", (_answer, socket) => {
      socket.destroy();
      reject(new SwitchedProtocolsError());
    });
    // Every current HTTP database transport sends only a string body, if any.
    if (init.body !== undefined && init.body !== null && typeof init.body !== "string") {
      request.destroy();
      reject(new TypeError("HTTP database request body must be a string"));
      return;
    }
    request.end(init.body ?? undefined);
  });
}
