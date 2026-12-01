/**
 * A RabbitMQ connection for unit tests, as an open's context carries it: loopback management port 15672, AMQP port
 * 5672, SSL off, the recommended user. The password is made at run time, so no credential literal sits in the
 * repository.
 */
import type { ConnectionFieldValues, TlsSettings } from "@libredb/provider-sdk/calls";
import type { RabbitMQConnectionInput } from "../../src/connection-options";

/** The test password, made when the module loads. */
export const RABBITMQ_TEST_PASSWORD = crypto.randomUUID();

/** The connection's fields a test may set, and the SSL / TLS panel as `ssl`, which the open's context carries as `tls`. */
export type ConnectionOverrides = { readonly [field: string]: unknown } & { readonly ssl?: TlsSettings };

/** The fields and TLS of a test connection, each override replacing a default; an override of undefined drops it. */
export function rabbitmqConnection(overrides: ConnectionOverrides = {}): RabbitMQConnectionInput {
  const { ssl = { mode: "disable" }, ...fields } = overrides;
  const merged: Record<string, unknown> = {
    host: "127.0.0.1",
    port: 15672,
    user: "studio-reader",
    password: RABBITMQ_TEST_PASSWORD,
    amqpPort: "5672",
    ...fields,
  };
  const connection = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined));
  return { connection: connection as ConnectionFieldValues, tls: ssl };
}
