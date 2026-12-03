/**
 * `providerConnection` hands a legacy provider a field its engine declares for itself, read from the bundled tables
 * `providerFields` reads, and nothing of the record its engine does not receive (FND-2, docs/SECURITY.md control 3.41).
 *
 * No shipped legacy engine declares a field of its own since NETCONF and OPC UA moved into their provider packages, so
 * the field is planted on Elasticsearch, as a declaration states one: its name appended to the engine's connection fields
 * and declared in its declared fields. The generated module is mocked before anything that reads it is imported, because
 * the connection field tables and the legacy records are composed from it when they load, so this file imports only
 * `bun:test` statically.
 */
import { describe, expect, mock, test } from "bun:test";

const PLANTED_FIELD = "plantedRegion";

const generated = await import("@/lib/db/engine-catalog/connection.generated");
mock.module("@/lib/db/engine-catalog/connection.generated", () => ({
  ...generated,
  BUNDLED_CONNECTION_FIELDS: {
    ...generated.BUNDLED_CONNECTION_FIELDS,
    elasticsearch: [...generated.BUNDLED_CONNECTION_FIELDS.elasticsearch, PLANTED_FIELD],
  },
  BUNDLED_DECLARED_FIELDS: {
    ...generated.BUNDLED_DECLARED_FIELDS,
    elasticsearch: [
      {
        name: PLANTED_FIELD,
        class: "public",
        cacheKey: false,
        resolvable: false,
        fingerprint: false,
        agentIdentity: false,
        dialog: {
          control: { kind: "text", typing: "free", monospace: false, numeric: false },
          save: "typed",
          icon: null,
        },
      },
    ],
  },
}));
const { CONNECTION_FIELDS } = await import("@/lib/db/connection-fields");
const { BUNDLED_DECLARED_FIELDS } = await import("@/lib/db/engine-catalog/connection.generated");
const { providerConnection, providerFields } = await import("@/lib/db/provider-connection");
const { CENSUS_CONNECTION } = await import("../../../helpers/census-connection");
const { legacyEngineIds } = await import("../../../helpers/shipped-engines");
type DatabaseConnection = import("@/lib/db/types").DatabaseConnection;

describe("providerConnection, the connection a provider is built from (FND-2)", () => {
  test("hands a provider only its engine's received fields and core's markers", () => {
    // Beside PostgreSQL, which declares no field of its own, the first legacy engine whose connection fields hold one it
    // declares for itself, read at run time by that property: the bundled tables `providerFields` reads.
    const declaring = legacyEngineIds().find((id) =>
      BUNDLED_DECLARED_FIELDS[id].some(({ name }) => (CONNECTION_FIELDS[id] as readonly string[]).includes(name)),
    );
    expect(declaring).toBe("elasticsearch");
    if (declaring === undefined) {
      throw new Error("no legacy engine's connection fields hold a field it declares for itself");
    }
    for (const type of ["postgres", declaring] as const) {
      const given: Record<string | symbol, unknown> = {
        ...CENSUS_CONNECTION[type],
        [PLANTED_FIELD]: "eu-west",
        agentUser: "agent_ro",
        agentPassword: crypto.randomUUID(),
        color: "red",
        environment: "production",
        group: "team",
        skipObjectScan: true,
        schema: "other",
        registerMap: "{}",
      };
      const projected = providerConnection(given as unknown as DatabaseConnection);
      const received: readonly string[] = providerFields(type);
      expect({ type, extra: Object.keys(projected).filter((key) => !received.includes(key)) }).toEqual({
        type,
        extra: [],
      });
      expect({ type, planted: Object.hasOwn(projected, PLANTED_FIELD) }).toEqual({
        type,
        planted: type === declaring,
      });
      for (const key of Object.keys(projected)) expect(Reflect.get(projected, key)).toBe(given[key]);
    }
  });
});
