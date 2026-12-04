/**
 * Core's HTTP modules stand on the SDK's request (`@libredb/provider-sdk/net`) rather than on a copy of it: what they
 * re-export is the SDK's own function, so a legacy provider and a provider package dial under one implementation.
 *
 * The SDK's kit, the two names core's node transport binds beside the SDK's transports, holds nothing core does not
 * import, so it cannot grow ahead of a consumer. Core's byte transport is the SDK's `createByteTransport` bound to
 * core's lookup source and failure factory, as its text transport is the SDK's `createTextTransport`; and a failure of
 * either, built through core's failure factory, is the TransportError it was before the SDK built it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import ts from "typescript";
import * as net from "@libredb/provider-sdk/net";
import { DatabaseConfigError } from "@/lib/db/errors";
import * as fetchFailure from "@/lib/db/http/fetch-failure";
import { endpointUrl, httpOrigin } from "@/lib/db/http/endpoint";
import * as nodeTransport from "@/lib/db/http/node-transport";
import { ALLOWS_PRIVATE_HOSTS } from "../../../helpers/egress-decisions";

/** The own keys every TransportError of core's carries, measured before the SDK built the byte transport. */
const TRANSPORT_ERROR_KEYS = ["provider", "code", "query", "name", "host", "port", "kind", "truncated"];

/** What `pending` rejected with, awaited plainly. */
async function rejection(pending: Promise<unknown>): Promise<unknown> {
  try {
    await pending;
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

/** What `run` threw, or a failure of this test when it threw nothing. */
function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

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

  test("every name of the SDK's kit is imported by core's node transport", () => {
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
      keys: TRANSPORT_ERROR_KEYS,
    });
  });

  test("the node byte transport is the SDK's, bound to core's lookup", () => {
    const imported = importedNames(NODE_TRANSPORT_FILE, "@libredb/provider-sdk/net");
    expect(imported).toContain("createByteTransport");
    // Of the kit, core imports only what it binds beside the transports: the opt-in check and the header selection.
    const kit = exportedNames(KIT_FILE);
    expect(imported.filter((name) => kit.includes(name))).toEqual(["optedIn", "selectedHeaders"]);
    expect(nodeTransport.selectedHeaders).toBe(net.selectedHeaders);
    // Core's lookup refuses a link-local literal whatever the decision says, before any socket.
    const linkLocal = thrown(() =>
      nodeTransport.createNodeByteTransport({
        origin: httpOrigin("http", "169.254.169.254", 80, ALLOWS_PRIVATE_HOSTS),
        tls: null,
        maxSockets: 1,
        egress: ALLOWS_PRIVATE_HOSTS,
        headers: {},
      }),
    );
    expect(linkLocal).toBeInstanceOf(DatabaseConfigError);
    // The refusals of a build keep core's order: a refused selection is reported before a refused socket bound and
    // before a missing egress decision, so the SDK reading the failure factory first changes nothing core's callers see.
    const order = thrown(() =>
      nodeTransport.createNodeByteTransport({
        origin: httpOrigin("http", "db.example.com", 80, ALLOWS_PRIVATE_HOSTS),
        tls: null,
        maxSockets: 0,
        headers: {},
        responseHeaders: { names: ["location"] },
      } as unknown as nodeTransport.NodeByteTransportOptions),
    );
    expect({ core: order instanceof DatabaseConfigError, message: (order as Error).message }).toEqual({
      core: true,
      message: "Invalid responseHeaders: location and set-cookie are never returned",
    });
  });

  test("a failed request of core's byte transport is a TransportError with the own keys it had before the SDK built it", async () => {
    const server = createServer((request, response) => {
      if (request.url === "/moved") {
        response.writeHead(301, { location: "http://127.0.0.1:1/elsewhere", "x-amz-bucket-region": "eu-west-1" });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end("x".repeat(100));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const origin = httpOrigin("http", "127.0.0.1", (server.address() as AddressInfo).port, ALLOWS_PRIVATE_HOSTS);
    const transport = nodeTransport.createNodeByteTransport({
      origin,
      tls: null,
      maxSockets: 1,
      egress: ALLOWS_PRIVATE_HOSTS,
      headers: {},
      responseHeaders: { names: ["x-amz-bucket-region"] },
    });
    const request = (path: string) => ({
      method: "GET" as const,
      target: { path, query: "" },
      signal: AbortSignal.timeout(5000),
      maxResponseBytes: 10,
    });
    try {
      const tooLarge = await rejection(transport.request(request("/big")));
      const moved = await rejection(transport.request(request("/moved")));
      expect([tooLarge, moved].map((failure) => failure instanceof nodeTransport.TransportError)).toEqual([true, true]);
      expect({ kind: (tooLarge as nodeTransport.TransportError).kind, keys: Object.keys(tooLarge as object) }).toEqual({
        kind: "too-large",
        keys: TRANSPORT_ERROR_KEYS,
      });
      expect({
        kind: (moved as nodeTransport.TransportError).kind,
        keys: Object.keys(moved as object),
        redirect: (moved as nodeTransport.TransportError).redirect,
      }).toEqual({
        kind: "redirect",
        keys: [...TRANSPORT_ERROR_KEYS, "redirect"],
        redirect: { status: 301, headers: [["x-amz-bucket-region", "eu-west-1"]], headersTruncated: false },
      });
      const refused = await rejection(
        transport.request({ ...request("/big"), method: "PUT" } as unknown as Parameters<typeof transport.request>[0]),
      );
      expect({ core: refused instanceof DatabaseConfigError, message: (refused as Error).message }).toEqual({
        core: true,
        message: "Invalid method: this transport sends GET and HEAD only",
      });
    } finally {
      transport.close();
    }
  });
});
