/**
 * The failure factory the session's byte transport is built with: the SDK's byte transport builds every refusal and
 * every failure through it, so each is born as this package's class and nothing is translated in a catch.
 *
 * A refused option or request is a `DatabaseConfigError`, and a request that did not complete a `TransportError`
 * carrying the SDK's kind, sentence and detail, which the error mapping (`errors.ts`) words in S3's sentences by its
 * kind and the names of the request it came from. `TransportError` is no `S3Failure`: it never leaves the package
 * unworded, but for an abort neither a cancel nor a closed session explains, which `errors.ts` passes on as a defect.
 *
 * The byte transport reports no `unreachable` failure (it is built without `reportsUnreachable`, so a deadline while a
 * socket connects is a `timeout`); the factory still states one, since the SDK takes no factory without all three
 * members, in the sentence Studio's own transport writes.
 */
import type {
  RedirectDetail,
  TransportFailureDetail,
  TransportFailureKind,
  TransportFailures,
} from "@libredb/provider-sdk/net";
import { DatabaseConfigError } from "./kinds";

/** A request that did not complete. Its message never carries a header, a key, a URL query string or a body. */
export class TransportError extends Error {
  /** True only with kind "network": the answer had begun and its body had not ended when the request failed. */
  readonly truncated: boolean;
  /** On kind "redirect": the refused status and the selected headers; an own property only then. */
  declare readonly redirect?: RedirectDetail;

  constructor(
    readonly kind: TransportFailureKind,
    message: string,
    options?: { readonly truncated?: boolean; readonly redirect?: RedirectDetail },
  ) {
    super(message);
    this.truncated = options?.truncated ?? false;
    if (options?.redirect !== undefined) this.redirect = options.redirect;
    this.name = "TransportError";
  }
}

/** A wait as Studio's sentences word it: tenths of a second below ten seconds, whole seconds from there. */
function waitedSeconds(ms: number): string {
  const seconds = ms < 9_950 ? Math.max(0.1, Math.round(ms / 100) / 10) : Math.round(ms / 1000);
  return seconds === 1 ? "1 second" : `${seconds} seconds`;
}

export const S3_FAILURES: TransportFailures = Object.freeze({
  refusal: (message: string) => new DatabaseConfigError(message),
  failure: (kind: TransportFailureKind, message: string, detail?: TransportFailureDetail) =>
    new TransportError(kind, message, {
      ...(detail?.truncated === undefined ? {} : { truncated: detail.truncated }),
      ...(detail?.redirect === undefined ? {} : { redirect: detail.redirect }),
    }),
  unreachable: (endpoint: string, waitedMs: number) =>
    new TransportError(
      "unreachable",
      `No answer from ${endpoint} after ${waitedSeconds(waitedMs)}: check the address, the port and the network path.`,
    ),
});
