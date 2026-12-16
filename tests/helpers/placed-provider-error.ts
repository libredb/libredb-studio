/**
 * A provider package's `query` error that states where the fault lies in the statement it was sent. `providerError` of
 * SDK 0.5.0 refuses a position, so it is put on the error as the SDK of libredb/libredb-studio-plugins#89 puts it: an
 * own property under its registered key, beside the record, not enumerable and not writable.
 */
import { providerError } from "@libredb/provider-sdk/errors";

export function placedProviderError(details: { message: string; sqlState?: string; position: number }): Error {
  const { position, ...stated } = details;
  const key = Symbol.for("libredb.provider-error-position");
  return Object.defineProperty(providerError("query", stated), key, { value: position });
}
