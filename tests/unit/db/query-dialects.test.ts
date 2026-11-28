import { describe, expect, test } from "bun:test";
import {
  declaresDialect,
  type DialectSpec,
  dialectSpec,
  QUERY_DIALECTS,
  registeredDialect,
} from "@/lib/db/query-dialects";
import type { ProviderCapabilities } from "@/lib/db/types";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "json",
    supportsExplain: false,
    supportsExternalQueryLimiting: false,
    supportsInlineRowEdit: false,
    supportsMaintenance: false,
    maintenanceOperations: [],
    supportsConnectionString: false,
    schemaRefreshPattern: "",
    defaultPort: null,
    ...overrides,
  };
}

/** A declaration a host may hand `StudioWorkspace` that no shipped provider makes: the union does not allow it. */
function hostDeclaring(dialect: string): ProviderCapabilities {
  return makeCaps({ queryDialect: dialect as ProviderCapabilities["queryDialect"] });
}

describe("QUERY_DIALECTS", () => {
  test("holds one record per member of the queryDialect union, and nothing else", () => {
    expect(Object.keys(QUERY_DIALECTS).sort()).toEqual([
      "etcd",
      "firestore",
      "kafka",
      "kubectl",
      "libredb",
      "milvus",
      "modbus",
      "mqtt",
      "mtconnect",
      "netconf",
      "opcua",
      "oxia",
      "qdrant",
      "rabbitmq",
      "redis",
      "s3",
      "snmp",
      "sparkplug",
      "weaviate",
    ]);
  });

  test("each record holds the answers the per-dialect arms gave before the registry", () => {
    // The values the golden file of the base commit records (tests/fixtures/dialect-registry).
    expect(QUERY_DIALECTS).toEqual({
      libredb: {
        tabType: "libredb",
        offersColumnProfiling: false,
        offersCodeGeneration: true,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },
      redis: {
        tabType: "redis",
        offersColumnProfiling: false,
        offersCodeGeneration: true,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },
      kafka: {
        tabType: "kafka",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: {
          table: {
            objectMember: "topic",
            members: [
              { name: "from", value: "latest" },
              { name: "limit", value: 50 },
            ],
          },
          select: {
            objectMember: "topic",
            members: [
              { name: "partition", value: 0 },
              { name: "from", value: "earliest" },
              { name: "limit", value: 50 },
            ],
          },
        },
      },
      etcd: {
        tabType: "etcd",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },
      milvus: {
        tabType: "milvus",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: null,
        generators: null,
      },
      qdrant: {
        tabType: "qdrant",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: null,
        generators: null,
      },
      weaviate: {
        tabType: "weaviate",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: null,
        generators: null,
      },
      // Oxia (SB2-4.4): records of a fixed shape, no profile, model or count statement, and no SQL export.
      oxia: {
        tabType: "oxia",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: null,
        generators: null,
      },
      // S3: listings and fields of a fixed shape, no profile, model or count statement, and no
      // SQL export.
      s3: {
        tabType: "s3",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: null,
        generators: null,
      },
      // Kubernetes: the API server's own columns, so no profile, model or count statement, and no SQL export; history
      // masks the four credential flags the console refuses.
      kubectl: {
        tabType: "kubectl",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: {
          credentialFlags: [
            "--token",
            "--password",
            "--client-key",
            "--client-certificate",
            "--from-literal",
            "--docker-password",
          ],
        },
        generators: null,
      },
      // MQTT has no query console at all, so it offers none of the three.
      mqtt: {
        tabType: "mqtt",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },
      // Firestore: sampled field paths and documents, so no profile, model or SQL export; Generate Count Query writes a
      // count() statement into a tab.
      firestore: {
        tabType: "firestore",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: true,
        offersSqlExport: false,
        historyMask: null,
        generators: null,
      },
      // A stream's columns are the fixed shape of a read result: no profile, model, count or SQL export.
      rabbitmq: {
        tabType: "rabbitmq",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: false,
        historyMask: null,
        generators: null,
      },
      opcua: {
        tabType: "opcua",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },
      mtconnect: {
        tabType: "mtconnect",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },
      modbus: {
        tabType: "modbus",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },
      netconf: {
        tabType: "netconf",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },
      snmp: {
        tabType: "snmp",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },

      sparkplug: {
        tabType: "sparkplug",
        offersColumnProfiling: false,
        offersCodeGeneration: false,
        offersCountQuery: false,
        offersSqlExport: true,
        historyMask: null,
        generators: null,
      },
    });
  });

  test("is frozen, so no reader can change another reader's answer at run time", () => {
    expect(Object.isFrozen(QUERY_DIALECTS)).toBe(true);
  });

  test("freezes every record too, so no reader can turn one dialect's gate on at run time", () => {
    for (const [dialect, spec] of Object.entries(QUERY_DIALECTS)) {
      expect(Object.isFrozen(spec), `the ${dialect} record is mutable`).toBe(true);
    }
  });

  test("a record may decline the SQL export formats, and only milvus's, qdrant's, weaviate's, oxia's, s3's, rabbitmq's, kubectl's and firestore's do, so every other shipped engine keeps both", () => {
    // `bun run typecheck` is the assertion for the field: this literal compiles only while `DialectSpec` declares
    // `offersSqlExport`, and bun strips types, so no runtime expect on it could fail. What a declining record does
    // to the menus is pinned by the export gate's own tests.
    const declining: DialectSpec = {
      tabType: "kafka",
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: false,
      historyMask: null,
      generators: null,
    };
    void declining;
    for (const [dialect, spec] of Object.entries(QUERY_DIALECTS)) {
      if (
        dialect === "milvus" ||
        dialect === "qdrant" ||
        dialect === "weaviate" ||
        dialect === "oxia" ||
        dialect === "s3" ||
        dialect === "rabbitmq" ||
        dialect === "kubectl" ||
        dialect === "firestore"
      )
        continue;
      expect(spec.offersSqlExport, `the ${dialect} record declines the SQL export formats`).toBe(true);
    }
    expect(QUERY_DIALECTS.milvus.offersSqlExport).toBe(false);
    expect(QUERY_DIALECTS.qdrant.offersSqlExport).toBe(false);
    expect(QUERY_DIALECTS.oxia.offersSqlExport).toBe(false);
    expect(QUERY_DIALECTS.s3.offersSqlExport).toBe(false);
    expect(QUERY_DIALECTS.rabbitmq.offersSqlExport).toBe(false);
    expect(QUERY_DIALECTS.kubectl.offersSqlExport).toBe(false);
    expect(QUERY_DIALECTS.firestore.offersSqlExport).toBe(false);
  });
});

describe("registeredDialect, dialectSpec and declaresDialect", () => {
  test("a declared, registered dialect is found, with its record", () => {
    for (const dialect of [
      "libredb",
      "redis",
      "kafka",
      "etcd",
      "milvus",
      "qdrant",
      "weaviate",
      "oxia",
      "s3",
      "firestore",
    ] as const) {
      const caps = makeCaps({ queryDialect: dialect });
      expect(registeredDialect(caps)).toBe(dialect);
      expect(dialectSpec(caps)).toBe(QUERY_DIALECTS[dialect]);
      expect(declaresDialect(caps)).toBe(true);
    }
  });

  test("no dialect declared, and no capabilities yet, find nothing and declare nothing", () => {
    for (const caps of [
      makeCaps(),
      makeCaps({ queryLanguage: "sql" }),
      makeCaps({ queryDialect: undefined }),
      undefined,
    ]) {
      expect(registeredDialect(caps)).toBeUndefined();
      expect(dialectSpec(caps)).toBeUndefined();
      expect(declaresDialect(caps)).toBe(false);
    }
  });

  test("a dialect with no record, from a host's own declaration, is declared but finds nothing", () => {
    for (const dialect of ["a-later-engine", "Redis", ""]) {
      expect(registeredDialect(hostDeclaring(dialect))).toBeUndefined();
      expect(dialectSpec(hostDeclaring(dialect))).toBeUndefined();
      expect(declaresDialect(hostDeclaring(dialect))).toBe(true);
    }
  });

  test("a dialect named like an Object.prototype member is looked up as an own key and finds nothing", () => {
    for (const dialect of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(registeredDialect(hostDeclaring(dialect))).toBeUndefined();
      expect(dialectSpec(hostDeclaring(dialect))).toBeUndefined();
    }
  });
});
