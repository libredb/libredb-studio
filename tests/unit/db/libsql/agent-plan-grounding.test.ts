/**
 * Where a plan run on libSQL reads what grounds it: a writable token cannot open the read-only profile on libSQL, so
 * the availability probe and the statistics go through the operations profile.
 *
 * The drive is the real `runInvestigation` (tests/helpers/agent-plan-drive.ts); the same claim for the engines whose
 * statistics are core's is tests/unit/lib/agent/investigation.test.ts.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { LibSQLProvider } from "@/lib/db/providers/sql/libsql";
import type { DatabaseConnection } from "@/lib/types";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { planDriveRefusingReadOnly, removePlanDriveDataDirs } from "../../../helpers/agent-plan-drive";

// The agent's statements run through the host core's read-only execute, so this file installs one for its runs.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(() => {
  forgetHostCore();
  removePlanDriveDataDirs();
});

describe("a plan run's statistics follow the profile it grounds under", () => {
  test("libSQL: the availability probe and the statistics are read under the operations profile, never the read-only one", async () => {
    // A writable token cannot open the read-only profile on libSQL: its open refuses a token that can write. The
    // dialect grounds through its provider and reads its statistics after an availability probe, so both statements
    // go through the operations profile.
    const connection: DatabaseConnection = {
      id: "conn_libsql",
      name: "libSQL",
      type: "libsql",
      host: "127.0.0.1",
      port: 8080,
      password: crypto.randomUUID(),
      createdAt: new Date(0),
    };
    const engine = new LibSQLProvider(connection);

    const drive = await planDriveRefusingReadOnly(
      connection,
      { capabilities: engine.getCapabilities(), labels: engine.getLabels() },
      [{ name: "sqlite_stat1", table_name: "orders", index_name: "orders_total_idx", stat: "1234 1" }],
    );

    expect(drive.status).toBe("succeeded");
    expect(drive.requested).not.toContain("agent-read-only");
    expect(drive.events.some((event) => event.kind === "context-captured")).toBe(true);
    expect(drive.statements).toHaveLength(2);
    expect(drive.statements[0]).toContain("name = 'sqlite_stat1'");
    expect(drive.statements[1]).toContain("LEFT JOIN sqlite_stat1");
    expect(drive.opening).toContain("Estimated table statistics follow");
    expect(drive.opening).toContain("1234");
  });
});
