/**
 * Every shipped type-id keeps its provider triad (CLAUDE.md, the provider triad under "Rules & patterns"): its code
 * and its integration test in the workspace package `packages/provider-<name>/` whose provider manifest declares it.
 * The document leg is paused until M18b (tests/helpers/provider-layout.ts says why).
 *
 * `tests/helpers/provider-layout.ts` says where each leg is and why each refusal exists; this test runs it over every
 * engine a provider package of the repository declares, read from the manifests, so a provider that lands without its
 * integration test fails here by name.
 */
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { providerPackageDirectories } from "../../../scripts/workspace-packages.mjs";
import { REPOSITORY_ROOT } from "../../helpers/planted-package";
import { providerTriad, providerTriadViolations } from "../../helpers/provider-layout";
import { nonEmptySubjects } from "../../helpers/served-subjects";

/** The engines every provider package of the repository declares in its manifest, in directory order. */
function packageEngines(): readonly {
  readonly id: string;
  readonly statementLanguageData?: { readonly name: string } | null;
}[] {
  return nonEmptySubjects(
    "the provider packages' engines",
    providerPackageDirectories(REPOSITORY_ROOT).flatMap((directory: string) => {
      const manifest = JSON.parse(
        readFileSync(path.join(REPOSITORY_ROOT, ...directory.split("/"), "libredb-provider.json"), "utf8"),
      ) as {
        readonly engines: readonly {
          readonly id: string;
          readonly statementLanguageData?: { readonly name: string } | null;
        }[];
      };
      return manifest.engines;
    }),
  );
}

const TYPE_IDS: readonly string[] = packageEngines().map(({ id }) => id);

test("every shipped type-id has its code and integration test in the provider package that declares it", () => {
  expect(providerTriadViolations(REPOSITORY_ROOT, TYPE_IDS)).toEqual([]);
});

test("the triad resolves every shipped type-id", () => {
  const triads = TYPE_IDS.map((type) => providerTriad(REPOSITORY_ROOT, type));

  expect(triads.map((triad) => triad.type)).toEqual([...TYPE_IDS]);
  for (const triad of triads)
    expect({ type: triad.type, agent: triad.agent }).toEqual({ type: triad.type, agent: null });
});

test("every engine a repository provider package serves keeps no agent leg in core where it states its language as data", () => {
  for (const engine of packageEngines()) {
    // A language stated as data keeps no leg in core: no overlay module of the engine.
    const language = engine.statementLanguageData?.name;
    if (language === undefined) continue;
    const engineDirectory = path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", language, "engines");
    const leg = `${engine.id}.ts`;
    expect({ engine: engine.id, leg, exists: existsSync(path.join(engineDirectory, leg)) }).toEqual({
      engine: engine.id,
      leg,
      exists: false,
    });
  }
});

test("weaviate lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-weaviate", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["weaviate", "weaviateapi"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["weaviate"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "weaviate")).toMatchObject({
    type: "weaviate",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "weaviateapi"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "weaviateapi"))).toBe(false);
});

test("oxia lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-oxia", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["oxia", "oxiacli"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["oxia"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "oxia")).toMatchObject({
    type: "oxia",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "oxiacli"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "oxiacli"))).toBe(false);
});

test("qdrant lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-qdrant", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["qdrant", "qdrantapi"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["qdrant"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "qdrant")).toMatchObject({
    type: "qdrant",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "qdrantapi"))).toBe(false);
});

test("mtconnect lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-mtconnect", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["mtconnect", "mtconnectread"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["mtconnect"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "mtconnect")).toMatchObject({
    type: "mtconnect",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "mtconnectread"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "mtconnectread"))).toBe(false);
});

test("modbus lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-modbus", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["modbus", "modbusread"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["modbus"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "modbus")).toMatchObject({
    type: "modbus",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "modbusread"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "modbusread"))).toBe(false);
});

test("snmp lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-snmp", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["snmp", "snmpget"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["snmp"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "snmp")).toMatchObject({
    type: "snmp",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "snmpget"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "snmpget"))).toBe(false);
});

test("netconf lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-netconf", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["netconf", "netconfrpc"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["netconf"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "netconf")).toMatchObject({
    type: "netconf",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "netconfrpc"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "netconfrpc"))).toBe(false);
});

test("opcua lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-opcua", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["opcua", "opcuaread"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["opcua"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "opcua")).toMatchObject({
    type: "opcua",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "opcuaread"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "opcuaread"))).toBe(false);
});

test("milvus lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-milvus", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["milvus", "milvusrpc"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["milvus"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "milvus")).toMatchObject({
    type: "milvus",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "milvusrpc"))).toBe(false);
});

test("rabbitmq lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-rabbitmq", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["rabbitmq", "rabbitread"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["rabbitmq"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "rabbitmq")).toMatchObject({
    type: "rabbitmq",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "rabbitread"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "rabbitread"))).toBe(false);
});

test("redis lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-redis", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["redis", "rediscli"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["redis"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "redis")).toMatchObject({
    type: "redis",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "rediscli"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "rediscli"))).toBe(false);
});

test("prometheus lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-prometheus", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["prometheus", "promql"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["prometheus"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "prometheus")).toMatchObject({
    type: "prometheus",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "promql"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "promql"))).toBe(false);
});

test("etcd lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-etcd", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["etcd", "etcdctl"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["etcd"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "etcd")).toMatchObject({
    type: "etcd",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "etcdctl"))).toBe(false);
});

test("influxdb and influxdb3 live in one package, influxdb with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-influxdb", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name ?? null])).toEqual([
    ["influxdb", "influxql"],
    ["influxdb3", null],
  ]);
  for (const type of ["influxdb", "influxdb3"] as const) {
    expect(providerTriadViolations(REPOSITORY_ROOT, [type])).toEqual([]);
    expect(providerTriad(REPOSITORY_ROOT, type)).toMatchObject({ type, agent: null });
  }
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "influxql"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "influxql"))).toBe(false);
  expect(
    existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "influxdb3.ts")),
  ).toBe(false);
});

test("s3 lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-s3", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([["s3", "s3api"]]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["s3"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "s3")).toMatchObject({
    type: "s3",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "objectstore", "s3"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "s3api"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "operations", "s3api-admission.ts"))).toBe(false);
});

test("couchbase lives in the package layout with no agent leg", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-couchbase", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name ?? null])).toEqual([
    ["couchbase", null],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["couchbase"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "couchbase")).toMatchObject({
    type: "couchbase",
    agent: null,
  });
  expect(
    existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "couchbase.ts")),
  ).toBe(false);
});

test("bigquery lives in its package, with no statement language and no agent leg", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-bigquery", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name ?? null])).toEqual([
    ["bigquery", null],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["bigquery"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "bigquery")).toMatchObject({
    type: "bigquery",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "sql", "bigquery"))).toBe(false);
  expect(
    existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "bigquery.ts")),
  ).toBe(false);
});

test("neo4j lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-neo4j", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["neo4j", "cypher"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["neo4j"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "neo4j")).toMatchObject({
    type: "neo4j",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "cypher"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "graph", "cypher"))).toBe(false);
});

test("firestore lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-firestore", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["firestore", "fsquery"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["firestore"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "firestore")).toMatchObject({
    type: "firestore",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "fsquery"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "document", "firestore"))).toBe(false);
});

test("kubernetes lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-kubernetes", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["kubernetes", "kubectl"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["kubernetes"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "kubernetes")).toMatchObject({
    type: "kubernetes",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "kubectl"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "kubectl"))).toBe(false);
});

test("mssql lives in the package layout with its overlay in the package", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-mssql", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly {
      readonly id: string;
      readonly agent: { readonly statementLanguage: string | null };
      readonly statementLanguageData?: { name: string } | null;
    }[];
  };

  expect(
    manifest.engines.map((engine) => [engine.id, engine.agent.statementLanguage, engine.statementLanguageData ?? null]),
  ).toEqual([["mssql", "sql", null]]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["mssql"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "mssql")).toMatchObject({ type: "mssql", agent: null });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "mssql.ts"))).toBe(
    false,
  );
});

test("mysql lives in the package layout with its overlay in the package", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-mysql", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly {
      readonly id: string;
      readonly agent: { readonly statementLanguage: string | null };
      readonly statementLanguageData?: { name: string } | null;
    }[];
  };

  expect(
    manifest.engines.map((engine) => [engine.id, engine.agent.statementLanguage, engine.statementLanguageData ?? null]),
  ).toEqual([["mysql", "sql", null]]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["mysql"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "mysql")).toMatchObject({ type: "mysql", agent: null });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "mysql.ts"))).toBe(
    false,
  );
});

test("postgres lives in the package layout with its overlay in the package", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-postgres", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly {
      readonly id: string;
      readonly agent: { readonly statementLanguage: string | null };
      readonly statementLanguageData?: { name: string } | null;
    }[];
  };

  expect(
    manifest.engines.map((engine) => [engine.id, engine.agent.statementLanguage, engine.statementLanguageData ?? null]),
  ).toEqual([["postgres", "sql", null]]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["postgres"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "postgres")).toMatchObject({
    type: "postgres",
    agent: null,
  });
  expect(
    existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "postgres.ts")),
  ).toBe(false);
});

test("mongodb lives in the package layout with its language as data", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-mongodb", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["mongodb", "mongo"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["mongodb"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "mongodb")).toMatchObject({
    type: "mongodb",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "mongo"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "languages", "mongo"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "document", "mongodb"))).toBe(false);
});

test("druid lives in its package, its statement language sql with no agent leg in core", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-druid", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly {
      readonly id: string;
      readonly agent: { readonly statementLanguage: string | null };
      readonly statementLanguageData: { name: string } | null;
    }[];
  };

  expect(
    manifest.engines.map((engine) => [engine.id, engine.agent.statementLanguage, engine.statementLanguageData]),
  ).toEqual([["druid", "sql", null]]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["druid"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "druid")).toMatchObject({ type: "druid", agent: null });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "druid.ts"))).toBe(
    false,
  );
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "sql", "druid"))).toBe(false);
});

test("trino lives in the package layout with no agent leg", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-trino", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData ?? null])).toEqual([
    ["trino", null],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["trino"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "trino")).toMatchObject({
    type: "trino",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "sql", "trino"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "engine-declarations", "trino.json"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "trino.ts"))).toBe(
    false,
  );
});

test("spark lives in the package layout with no agent leg", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-spark", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name ?? null])).toEqual([
    ["spark", null],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["spark"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "spark")).toMatchObject({
    type: "spark",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "sql", "spark"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "engine-declarations", "spark.json"))).toBe(false);
});

test("elasticsearch and opensearch live in one package with no agent leg", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-elasticsearch", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name ?? null])).toEqual([
    ["elasticsearch", null],
    ["opensearch", null],
  ]);
  for (const type of ["elasticsearch", "opensearch"] as const) {
    expect(providerTriadViolations(REPOSITORY_ROOT, [type])).toEqual([]);
    expect(providerTriad(REPOSITORY_ROOT, type)).toMatchObject({ type, agent: null });
    expect(
      existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", `${type}.ts`)),
    ).toBe(false);
  }
});

test("databend lives in the package layout with no agent leg", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-databend", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name ?? null])).toEqual([
    ["databend", null],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["databend"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "databend")).toMatchObject({
    type: "databend",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "sql", "databend"))).toBe(false);
});

test("snowflake lives in its package, with no statement language and no agent leg", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-snowflake", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name ?? null])).toEqual([
    ["snowflake", null],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["snowflake"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "snowflake")).toMatchObject({
    type: "snowflake",
    agent: null,
  });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "sql", "snowflake"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "engine-declarations", "snowflake.json"))).toBe(
    false,
  );
});

test("cassandra lives in the package layout with its overlay in the package", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-cassandra", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly {
      readonly id: string;
      readonly agent: { readonly statementLanguage: string | null };
      readonly statementLanguageData?: { name: string } | null;
    }[];
  };

  expect(
    manifest.engines.map((engine) => [engine.id, engine.agent.statementLanguage, engine.statementLanguageData ?? null]),
  ).toEqual([["cassandra", "sql", null]]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["cassandra"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "cassandra")).toMatchObject({
    type: "cassandra",
    agent: null,
  });
  expect(
    existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "cassandra.ts")),
  ).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "sql", "cassandra"))).toBe(false);
});

test("oracle lives in the package layout with its overlay in the package", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-oracle", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly {
      readonly id: string;
      readonly agent: { readonly statementLanguage: string | null };
      readonly statementLanguageData?: { name: string } | null;
    }[];
  };

  expect(
    manifest.engines.map((engine) => [engine.id, engine.agent.statementLanguage, engine.statementLanguageData ?? null]),
  ).toEqual([["oracle", "sql", null]]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["oracle"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "oracle")).toMatchObject({ type: "oracle", agent: null });
  expect(
    existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "oracle.ts")),
  ).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "sql", "oracle"))).toBe(false);
});

test("duckdb lives in the package layout with its overlay in the package", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-duckdb", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly {
      readonly id: string;
      readonly agent: { readonly statementLanguage: string | null };
      readonly statementLanguageData?: { name: string } | null;
    }[];
  };

  expect(
    manifest.engines.map((engine) => [engine.id, engine.agent.statementLanguage, engine.statementLanguageData ?? null]),
  ).toEqual([["duckdb", "sql", null]]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["duckdb"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "duckdb")).toMatchObject({ type: "duckdb", agent: null });
  expect(
    existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "sql", "engines", "duckdb.ts")),
  ).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "sql", "duckdb"))).toBe(false);
});

test("libredb lives in the package layout and keeps no agent leg", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(REPOSITORY_ROOT, "packages", "provider-libredb", "libredb-provider.json"), "utf8"),
  ) as {
    readonly engines: readonly { readonly id: string; readonly statementLanguageData?: { name: string } | null }[];
  };

  expect(manifest.engines.map((engine) => [engine.id, engine.statementLanguageData?.name])).toEqual([
    ["libredb", "libredbkv"],
  ]);
  expect(providerTriadViolations(REPOSITORY_ROOT, ["libredb"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "libredb")).toMatchObject({ type: "libredb", agent: null });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "libredbkv"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "embedded"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "engine-declarations", "libredb.json"))).toBe(false);
});
