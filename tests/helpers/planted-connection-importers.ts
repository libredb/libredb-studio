/**
 * The connection importers of a planted package engine, as a package's function table would export them. The planted
 * dialog engine of `withDialogFacts` (./package-catalog) already names `importer` at `connection.import.importer`, so a
 * case exports one of these under `PLANTED_IMPORTER` for it. Each answers the SDK's
 * `connection-import` form, `{ entries, refusals }`, or fails in one stated way.
 *
 * - `answering` answers a fresh copy of the answer it is given, so a case can compare the copy Studio read with it.
 * - `throwing` throws the value it is given, an `Error` or any other value.
 *
 * `counting` (./planted-request-readers) wraps an importer so a case reads every call's `this` and arguments.
 */
import type { ConnectionImportAnswer } from "@libredb/provider-sdk/calls";

/** The name the planted engine's manifest states at its connection import's slot, as `withDialogFacts` states it. */
export const PLANTED_IMPORTER = "importer";

/** An importer that answers a fresh copy of `answer` for every text, whatever its form. */
export function answering(answer: unknown): (text: string) => unknown {
  return () => (typeof answer === "object" && answer !== null ? structuredClone(answer) : answer);
}

/** An importer that answers `entries` and `refusals` of the SDK's form. */
export function importing(
  entries: ConnectionImportAnswer["entries"],
  refusals: ConnectionImportAnswer["refusals"] = [],
): (text: string) => unknown {
  return answering({ entries, refusals });
}

/** An importer that throws `value`. */
export function throwing(value: unknown): () => never {
  return () => {
    throw value;
  };
}
