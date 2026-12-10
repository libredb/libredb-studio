/**
 * The TLS options of a connection under node:tls's own names, for an HTTPS Agent or a plain `tls.connect` alike.
 */
import { isIP } from "node:net";
import { type ConnectionOptions, checkServerIdentity, type PeerCertificate } from "node:tls";

/**
 * The TLS a connection states: whether the server's certificate is verified, the trust and the client pair, and the
 * identity the certificate is checked against. Stated, never defaulted: a transport refuses material whose
 * `rejectUnauthorized` is not a boolean or whose `identity` is not a non-empty string. Studio maps its SSL / TLS
 * panel's modes onto this itself; that mapping is not the SDK's, so a provider states its own verification.
 */
export interface TlsMaterial {
  readonly rejectUnauthorized: boolean;
  readonly ca?: Buffer;
  readonly cert?: Buffer;
  readonly key?: Buffer;
  /** The connection's host, or TUNNEL_FAR_END's host through an SSH tunnel; an IPv6 literal without its brackets. */
  readonly identity: string;
}

/** The TLS options a socket dial takes: the subset of node:tls's own that both `tls.connect` and the HTTPS Agent read. */
export type TlsConnectOptions = Pick<
  ConnectionOptions,
  "rejectUnauthorized" | "ca" | "cert" | "key" | "servername" | "checkServerIdentity"
>;

/**
 * The name half of the TLS options, for a driver that takes its own trust and client pair and needs only the name
 * added. The server name is `identity` when it is a DNS name; for an IP literal none is sent. Every certificate is
 * checked against `identity`, which through an SSH tunnel is the far end, never the local forward the socket dials; for
 * an IP identity Node's own check reads the certificate's IP SAN.
 */
export function tlsIdentityOptions(identity: string): Pick<TlsConnectOptions, "servername" | "checkServerIdentity"> {
  return {
    ...(isIP(identity) === 0 ? { servername: identity } : {}),
    checkServerIdentity: (_dialled: string, certificate: PeerCertificate) => checkServerIdentity(identity, certificate),
  };
}

/**
 * The TLS options of `tls` under node:tls's own names, for `tls.connect` or an HTTPS Agent alike: its verification,
 * trust and client pair, and `tlsIdentityOptions` of its identity.
 */
export function tlsConnectOptions(tls: TlsMaterial): TlsConnectOptions {
  return {
    rejectUnauthorized: tls.rejectUnauthorized,
    ...(tls.ca === undefined ? {} : { ca: tls.ca }),
    ...(tls.cert === undefined ? {} : { cert: tls.cert }),
    ...(tls.key === undefined ? {} : { key: tls.key }),
    ...tlsIdentityOptions(tls.identity),
  };
}
