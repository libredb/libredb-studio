/**
 * Core's HTTP modules stand on the SDK's request (`@libredb/provider-sdk/net`) rather than on a copy of it: what they
 * re-export is the SDK's own function, so a legacy provider and a provider package dial under one implementation.
 *
 * The SDK's factory kit, the pieces core's byte transport is built from, holds nothing core does not import, so it
 * cannot grow ahead of a consumer; and a failure of core's transport, built through core's failure factory, is the
 * TransportError it was before the SDK built it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import ts from "typescript";
import * as net from "@libredb/provider-sdk/net";
import * as fetchFailure from "@/lib/db/http/fetch-failure";
import { endpointUrl, httpOrigin } from "@/lib/db/http/endpoint";
import * as nodeTransport from "@/lib/db/http/node-transport";
import { ALLOWS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const KIT_FILE = path.join(ROOT, "packages/provider-sdk/src/net/kit.ts");
const NODE_TRANSPORT_FILE = path.join(ROOT, "src/lib/db/http/node-transport.ts");

/** Every name `file` exports, types included, read with the TypeScript compiler. */
function exportedNames(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement) || statement.exportClause === undefined) continue;
    if (!ts.isNamedExports(statement.exportClause)) continue;
    for (const element of statement.exportClause.elements) names.push(element.name.text);
  }
  return names.sort();
}

/** Every name `file` imports from `specifier`, types included. */
function importedNames(file: string, specifier: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== specifier) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) names.push((element.propertyName ?? element.name).text);
  }
  return names.sort();
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))));
});

describe("core's HTTP modules and the SDK's request", () => {
  test("core's fetch failure wording, TLS failure code test, idle socket bound, TLS connect options and TLS identity options are the SDK's, by identity", () => {
    expect(fetchFailure.describeFetchFailure).toBe(net.describeFetchFailure);
    expect(fetchFailure.networkFailureKind).toBe(net.networkFailureKind);
    expect(nodeTransport.isTlsFailureCode).toBe(net.isTlsFailureCode);
    expect(nodeTransport.IDLE_SOCKET_MS).toBe(net.IDLE_SOCKET_MS);
    expect(nodeTransport.nodeTlsConnectOptions).toBe(net.tlsConnectOptions);
    expect(nodeTransport.nodeTlsIdentityOptions).toBe(net.tlsIdentityOptions);
  });

  test("every name of the SDK's factory kit is imported by core's node transport", () => {
    const kit = exportedNames(KIT_FILE);
    expect(kit.length).toBeGreaterThan(0);
    const imported = importedNames(NODE_TRANSPORT_FILE, "@libredb/provider-sdk/net");
    expect(kit.filter((name) => !imported.includes(name))).toEqual([]);
  });

  test("a failed request of core's transport is a TransportError with the own keys it had before the SDK built it", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end("x".repeat(100));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const origin = httpOrigin("http", "127.0.0.1", (server.address() as AddressInfo).port, ALLOWS_PRIVATE_HOSTS);
    const transport = nodeTransport.createNodeTransport({
      origin,
      tls: null,
      maxSockets: 1,
      egress: ALLOWS_PRIVATE_HOSTS,
      headers: {},
    });
    let failure: unknown;
    try {
      await transport.request({
        method: "GET",
        url: endpointUrl(origin, "/"),
        signal: AbortSignal.timeout(5000),
        maxResponseBytes: 10,
      });
    } catch (error) {
      failure = error;
    } finally {
      transport.close();
    }
    expect(failure).toBeInstanceOf(nodeTransport.TransportError);
    expect({ kind: (failure as nodeTransport.TransportError).kind, keys: Object.keys(failure as object) }).toEqual({
      kind: "too-large",
      keys: ["provider", "code", "query", "name", "host", "port", "kind", "truncated"],
    });
  });
});
