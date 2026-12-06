/**
 * Every shipped type-id keeps its provider triad (CLAUDE.md, the provider triad under "Rules & patterns"): its code
 * and its integration test, in exactly one layout, the legacy one or the workspace package
 * `packages/provider-<name>/` whose provider manifest declares it, plus its agent leg when its granted statement
 * language is non-null. The document leg is paused in both layouts until M18b (tests/helpers/provider-layout.ts says
 * why).
 *
 * `tests/helpers/provider-layout.ts` says where each leg is and why each refusal exists; this test runs it over the
 * whole type-id list, the shipped type-ids and every engine a provider package of the repository declares, so a
 * provider that lands without its integration test, or a move that leaves a legacy leg behind, fails here by
 * name.
 */
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import type { DatabaseType } from "@/lib/types";
import { providerPackageDirectories } from "../../../scripts/workspace-packages.mjs";
import { REPOSITORY_ROOT } from "../../helpers/planted-package";
import { providerTriad, providerTriadViolations } from "../../helpers/provider-layout";
import { shippedEngines } from "../../helpers/shipped-engines";

/**
 * The engine ids every provider package of the repository declares in its manifest, in directory order. Each is read
 * as a `DatabaseType`: the published union keeps a moved engine's id until the one release.
 */
function packageEngineIds(): DatabaseType[] {
  return providerPackageDirectories(REPOSITORY_ROOT).flatMap((directory: string) => {
    const manifest = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, ...directory.split("/"), "libredb-provider.json"), "utf8"),
    ) as { readonly engines: readonly { readonly id: string }[] };
    return manifest.engines.map((engine) => engine.id as DatabaseType);
  });
}

const TYPE_IDS: readonly DatabaseType[] = [...SHIPPED_DATABASE_TYPES, ...packageEngineIds()];

test("every shipped type-id has its code and integration test in exactly one layout, and its agent leg when it speaks a statement language", () => {
  expect(providerTriadViolations(REPOSITORY_ROOT, TYPE_IDS)).toEqual([]);
});

test("the triad resolves every shipped type-id", () => {
  const triads = TYPE_IDS.map((type) => providerTriad(REPOSITORY_ROOT, type));

  // Every shipped type-id is a package engine's since LibreDB, the last legacy engine, moved into its provider package
  // (#3182), so the population is held non-empty over both layouts.
  expect(TYPE_IDS.length).toBeGreaterThan(0);
  expect(triads.map((triad) => triad.type)).toEqual([...TYPE_IDS]);
  for (const triad of triads) expect(["legacy", "package"]).toContain(triad.layout);
});

test("every engine a repository provider package serves lives in the package layout with no agent leg, its language as data where it states one, and a type-id with a legacy agent leg is still refused there", () => {
  const engines = providerPackageDirectories(REPOSITORY_ROOT).flatMap((directory: string) => {
    const manifest = JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, ...directory.split("/"), "libredb-provider.json"), "utf8"),
    ) as {
      readonly engines: readonly {
        readonly id: string;
        readonly statementLanguageData?: { readonly name: string } | null;
      }[];
    };
    return manifest.engines;
  });

  expect(engines.length).toBeGreaterThan(0);
  for (const engine of engines) {
    expect(SHIPPED_DATABASE_TYPES).not.toContain(engine.id);
    expect(providerTriad(REPOSITORY_ROOT, engine.id as DatabaseType)).toMatchObject({
      type: engine.id,
      layout: "package",
      agent: null,
    });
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

  // Every type-id that keeps an agent leg in core is in the legacy layout, and every package keeps none.
  for (const triad of TYPE_IDS.map((type) => providerTriad(REPOSITORY_ROOT, type))) {
    if (triad.agent !== null)
      expect({ type: triad.type, layout: triad.layout }).toEqual({ type: triad.type, layout: "legacy" });
    if (triad.layout === "package")
      expect({ type: triad.type, agent: triad.agent }).toEqual({ type: triad.type, agent: null });
  }
});

test("a type-id whose statement language is declared as data has no agent leg files", () => {
  const declared = (type: string) =>
    JSON.parse(
      readFileSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "engine-declarations", `${type}.json`), "utf8"),
    ).statementLanguageData;

  // The bundled declarations stating their language as data are the legacy part of the shipped engines whose
  // declaration or manifest states it.
  const stating = shippedEngines().filter(({ declaration }) => declaration.statementLanguageData !== null);
  expect(stating.length).toBeGreaterThan(0);
  expect<readonly string[]>(SHIPPED_DATABASE_TYPES.filter((type) => declared(type) !== null)).toEqual(
    stating.filter(({ layout }) => layout === "legacy").map(({ id }) => id),
  );
  // The half that read a statement language still a module of Studio's keeping its overlay module left with LibreDB's
  // libredbkv, the last such language, when LibreDB moved into its provider package (#3182): no shipped type-id keeps
  // an agent leg, and M18a deletes the legacy agent leg's machinery (backlog PP398).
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("weaviate");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["weaviate"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "weaviate")).toMatchObject({
    type: "weaviate",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("oxia");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["oxia"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "oxia")).toMatchObject({
    type: "oxia",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("qdrant");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["qdrant"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "qdrant")).toMatchObject({
    type: "qdrant",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("mtconnect");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["mtconnect"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "mtconnect")).toMatchObject({
    type: "mtconnect",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("modbus");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["modbus"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "modbus")).toMatchObject({
    type: "modbus",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("snmp");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["snmp"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "snmp")).toMatchObject({
    type: "snmp",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("netconf");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["netconf"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "netconf")).toMatchObject({
    type: "netconf",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("opcua");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["opcua"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "opcua")).toMatchObject({
    type: "opcua",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("milvus");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["milvus"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "milvus")).toMatchObject({
    type: "milvus",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("rabbitmq");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["rabbitmq"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "rabbitmq")).toMatchObject({
    type: "rabbitmq",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("redis");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["redis"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "redis")).toMatchObject({
    type: "redis",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("prometheus");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["prometheus"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "prometheus")).toMatchObject({
    type: "prometheus",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("etcd");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["etcd"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "etcd")).toMatchObject({
    type: "etcd",
    layout: "package",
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
    expect(SHIPPED_DATABASE_TYPES).not.toContain(type);
    expect(providerTriadViolations(REPOSITORY_ROOT, [type])).toEqual([]);
    expect(providerTriad(REPOSITORY_ROOT, type)).toMatchObject({ type, layout: "package", agent: null });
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("s3");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["s3"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "s3")).toMatchObject({
    type: "s3",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("couchbase");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["couchbase"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "couchbase")).toMatchObject({
    type: "couchbase",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("bigquery");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["bigquery"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "bigquery")).toMatchObject({
    type: "bigquery",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("neo4j");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["neo4j"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "neo4j")).toMatchObject({
    type: "neo4j",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("firestore");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["firestore"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "firestore")).toMatchObject({
    type: "firestore",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("kubernetes");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["kubernetes"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "kubernetes")).toMatchObject({
    type: "kubernetes",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("mssql");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["mssql"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "mssql")).toMatchObject({ type: "mssql", layout: "package", agent: null });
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("mysql");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["mysql"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "mysql")).toMatchObject({ type: "mysql", layout: "package", agent: null });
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("postgres");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["postgres"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "postgres")).toMatchObject({
    type: "postgres",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("mongodb");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["mongodb"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "mongodb")).toMatchObject({
    type: "mongodb",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("druid");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["druid"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "druid")).toMatchObject({ type: "druid", layout: "package", agent: null });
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("trino");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["trino"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "trino")).toMatchObject({
    type: "trino",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("spark");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["spark"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "spark")).toMatchObject({
    type: "spark",
    layout: "package",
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
    expect(SHIPPED_DATABASE_TYPES).not.toContain(type);
    expect(providerTriadViolations(REPOSITORY_ROOT, [type])).toEqual([]);
    expect(providerTriad(REPOSITORY_ROOT, type)).toMatchObject({ type, layout: "package", agent: null });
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("databend");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["databend"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "databend")).toMatchObject({
    type: "databend",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("snowflake");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["snowflake"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "snowflake")).toMatchObject({
    type: "snowflake",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("cassandra");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["cassandra"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "cassandra")).toMatchObject({
    type: "cassandra",
    layout: "package",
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("oracle");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["oracle"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "oracle")).toMatchObject({ type: "oracle", layout: "package", agent: null });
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("duckdb");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["duckdb"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "duckdb")).toMatchObject({ type: "duckdb", layout: "package", agent: null });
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
  expect(SHIPPED_DATABASE_TYPES).not.toContain("libredb");
  expect(providerTriadViolations(REPOSITORY_ROOT, ["libredb"])).toEqual([]);
  expect(providerTriad(REPOSITORY_ROOT, "libredb")).toMatchObject({ type: "libredb", layout: "package", agent: null });
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "agent", "languages", "libredbkv"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "providers", "embedded"))).toBe(false);
  expect(existsSync(path.join(REPOSITORY_ROOT, "src", "lib", "db", "engine-declarations", "libredb.json"))).toBe(false);
});
