/**
 * The open context's facts the package's connection options read (`SparkConnectionInput`), built from one object in
 * the shape the legacy tests wrote a connection in, so each moved test keeps its cases as written: the key `ssl`
 * becomes the context's TLS settings (`ctx.tls`), the key `tunnelFarEnd` the far end of the tunnel Studio opened
 * (`ctx.tunnelFarEnd`), `id` the connection's id (`ctx.connectionId`), and every other key a connection field
 * (`ctx.connection`). The statement timeout is 5 s and the call's egress service admits every host and answers the
 * runtime's own resolver, unless the caller states either; `socketEgress: undefined` states a context without one.
 */
import type { ConnectionFieldValues, SocketEgress, TlsSettings, TunnelFarEnd } from "@libredb/provider-sdk/calls";
import type { SparkConnectionInput } from "../../src/connection-options";
import { passThroughEgress } from "./egress";

export interface SparkInputOptions {
  readonly statementTimeoutMs?: number;
  readonly socketEgress?: SocketEgress | undefined;
}

export function sparkInput(config: Record<string, unknown>, options: SparkInputOptions = {}): SparkConnectionInput {
  const { ssl, tunnelFarEnd, id, ...connection } = config;
  return {
    connection: connection as ConnectionFieldValues,
    ...(ssl === undefined ? {} : { tls: ssl as TlsSettings }),
    ...(tunnelFarEnd === undefined ? {} : { tunnelFarEnd: tunnelFarEnd as TunnelFarEnd }),
    connectionId: typeof id === "string" ? id : "c",
    statementTimeoutMs: options.statementTimeoutMs ?? 5_000,
    socketEgress: "socketEgress" in options ? options.socketEgress : passThroughEgress(),
  };
}
