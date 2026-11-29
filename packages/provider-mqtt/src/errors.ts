/**
 * The MQTT provider's failures, each a class of the contract kind it is raised to Studio as.
 *
 * The package's modules throw these, and the record turns each into the SDK's `providerError` of its kind at the
 * contract's edge, so a module reads as the legacy provider's did: a configuration the session refuses before any
 * socket is a configuration error, and a refusal of the broker's answer or of a packet is a query error. The words are
 * the module's own, the legacy provider's sentences unchanged, and none holds a credential the connection carries.
 */
import type { ProviderErrorKind } from "@libredb/provider-sdk/errors";

/** The contract kinds the package raises. */
export type MqttErrorKind = Extract<ProviderErrorKind, "config" | "query">;

/** A failure of this package, carrying the contract kind Studio answers it as. */
export class MqttError extends Error {
  constructor(
    message: string,
    readonly kind: MqttErrorKind,
  ) {
    super(message);
    this.name = "MqttError";
  }
}

/** A configuration the package refuses before any socket is opened: the contract's `config` kind. */
export class MqttConfigError extends MqttError {
  constructor(message: string) {
    super(message, "config");
    this.name = "MqttConfigError";
  }
}

/** A refusal of a packet, a request or the broker's answer: the contract's `query` kind. */
export class MqttQueryError extends MqttError {
  constructor(message: string) {
    super(message, "query");
    this.name = "MqttQueryError";
  }
}
