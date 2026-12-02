/**
 * One connection attempt per case, as both runtimes run it: under Bun inside the package's
 * tests/unit/tls-handshake.test.ts, and under Node in a child that runs a bundle of this module, so both run the same
 * code against the same listeners. A provider case takes a connection as the dialog or a seed writes it, its `ssl`
 * panel as the open context's TLS settings and its far end as the context's tunnel, through
 * `buildMilvusConnectionOptions`, `createGrpcMilvusClient` over the real transport, one GetVersion, and
 * `toProviderError`; a control case is @grpc/grpc-js as it comes, with no override and no `dns:` scheme, which shows
 * what the provider's rules prevent. Every provider case dials through an egress service that hands each host to the
 * runtime's own resolver, as Studio's service does for an address its rule admits.
 */
import { lookup as runtimeLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import * as grpc from "@grpc/grpc-js";
import type { MethodDefinition } from "@grpc/proto-loader";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import { buildMilvusConnectionOptions, milvusErrorConnection } from "../../src/connection-options";
import { toProviderError } from "../../src/error-table";
import { allowlistedService, createGrpcMilvusClient } from "../../src/grpc-client";

/** What a case's connection holds that is no connection field the open context carries. */
const NOT_FIELDS = new Set(["ssl", "id", "name", "type", "createdAt", "sshTunnel"]);

/** An egress service that admits every host and resolves it with the runtime's own resolver. */
const ADMITTING: SocketEgress = { lookup: () => runtimeLookup as LookupFunction };

export type HandshakeCase =
  | {
      readonly name: string;
      readonly via: "provider";
      readonly connection: Record<string, unknown>;
      /** The open context's tunnel far end, kept apart from the connection's fields. */
      readonly farEnd?: { readonly host: string; readonly port: number };
      readonly timeoutMs: number;
    }
  | {
      readonly name: string;
      readonly via: "control";
      readonly target: string;
      readonly ca?: string;
      readonly timeoutMs: number;
    };

export type HandshakeOutcome =
  | { readonly name: string; readonly outcome: "connected" }
  | { readonly name: string; readonly outcome: "refused"; readonly errorClass: string; readonly message: string }
  | {
      readonly name: string;
      readonly outcome: "failed";
      readonly category?: string;
      readonly tlsFailure?: string;
      readonly errorClass?: string;
      readonly message?: string;
      readonly raw?: string;
    };

async function control(item: Extract<HandshakeCase, { via: "control" }>): Promise<HandshakeOutcome> {
  const channelCredentials =
    item.ca === undefined ? grpc.credentials.createInsecure() : grpc.credentials.createSsl(Buffer.from(item.ca));
  const client = new grpc.Client(item.target, channelCredentials, { "grpc.service_config_disable_resolution": 1 });
  const method = allowlistedService().GetVersion as MethodDefinition<object, object>;
  const failed = await new Promise<string | undefined>((resolve) => {
    client.makeUnaryRequest(
      method.path,
      method.requestSerialize,
      method.responseDeserialize,
      {},
      new grpc.Metadata(),
      { deadline: Date.now() + item.timeoutMs },
      (error) => resolve(error === null ? undefined : String(error.details)),
    );
  });
  client.close();
  return failed === undefined
    ? { name: item.name, outcome: "connected" }
    : { name: item.name, outcome: "failed", raw: failed };
}

async function provider(item: Extract<HandshakeCase, { via: "provider" }>): Promise<HandshakeOutcome> {
  let options: ReturnType<typeof buildMilvusConnectionOptions>;
  try {
    // The connection's own fields; the panel is the context's TLS settings, and the rest is the dialog's record.
    const fields = Object.fromEntries(Object.entries(item.connection).filter(([key]) => !NOT_FIELDS.has(key)));
    const ssl = item.connection.ssl;
    options = buildMilvusConnectionOptions({
      connection: fields as never,
      ...(ssl === undefined ? {} : { tls: ssl as never }),
      ...(item.farEnd === undefined ? {} : { tunnelFarEnd: item.farEnd }),
      refuseWrites: false,
      executionReadOnly: false,
      socketEgress: ADMITTING,
    });
  } catch (error) {
    const refusal = error as Error;
    return { name: item.name, outcome: "refused", errorClass: refusal.name, message: refusal.message };
  }
  const client = await createGrpcMilvusClient(options);
  try {
    await client.getVersion({
      db: options.database,
      signal: new AbortController().signal,
      deadline: Date.now() + item.timeoutMs,
    });
    return { name: item.name, outcome: "connected" };
  } catch (error) {
    const failure = error as { readonly category?: string; readonly tlsFailure?: string };
    const mapped = toProviderError(error, {
      operation: "connection test",
      write: false,
      connection: milvusErrorConnection(options, item.timeoutMs),
      secretForms: options.secretForms,
    });
    return {
      name: item.name,
      outcome: "failed",
      category: failure.category,
      ...(failure.tlsFailure === undefined ? {} : { tlsFailure: failure.tlsFailure }),
      errorClass: mapped.name,
      message: mapped.message,
    };
  } finally {
    client.close();
  }
}

export async function runHandshakeCases(cases: readonly HandshakeCase[]): Promise<HandshakeOutcome[]> {
  const outcomes: HandshakeOutcome[] = [];
  for (const item of cases) {
    // oxlint-disable-next-line no-await-in-loop -- one connection at a time, so each listener's count is its case's alone.
    outcomes.push(item.via === "control" ? await control(item) : await provider(item));
  }
  return outcomes;
}
