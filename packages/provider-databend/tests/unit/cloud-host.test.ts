import { describe, expect, test } from "bun:test";
import { databendCloudHostWarehouse } from "../../src/cloud-host";
import { DATABEND_ERROR_SENTENCES } from "../../src/errors";
import { databendProviderImpl } from "../../src/provider";
import { LOGOUT_PATH, QUERY_PATH } from "../../src/routes";
import {
  idsOf,
  ok,
  pathsOf,
  type ScriptedStep,
  scriptedNodeTransport,
  testCallContext,
  testOpenContext,
  transportDeps,
} from "../helpers/fake-transport";

/**
 * The warehouse an older Databend Cloud host names (section 4.4 of the provider doc), and the sentences that name it.
 *
 * Which hosts resume a billed warehouse is the manifest's `connection.billedCompute`, which Studio reads (the
 * manifest's own test holds its fields and domains); Databend's docs show the older host form under `.databend.com`
 * and `.databend.cn` only, so only they are read for a warehouse.
 */
describe("databendCloudHostWarehouse", () => {
  test("names the warehouse of an older host under databend.com and databend.cn, the domains its form is shown under", () => {
    expect(databendCloudHostWarehouse("tn3ftqihs--eric.gw.aws-us-east-2.default.databend.com")).toBe("eric");
    expect(databendCloudHostWarehouse("tnf34b0rm--elt-wh-medium.gw.aliyun-cn-beijing.default.databend.cn")).toBe(
      "elt-wh-medium",
    );
    expect(databendCloudHostWarehouse("tn3ftqihs--eric.gw.aws-us-east-2.default.tidbcloud.com")).toBeUndefined();
    expect(databendCloudHostWarehouse("tn3ftqihs.gw.aws-us-east-2.default.databend.com")).toBeUndefined();
  });
});

describe("a Databend Cloud host through the provider", () => {
  const OLDER = "tn3ftqihs--eric.gw.aws-us-east-2.default.databend.com";

  /**
   * A session on the older host with Warehouse empty, opened through the version probe and the `no_password` read,
   * then running `SELECT 1` against `steps`. Answers the failure's message and every request's warehouse header.
   */
  async function failedStatement(steps: readonly ScriptedStep[]) {
    const script = scriptedNodeTransport([
      { method: "POST", path: QUERY_PATH, reply: ok(idsOf(1)) },
      { method: "POST", path: QUERY_PATH, reply: ok(idsOf(2)) },
      ...steps,
    ]);
    const time = transportDeps(script);
    const record = databendProviderImpl(time.deps);
    const { handle } = await record.open(
      testOpenContext(time.now(), { host: OLDER, port: 443, warehouse: "" }, { tls: { mode: "verify-system" } }),
    );
    const failure = await record.console
      .execute(handle, { statement: "SELECT 1", page: { unlimited: true } }, testCallContext(time.now()))
      .catch((error: unknown) => error);
    await record.close(handle, testCallContext(time.now()));
    script.expectDone();
    return {
      message: (failure as Error).message,
      headers: script.requests.map((request): string | undefined => request.headers["x-databend-warehouse"]),
    };
  }

  // Section 10: the open names the host's warehouse in the options every failure sentence reads, while the header
  // stays the Warehouse field's.
  test("an older host's POST that gets no answer says its warehouse may still be starting, and no header is sent", async () => {
    const { message, headers } = await failedStatement([
      { method: "POST", path: QUERY_PATH, reply: { status: 502 } },
      // The statement may have reached the warehouse, so it is killed and its session ended.
      { method: "GET", path: pathsOf(idsOf(3).queryId).kill, reply: { status: 200 } },
      { method: "POST", path: LOGOUT_PATH, reply: { status: 200 } },
    ]);
    expect(message).toBe(
      `${DATABEND_ERROR_SENTENCES.noAnswer("HTTP 502")} ${DATABEND_ERROR_SENTENCES.warehouseStarting}`,
    );
    expect(headers).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  test("an older host's GET answered 503 past its retries reads as its warehouse resuming", async () => {
    const ids = idsOf(3);
    const paths = pathsOf(ids.queryId);
    const busy: ScriptedStep = { method: "GET", path: paths.page(1), reply: { status: 503 } };
    const { message } = await failedStatement([
      { method: "POST", path: QUERY_PATH, reply: ok(ids, { state: "Running", next_uri: paths.page(1) }) },
      busy,
      busy,
      busy,
      { method: "GET", path: paths.kill, reply: { status: 200 } },
    ]);
    expect(message).toBe(DATABEND_ERROR_SENTENCES.resuming("eric", "60"));
  });
});
