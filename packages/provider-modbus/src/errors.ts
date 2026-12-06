/**
 * The Modbus provider's failures, each a class of the contract kind it is raised to Studio as, and the boundary every
 * refusal of the package's modules leaves through.
 *
 * WHY THE KIND IS CHOSEN BY SCOPE, NOT BY TYPE. What a reader does next is the test: a fault in the read request is
 * fixed in the console text (`query`); a fault in the register map, or a value that will not decode as the map declares
 * it, is fixed in the map (`config`), and an unparseable map fails every surface alike, the open's included, so it is a
 * connection whose configuration is wrong; a socket that errors, closes or carries an unreadable frame has ended the
 * connection (`connection`); a device's silence is `timeout`; and Studio's own refusals before a byte is sent are
 * `refused-before-send` with outcome not-sent. The legacy provider made the same split with Studio's classes, measured
 * when a user's own bad request was answered as Studio's internal error.
 *
 * WHY IT IS SELECTIVE. `ModbusValveDefect` fires on bytes this package built, so it is our defect and not the user's,
 * and it rises as itself; so does a `TypeError` from a programming mistake, and so does a refusal of the egress
 * service, which is Studio's own answer and never the device's. Everything converted would be as wrong as nothing.
 *
 * The record turns each package error into the SDK's `providerError` of its kind at the contract's edge (`toThrown`),
 * so every module reads as the legacy provider's did; the words are the module's own, the legacy sentences unchanged.
 */
import { type ProviderErrorKind, providerError } from "@libredb/provider-sdk/errors";
import { ModbusRequestError } from "./pdu";
import { ModbusMapError } from "./register-map";
import { ModbusTimeout } from "./session";
import { ModbusDecodeError } from "./values";

/** The contract kinds the package raises. */
export type ModbusErrorKind = Extract<
  ProviderErrorKind,
  | "config"
  | "query"
  | "connection"
  | "timeout"
  | "refused-before-send"
  | "row-budget-refusal"
  | "byte-budget-refusal"
  | "time-budget-refusal"
>;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class ModbusError extends Error {
  constructor(
    message: string,
    readonly kind: ModbusErrorKind,
  ) {
    super(message);
    this.name = "ModbusError";
  }
}

/** A configuration the package refuses, the register map's faults among them: the contract's `config` kind. */
export class ModbusConfigError extends ModbusError {
  constructor(message: string) {
    super(message, "config");
    this.name = "ModbusConfigError";
  }
}

/** A refusal of one read: a request the console text must change, or a device's answer to it. */
export class ModbusQueryError extends ModbusError {
  constructor(message: string) {
    super(message, "query");
    this.name = "ModbusQueryError";
  }
}

/** A connection that could not be made or has ended, naming the device it was made to. */
export class ModbusConnectionError extends ModbusError {
  constructor(
    message: string,
    readonly host: string,
    readonly port: number,
  ) {
    super(message, "connection");
    this.name = "ModbusConnectionError";
  }
}

/** A device that did not answer a request in time: the contract's `timeout` kind. */
export class ModbusSilenceError extends ModbusError {
  constructor(message: string) {
    super(message, "timeout");
    this.name = "ModbusSilenceError";
  }
}

/** A refusal Studio makes before anything is sent: `refused-before-send`, thrown with outcome not-sent. */
export class ModbusRefusal extends ModbusError {
  constructor(message: string) {
    super(message, "refused-before-send");
    this.name = "ModbusRefusal";
  }
}

/** An agent read refused past one of its budgets rather than answered in part. */
export class ModbusBudgetRefusal extends ModbusError {
  constructor(message: string, kind: Extract<ModbusErrorKind, `${string}-budget-refusal`>) {
    super(message, kind);
    this.name = "ModbusBudgetRefusal";
  }
}

/**
 * The boundary: a refusal of a package module as the package error of its scope, a package error as itself, and
 * anything else, the valve's defect and the egress service's refusal among them, as itself.
 */
export function atBoundary(error: unknown): unknown {
  if (error instanceof ModbusError) return error;
  // The map is a document the user wrote and edits in the connection, so a fault in it is a configuration fault.
  if (error instanceof ModbusMapError) return new ModbusConfigError(error.message);
  // The read request is text the user wrote in the console, which is a different box from the map and therefore a
  // different kind: telling someone to fix their map when the fault is in their request sends them to the one thing
  // that is already right.
  if (error instanceof ModbusRequestError) return new ModbusQueryError(error.message);
  // Every sentence a decode fault carries compares what the map DECLARES with what the device sent, so the thing to
  // change is the declaration.
  if (error instanceof ModbusDecodeError) return new ModbusConfigError(error.message);
  if (error instanceof ModbusTimeout) return new ModbusSilenceError(error.message);
  return error;
}

/**
 * A failure as the record throws it: a package failure (after `atBoundary`) as `providerError`'s value of its kind and
 * words, outcome not-sent for a refusal before anything was sent, carrying the package error as its `cause` (installed
 * as the `Error` constructor's `cause` option installs it: writable, configurable and not enumerable, since
 * `providerError`'s details hold no cause), and anything else as itself.
 */
export function toThrown(error: unknown): unknown {
  const failure = atBoundary(error);
  if (!(failure instanceof ModbusError)) return failure;
  const thrown = providerError(failure.kind, {
    message: failure.message,
    ...(failure.kind === "refused-before-send" ? { outcome: "not-sent" as const } : {}),
  });
  Object.defineProperty(thrown, "cause", { value: failure, writable: true, enumerable: false, configurable: true });
  return thrown;
}
