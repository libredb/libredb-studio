/**
 * The socket egress service a call is given as `ctx.socketEgress` (docs/providers/CONTRACT.md, clauses C-11 and C-109).
 *
 * Studio's host passes it on every call, the open's included, and a package resolves each host it dials through it, so
 * that its socket is handed only an address core's egress rule admits. The SDK applies no rule itself: the service is
 * the host's, and a refusal it raises is core's own, which the package passes on unchanged. A context that carries no
 * service is one another host or a test built, and a package dials nothing under it.
 *
 * A package whose driver takes no `lookup` option calls the function `lookup(host)` returns itself, as a socket would,
 * and hands its driver the checked address it answers in place of the name. It does so only where the driver needs no
 * name for that address; a driver that checks a TLS certificate against the server name needs it.
 *
 * An open's `ctx.metadataEgress`, which only an open whose package declares a metadata endpoint may carry, is the same
 * interface over the one metadata server that endpoint names (`OpenContext.metadataEgress`).
 */
import type { LookupFunction } from "node:net";

/** The host's socket egress service. */
export interface SocketEgress {
  /**
   * The lookup to pass as the `lookup` option of the socket that dials `host`, with `host` exactly as the package will
   * hand it to `net.connect`, `tls.connect` or `dgram`. The lookup checks every DNS answer against core's rule and
   * hands the socket only the checked address.
   *
   * @throws Core's refusal for a literal address the rule refuses, before any socket exists.
   */
  lookup(host: string): LookupFunction;
}
