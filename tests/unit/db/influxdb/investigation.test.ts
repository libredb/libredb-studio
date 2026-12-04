/**
 * InfluxDB 3's plan grounding: describe "a plan run's statistics follow the profile it grounds under" > "InfluxDB 3: a
 * plan run grounds under the operations profile, sends no statement and never asks for the read-only one", moved out
 * of the shared test tests/unit/lib/agent/investigation.test.ts with its title, describe path, inputs, assertions and
 * comment kept, but the connection's token, which is generated at run time and asserted on nowhere. The harness is that
 * file's host core install and the plan drive it reads from tests/helpers/agent-plan-drive.ts, with its data
 * directories removed after the file. The rule over every engine stays in that file on the Elasticsearch and
 * OpenSearch titles, whose dialects declare no grounding capture and read no statistics either; this case pins that
 * InfluxDB 3's dialect declares none. The pair's switch ports or removes tests/unit/db/influxdb/ and names each title
 * here in its case table.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { InfluxDB3Provider } from "@/lib/db/providers/timeseries/influxdb/sql-provider";
import type { DatabaseConnection } from "@/lib/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { planDriveRefusingReadOnly, removePlanDriveDataDirs } from "../../../helpers/agent-plan-drive";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

afterAll(() => {
  removePlanDriveDataDirs();
});

describe("a plan run's statistics follow the profile it grounds under", () => {
  test("InfluxDB 3: a plan run grounds under the operations profile, sends no statement and never asks for the read-only one", async () => {
    // The read-only profile's open refuses a server outside the measured line, and plan mode must ground anyway. The
    // dialect reads no statistics, so grounding is the provider's object surface alone.
    const connection: DatabaseConnection = {
      id: "conn_influxdb3",
      name: "InfluxDB 3",
      type: "influxdb3",
      host: "127.0.0.1",
      port: 8181,
      password: randomUUID(),
      database: "home",
      createdAt: new Date(0),
    };
    const engine = new InfluxDB3Provider(connection);

    const drive = await planDriveRefusingReadOnly(
      connection,
      { capabilities: engine.getCapabilities(), labels: engine.getLabels() },
      [],
    );

    expect(drive.status).toBe("succeeded");
    expect(drive.requested).not.toContain("agent-read-only");
    expect(drive.events.some((event) => event.kind === "context-captured")).toBe(true);
    expect(drive.statements).toHaveLength(0);
    expect(drive.opening).toContain("No estimated table statistics are available");
  });
});
