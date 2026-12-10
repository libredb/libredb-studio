import type { ProviderExecutionContext } from "@/lib/db/types";
import { DatabaseConfigError } from "./errors";
import type { EngineConnection } from "./server-catalog";

/**
 * Whether `value` is plain data, as parsed JSON is: its prototype is `Object.prototype` or null, and every own property,
 * string or symbol keyed, is an enumerable data property. A copy of an object (an object spread or rest) loses a field
 * defined on the prototype or as not enumerable, and reads an own getter once into a plain value; only for plain data
 * does the copy answer every field exactly as the original does.
 */
export function isPlainData(value: unknown): value is object {
  if (value === null || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Reflect.ownKeys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor && descriptor.enumerable === true;
  });
}

/**
 * Refuse a connection whose `sshTunnel` is present (neither `undefined` nor `null`) when that tunnel, or the record that
 * carries it, is not plain data (`isPlainData`), with a `DatabaseConfigError` that names the field and never its value.
 * A connection without a tunnel passes whatever its shape.
 *
 * WHY. Core decides every tunnel and opens it from the tunnel's own fields, and the open hands the package a copy of the
 * record with the tunnel's local endpoint in it. A copy of anything but plain data can answer differently from the
 * record core read (a field defined on the prototype or as not enumerable is lost), so such a record is refused rather
 * than opened as a different connection with no error.
 *
 * WHERE IT RUNS. First in core's decision about the tunnel (`decideTunnel` in `./tunnel-decision`), and through
 * `assertConnectionIsPlainData` in the open check.
 */
export function assertTunnelRecordIsPlainData(connection: EngineConnection): void {
  const tunnel: unknown = connection.sshTunnel;
  if (tunnel === undefined || tunnel === null) return;
  if (!isPlainData(tunnel)) {
    throw new DatabaseConfigError(
      "The connection's sshTunnel must be a plain object of data fields; no provider was built.",
    );
  }
  if (!isPlainData(connection)) {
    throw new DatabaseConfigError(
      "A connection with an sshTunnel must be a plain object of data fields; no provider was built.",
    );
  }
}

/**
 * Refuse a connection that is not plain data (`isPlainData`), with a `DatabaseConfigError` that names the rule and never
 * a value. A record with a present `sshTunnel` is held to `assertTunnelRecordIsPlainData` first, so its refusal names the
 * tunnel.
 *
 * WHY. Core reads the record before any copy of it is made (`assertReadOnlyHonoured`, `decideTunnel`, the session cache
 * key), and the open copies it. A copy of anything but plain data can answer differently from the record core read: a
 * `readOnly` inherited from a prototype would read true for core and reach the package as undefined.
 *
 * WHERE IT RUNS. In the open check (`assertOpenable`, step 4), in Test Connection's one-shot tunnel scope
 * (`withEngineOneShotTunnel` in ./factory) before the record or a copy reaches its callback, and in the agent session's
 * connection (`agentSessionConnection` in ./factory) ahead of the entry's cache key, so a cached session is never handed
 * to such a record.
 */
export function assertConnectionIsPlainData(connection: EngineConnection): void {
  const tunnel: unknown = connection.sshTunnel;
  if (tunnel !== undefined && tunnel !== null) assertTunnelRecordIsPlainData(connection);
  if (!isPlainData(connection)) {
    throw new DatabaseConfigError("A connection must be a plain object of data fields; no provider was built.");
  }
}

/**
 * Refuse an execution context that is not plain data (`isPlainData`), with a `DatabaseConfigError` that names the
 * context and never a value.
 *
 * WHY. The open hands a package values read from a copy of the caller's execution context, while core reads the
 * caller's own object. A copy of anything but plain data can answer differently from the object core read: a
 * `readOnly` or an `allowExternalFileAccess` defined on the prototype or as not enumerable would be lost with no error.
 * So such a context is refused rather than opened from a different one, as `assertTunnelRecordIsPlainData` refuses such
 * a tunnelled record.
 */
export function assertExecutionContextIsPlainData(execution: ProviderExecutionContext): void {
  if (!isPlainData(execution)) {
    throw new DatabaseConfigError(
      "The execution context must be a plain object of data fields; no provider was built.",
    );
  }
}
