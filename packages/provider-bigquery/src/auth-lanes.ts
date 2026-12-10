/**
 * The transport options of every request to a credential endpoint (Google's token endpoint, the metadata server),
 * built in one place so no caller can loosen them: one socket, TLS checked against the origin's host when https, a 101
 * answer refused, the package's failures, and every socket dialled through the lookup the spec's source answers, which
 * is the call's socket egress service.
 *
 * A copy of Studio's lanes (src/lib/db/auth/lanes.ts at 99045ca7a) onto the SDK's text transport. Studio's lanes
 * refused link-local addresses unless the lane was a metadata endpoint; the SDK's transport has no such switch, and the
 * spec's lookup decides every address instead: the call's socket egress service, which refuses link-local and metadata
 * addresses, for the token lane, and the open's metadata egress service, which answers the one declared metadata host
 * with the link-local refusal off, for the metadata lane.
 */
import type { HttpOrigin, LookupSource, TextTransportOptions } from "@libredb/provider-sdk/net";
import { BIGQUERY_FAILURES } from "./transport-failures";

export interface AuthLaneSpec {
  readonly origin: HttpOrigin;
  /** The lookup every socket of the lane dials through: the call's socket egress, or the open's metadata egress. */
  readonly lookup: LookupSource;
  /** Connection headers; none when absent. */
  readonly headers?: Readonly<Record<string, string>>;
}

/** maxSockets 1; TLS checked against origin.host when https, null when http; refusesUpgrade true; the spec's lookup. */
export function authLaneOptions(spec: AuthLaneSpec): TextTransportOptions {
  return {
    origin: spec.origin,
    tls: spec.origin.scheme === "https" ? { rejectUnauthorized: true, identity: spec.origin.host } : null,
    maxSockets: 1,
    lookup: spec.lookup,
    failures: BIGQUERY_FAILURES,
    headers: spec.headers ?? {},
    refusesUpgrade: true,
  };
}
