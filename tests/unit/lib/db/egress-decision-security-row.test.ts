/**
 * docs/SECURITY.md control 0.6 names the egress decision (FND-2 slice 2a): DB_HTTP_BLOCK_PRIVATE_HOSTS is read once
 * per process by one core module, an invalid value stops a standalone boot by name, and where no boot runs the
 * provider factory takes the decision first. scripts/security-check.mjs, run by tests/unit/security-check.test.ts,
 * proves every file the row links exists and every test it links runs.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const SECURITY = readFileSync(path.join(ROOT, "docs/SECURITY.md"), "utf8");
const ROW = SECURITY.split("\n").find((line) => line.startsWith("| 0.6 |")) ?? "";
const [, control, , enforcedIn, verifiedBy] = ROW.split(" | ");
const LIMITS = SECURITY.slice(SECURITY.indexOf("## Known limits"));
const GUARD_BULLET = LIMITS.slice(
  LIMITS.indexOf("- **The HTTP destination guard is opt-in and address-based.**"),
  LIMITS.indexOf("- **A PostgreSQL-wire cancel"),
);

describe("control 0.6 names the egress decision", () => {
  test.each([
    "src/lib/db/egress-decision.ts",
    "src/lib/config/egress-preflight.ts",
    "src/instrumentation.ts",
    "src/lib/db/factory.ts",
    "src/lib/provider-host/legacy-adapter/open.ts",
    "packages/provider-snmp/src/egress.ts",
    "packages/provider-modbus/src/client.ts",
    "packages/provider-opcua/src/egress.ts",
    "packages/provider-opcua/src/transport.ts",
    "packages/provider-netconf/src/egress.ts",
    "packages/provider-sparkplug/src/session.ts",
    "packages/provider-mtconnect/src/egress.ts",
    "packages/provider-qdrant/src/egress.ts",
    "packages/provider-weaviate/src/egress.ts",
    "src/lib/db/providers/objectstore/s3/connection-options.ts",
    "packages/provider-rabbitmq/src/egress.ts",
    "src/lib/db/auth/google/token-source.ts",
    "src/lib/db/auth/lanes.ts",
    "src/lib/db/providers/document/firestore/transport.ts",
    "src/lib/db/providers/timeseries/influxdb/connection-options.ts",
    "src/lib/db/providers/platform/kubernetes/connection-options.ts",
  ])("enforced in %s", (file) => {
    expect(enforcedIn).toContain(`[\`${file}\`](../${file})`);
  });

  test.each([
    "tests/unit/lib/db/egress-decision.test.ts",
    "packages/provider-opcua/tests/unit/transport.test.ts",
    "packages/provider-opcua/tests/integration/opcua-server.test.ts",
    "packages/provider-snmp/tests/unit/egress.test.ts",
    "tests/unit/lib/config/egress-preflight.test.ts",
    "tests/unit/instrumentation.test.ts",
    "tests/isolated/factory.test.ts",
    "tests/unit/lib/db/egress-decision-security-row.test.ts",
    "tests/unit/lib/db/provider-environment-scan.test.ts",
    "tests/security/provider-egress-decision.test.ts",
    "packages/provider-netconf/tests/unit/egress.test.ts",
    "tests/unit/db/http/egress-policy-origins.test.ts",
    "tests/unit/db/http/egress-policy-origins-named-hosts.test.ts",
  ])("verified by %s", (file) => {
    expect(verifiedBy).toContain(`[\`${file}\`](../${file})`);
  });

  test("the control says the setting is read once and an invalid value stops the boot by name", () => {
    expect(control).toContain(
      "`DB_HTTP_BLOCK_PRIVATE_HOSTS` is read once per process by one core module, and by no provider's own code:",
    );
    expect(control).toContain("a standalone server refuses to boot on a value other than");
    expect(control).toContain("the provider factory takes the decision before any cache, tunnel or provider");
    expect(control).toContain("(trimmed, any case)");
    expect(control).toContain("logs the decision once, at info level,");
  });

  test("the control says the factory hands the decision to every provider but Spark, core's gRPC binding reads it for the gRPC dials, and which origins and requests are checked against it", () => {
    expect(control).toContain(
      "refuses such a value by name, and the factory hands the decision to every provider but Spark, and core's gRPC binding reads it at each channel open for the gRPC dials of etcd and Apache Spark, so every guarded connection is checked against the process's decision: the address literal of each origin it builds, its HTTP requests and node transports, the AMQP, MQTT, Modbus, NETCONF, OPC UA and Sparkplug B dials, the gRPC dials and SNMP's name lookup",
    );
    expect(control).not.toContain("on the provider's behalf");
  });

  test("Known limits says the decision is logged once, at info level, and a change waits for a restart", () => {
    expect(GUARD_BULLET).toContain(
      "Studio reads the variable once per process, logs which way it decided and whether that is the default in one info line, which a `LOG_LEVEL` of `warn` or `error` hides,",
    );
    expect(GUARD_BULLET).toContain("A change to the variable takes effect when the process restarts.");
  });

  test("Known limits names SNMP's agent lookup as covered, as row 0.6 does", () => {
    expect(GUARD_BULLET).toContain("SNMP's agent lookup is covered too");
  });

  test("Known limits names OPC UA's dial as covered, as row 0.6 does", () => {
    expect(GUARD_BULLET).toContain(
      "OPC UA's dial is covered too: every socket its library opens goes through the open's egress service, a link-local address or AWS's IPv6 instance metadata address is refused whether or not the flag is on, and through an SSH tunnel it checks the local forward it dials.",
    );
  });

  test("Known limits lists every engine whose connections pass the guard, and row 0.6 points to it", () => {
    expect(GUARD_BULLET).toContain(
      "When enabled, it covers ClickHouse, Druid, Elasticsearch, OpenSearch, Trino, libSQL, Databend, BigQuery, Snowflake, Couchbase, Firestore, Prometheus, MTConnect, RabbitMQ's management API, Qdrant, Weaviate, InfluxDB (InfluxQL), InfluxDB 3 (SQL), S3-compatible object storage and Kubernetes HTTP requests, the dials of RabbitMQ's AMQP, MQTT, Modbus, NETCONF, OPC UA and Sparkplug B, the gRPC dials of etcd, Milvus, Oxia and Apache Spark, and SNMP's agent lookup,",
    );
    expect(GUARD_BULLET).toContain("That list is complete: an engine it does not name, Kafka included,");
    expect(control).toContain("the engines that Known limits lists under the HTTP destination guard");
  });
});
