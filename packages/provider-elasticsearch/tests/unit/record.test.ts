/**
 * The package's record (`src/index.ts`): the SDK's module check admits it, it serves the overlay's function table, and
 * its one implementation picks the product it speaks for by the engine the open names, once, and refuses an engine the
 * manifest does not declare.
 *
 * The sessions here dial a scripted cluster on a real loopback socket (tests/helpers/scripted-server.ts) through a
 * lookup that answers 127.0.0.1 for every name (tests/helpers/egress.ts), so the request each product's open sends is
 * the one the cluster records. The integration suites drive every call of the record; this file holds only what picks
 * the product.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { LookupFunction } from "node:net";
import {
  type CallContext,
  type ConnectionFieldValues,
  checkProviderModule,
  type OpenContext,
  type OpenPolicy,
} from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY, type ProviderErrorRecord } from "@libredb/provider-sdk/errors";
import manifest from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { SEARCH_FUNCTIONS } from "../../src/overlay";
import { loopbackEgress } from "../helpers/egress";
import { type ScriptedRequest, type ScriptedServer, startScriptedServer } from "../helpers/scripted-server";

type Thrown = Error & { [PROVIDER_ERROR_KEY]?: ProviderErrorRecord };

const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: false,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** Each engine, the SQL endpoint its product's statements are sent to, and its answer to `SELECT 1` (measured). */
const PRODUCTS = [
  {
    engine: "elasticsearch",
    label: "Elasticsearch",
    sqlPath: "/_sql?format=json",
    answer: { columns: [{ name: "1", type: "integer" }], rows: [[1]] },
  },
  {
    engine: "opensearch",
    label: "OpenSearch",
    sqlPath: "/_plugins/_sql",
    answer: { schema: [{ name: "1", type: "integer" }], datarows: [[1]], total: 1, size: 1, status: 200 },
  },
] as const;

let server: ScriptedServer;

beforeAll(async () => {
  server = await startScriptedServer();
});

afterEach(() => {
  server.requests.length = 0;
  server.route = () => ({ status: 404, json: {} });
});

afterAll(async () => {
  await server.close();
});

/** The loopback stand-in's lookup, as the egress service's `lookup` is typed. */
function loopbackLookup(host: string): LookupFunction {
  const lookup = loopbackEgress().source(host);
  if (lookup === null) throw new Error("the loopback egress stand-in answers a lookup for every host");
  return lookup;
}

function callContext(): CallContext {
  return {
    deadline: Date.now() + 30_000,
    signal: new AbortController().signal,
    env: { get: () => undefined },
    socketEgress: { lookup: loopbackLookup },
  };
}

/** The open's context for `engine` against the scripted cluster, with a password made up at run time. */
function openContext(engine: string, connection?: ConnectionFieldValues): OpenContext {
  return {
    ...callContext(),
    engine,
    connectionId: `search-${engine}`,
    connection: connection ?? { host: "127.0.0.1", port: server.port, user: "elastic", password: randomUUID() },
    egress: { blocksPrivateHosts: false, source: "default" },
    trust: { certificates: [] },
    policy: EDITOR,
  };
}

/** The SQL endpoint request a recorded request is, as `path` and query. */
function target(request: ScriptedRequest): string {
  return new URL(request.url).pathname + new URL(request.url).search;
}

describe("the package's record", () => {
  test("passes the SDK's module check and serves the overlay's function table for each engine", () => {
    expect(checkProviderModule(record)).toEqual([]);
    expect(record.manifest).toEqual(manifest);
    for (const engine of ["elasticsearch", "opensearch"] as const) {
      for (const [name, value] of Object.entries(SEARCH_FUNCTIONS[engine])) {
        expect(record.functions?.[engine]?.[name]).toBe(value);
      }
    }
  });

  test.each(PRODUCTS)(
    "the open of $engine probes its product's SQL endpoint, and execute answers over it",
    async ({ engine, sqlPath, answer }) => {
      server.route = () => ({ json: answer });
      const { handle } = await record.impl.open(openContext(engine));
      try {
        const executed = await record.impl.console.execute(
          handle,
          { statement: "SELECT 1", page: { unlimited: true } },
          callContext(),
        );
        const [result] = executed.results;
        expect(result?.columns).toEqual([{ name: "1", type: "integer" }]);
        expect(executed.pageApplied).toBe(false);
      } finally {
        await record.impl.close(handle, callContext());
      }
      expect(server.requests.map((request) => [request.method, target(request)])).toEqual([
        ["POST", sqlPath],
        ["POST", sqlPath],
      ]);
      expect(server.requests.map((request) => (JSON.parse(request.body) as { query: unknown }).query)).toEqual([
        "SELECT 1",
        "SELECT 1",
      ]);
    },
  );

  test("an engine the manifest does not declare is refused as a caller defect, before any request", async () => {
    let thrown: unknown;
    try {
      await record.impl.open(openContext("mysql"));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Thrown).message).toBe('The search record was asked to open the engine "mysql"');
    expect((thrown as Thrown)[PROVIDER_ERROR_KEY]).toBeUndefined();
    expect(server.requests).toEqual([]);
  });

  test.each(PRODUCTS)(
    "a $engine connection that names no host is refused before anything is sent, naming $label",
    async ({ engine, label }) => {
      let thrown: unknown;
      try {
        await record.impl.open(openContext(engine, { port: server.port }));
      } catch (error) {
        thrown = error;
      }
      expect((thrown as Thrown).message).toBe(`${label} requires a host`);
      expect((thrown as Thrown)[PROVIDER_ERROR_KEY]).toEqual({ kind: "config" });
      expect(server.requests).toEqual([]);
    },
  );
});
