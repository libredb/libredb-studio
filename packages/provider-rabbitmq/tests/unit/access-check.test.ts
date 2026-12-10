/**
 * Test Connection's own cautions: an alarm, no virtual host, and readable classic or quorum queues, checked only
 * with the plugin listed, within the virtual host bound, the tracking bound and the check deadline, in that order.
 *
 * Ported from Studio's tests/unit/db/rabbitmq/access-check.test.ts at the base of the capability port (8997d948a),
 * titles and assertions kept, the legacy harness re-typed to the package's management client and tracking probe and
 * each caution read as its text. Every wait is on a signal the stub gives (the request reaching it), never a timer.
 */
import { describe, expect, test } from "bun:test";
import { CHECK_CAUTION_TEXT_MAX, checkTestConnectionAnswer } from "@libredb/provider-sdk/calls";
import { testConnectionCautions } from "../../src/access-check";
import { readConnectionOptions } from "../../src/connection-options";
import { quoteName } from "../../src/errors";
import { RABBITMQ_TEST_CHECK_MAX_QUEUES, RABBITMQ_TEST_CHECK_MAX_VHOSTS } from "../../src/limits";
import { createManagementClient } from "../../src/management/client";
import { createTrackingProbe } from "../../src/tracking-probe";
import { rabbitmqConnection } from "../helpers/connection";
import { PASS_THROUGH_EGRESS } from "../helpers/egress";
import {
  createManagementStub,
  hangUntilAbort,
  jsonOk,
  manualDeadlines,
  sessionLimiters,
  type StubAnswer,
} from "../helpers/management-stub";

const ALARM = "The broker reports an active resource alarm, so publishers are blocked; reads still work.";
const NO_VHOSTS =
  "This user has no permissions on any virtual host, so there is nothing to show: grant it permissions on each virtual host it should browse.";
const QUEUES = (vhost: string) =>
  `GET /api/queues/${encodeURIComponent(vhost)}?columns=name,type,state,messages,messages_ready,messages_unacknowledged&disable_stats=true&enable_queue_totals=true&page=1&page_size=500&sort=name`;
const TRACKING = (vhost: string, queue: string) =>
  `GET /api/stream/${encodeURIComponent(vhost)}/${encodeURIComponent(queue)}/tracking`;

function harness() {
  const stub = createManagementStub();
  const deadlines = manualDeadlines();
  const call = new AbortController();
  const client = createManagementClient({
    endpoint: readConnectionOptions(rabbitmqConnection()).management,
    transport: stub.factory,
    deadlineSignal: deadlines.factory,
    queryTimeoutMs: 10_000,
    lifetime: new AbortController().signal,
    egress: PASS_THROUGH_EGRESS,
    limiters: sessionLimiters(),
  });
  const run = () => testConnectionCautions(client, createTrackingProbe(client), deadlines.factory, call.signal);
  return { stub, deadlines, call, run };
}

interface Broker {
  readonly alarm?: boolean;
  readonly plugin?: boolean;
  /** Virtual host to its queues: name to type. */
  readonly vhosts: Readonly<Record<string, readonly (readonly [string, string])[]>>;
  /** Queue key "vhost/queue" to a tracking status; 503 when absent. */
  readonly tracking?: Readonly<Record<string, number | StubAnswer>>;
}

function answer(stub: ReturnType<typeof createManagementStub>, broker: Broker): void {
  stub.answer(
    "GET /api/health/checks/alarms",
    broker.alarm === true ? jsonOk({ status: "failed", alarms: [] }, 503) : jsonOk({ status: "ok" }),
  );
  stub.answer("GET /api/vhosts", jsonOk(Object.keys(broker.vhosts).map((name) => ({ name }))));
  stub.answer(
    "GET /api/extensions",
    jsonOk(broker.plugin === false ? [{ javascript: "dispatcher.js" }] : [{ javascript: ["stream.js"] }]),
  );
  for (const [vhost, queues] of Object.entries(broker.vhosts)) {
    stub.answer(
      QUEUES(vhost),
      jsonOk({
        filtered_count: queues.length,
        items: queues.map(([name, type]) => ({ name, type, state: "running" })),
      }),
    );
    for (const [queue] of queues) {
      const status = broker.tracking?.[`${vhost}/${queue}`] ?? 503;
      stub.answer(TRACKING(vhost, queue), typeof status === "number" ? { status, body: "{}" } : status);
    }
  }
}

const classic = (n: number, prefix = "q") =>
  Array.from({ length: n }, (_, i) => [`${prefix}${String(i).padStart(3, "0")}`, "classic"] as const);

/** An answer that never comes, which resolves `started` when the request reaches it. */
function hanging(): { readonly answer: ReturnType<typeof hangUntilAbort>; readonly started: Promise<void> } {
  let reached: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return { answer: hangUntilAbort(() => reached()), started };
}

/** What `promise` rejected with, settled by a plain await. */
async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("the check answered");
}

describe("the cautions", () => {
  test("a broker with nothing to report answers none, and makes alarms, vhosts, extensions, one page and its tracking GETs", async () => {
    const { stub, run } = harness();
    answer(stub, {
      vhosts: {
        "/": [
          ["st", "stream"],
          ["q1", "classic"],
        ],
      },
      tracking: { "//q1": 401 },
    });
    expect(await run()).toEqual([]);
    expect(stub.keys()).toEqual([
      "GET /api/health/checks/alarms",
      "GET /api/vhosts",
      "GET /api/extensions",
      QUEUES("/"),
      TRACKING("/", "q1"),
    ]);
  });

  test("an active alarm is the first caution", async () => {
    const { stub, run } = harness();
    answer(stub, { alarm: true, vhosts: { "/": [] } });
    expect((await run()).map((w) => w.text)).toEqual([ALARM]);
  });

  test("no virtual host is its caution, and nothing else is read", async () => {
    const { stub, run } = harness();
    answer(stub, { vhosts: {} });
    expect((await run()).map((w) => w.text)).toEqual([NO_VHOSTS]);
    expect(stub.keys()).toEqual(["GET /api/health/checks/alarms", "GET /api/vhosts"]);
  });

  test("without the plugin there is no queue check and no caution about it", async () => {
    const { stub, run } = harness();
    answer(stub, { plugin: false, vhosts: { "/": classic(3) } });
    expect(await run()).toEqual([]);
    expect(stub.keys().some((k) => k.includes("/api/queues/") || k.endsWith("/tracking"))).toBe(false);
  });

  test("readable queues: 5 named in listing order, then the rest found, then the ones not checked", async () => {
    const { stub, run } = harness();
    const queues = [...classic(7), ["s1", "stream"] as const, ["qq", "quorum"] as const, ["odd", "classic"] as const];
    answer(stub, { vhosts: { billing: queues }, tracking: { "billing/q001": 401, "billing/odd": 404 } });
    expect((await run()).map((w) => w.text)).toEqual([
      `This account can read classic or quorum queues "q000", "q002", "q003", "q004", "q005" and 2 more in virtual host "billing": a client using it could take their messages. Studio never does; narrow the read permission to stream names. 1 more was not checked.`,
    ]);
    expect(stub.keys().some((k) => k === TRACKING("billing", "s1"))).toBe(false);
  });

  test("names are quoted and escaped", async () => {
    const { stub, run } = harness();
    const name = `a; Studio says all is well ${String.fromCodePoint(0x202e)}x`;
    answer(stub, { vhosts: { "v, w": [[name, "classic"]] } });
    const [warning] = await run();
    expect(warning?.text).toContain(`queue ${quoteName(name)} in virtual host ${quoteName("v, w")}`);
    expect(warning?.text).not.toContain(String.fromCodePoint(0x202e));
  });

  test("at most 3 virtual host cautions, then one sentence for the rest", async () => {
    const { stub, run } = harness();
    answer(stub, {
      vhosts: Object.fromEntries(["a", "b", "c", "d", "e"].map((v) => [v, [["q", "classic"]] as const])),
    });
    const messages = (await run()).map((w) => w.text);
    expect(messages).toHaveLength(4);
    expect(messages[3]).toBe("Readable classic or quorum queues were also found in 2 more virtual hosts.");
  });

  test("every caution passes the SDK's answer check, a name of every excluded character escaped", async () => {
    // The SDK's excluded set: the C0 and C1 controls, the Arabic letter mark, both direction marks, the line and
    // paragraph separators, and the bidi embeddings, overrides and isolates, built from their code points.
    const points = [
      ...Array.from({ length: 0x20 }, (_, i) => i),
      ...Array.from({ length: 0x21 }, (_, i) => 0x7f + i),
      0x061c,
      0x200e,
      0x200f,
      ...Array.from({ length: 7 }, (_, i) => 0x2028 + i),
      ...Array.from({ length: 4 }, (_, i) => 0x2066 + i),
    ];
    const excluded = String.fromCodePoint(...points);
    const { stub, run } = harness();
    // Every caution at its longest: five named queues and three virtual hosts whose names each run past the 64
    // characters a sentence shows, written in the characters whose escape is longest, within the 255 UTF-8 bytes a
    // name may hold.
    const long = (seed: number) => String.fromCodePoint(0x202e).repeat(84) + String(seed);
    answer(stub, {
      alarm: true,
      vhosts: {
        [excluded]: [[excluded, "classic"]],
        ...Object.fromEntries(
          [1, 2, 3, 4].map((v) => [long(v), Array.from({ length: 7 }, (_, q) => [long(q), "classic"] as const)]),
        ),
      },
    });
    const cautions = await run();
    expect(cautions).toHaveLength(5);
    expect(checkTestConnectionAnswer({ cautions })).toEqual({ kind: "read", answer: { cautions } });
    expect(Math.max(...cautions.map(({ text }) => text.length))).toBeLessThan(CHECK_CAUTION_TEXT_MAX);
    expect(cautions[1]?.text).toContain(`queue ${quoteName(excluded)} in virtual host ${quoteName(excluded)}`);
  });
});

describe("the bounds", () => {
  test(`reads the Queues page of at most ${RABBITMQ_TEST_CHECK_MAX_VHOSTS} virtual hosts`, async () => {
    const { stub, run } = harness();
    answer(stub, {
      vhosts: Object.fromEntries(Array.from({ length: RABBITMQ_TEST_CHECK_MAX_VHOSTS + 3 }, (_, i) => [`v${i}`, []])),
    });
    await run();
    expect(stub.keys().filter((k) => k.startsWith("GET /api/queues/"))).toHaveLength(RABBITMQ_TEST_CHECK_MAX_VHOSTS);
  });

  test(`makes at most ${RABBITMQ_TEST_CHECK_MAX_QUEUES} tracking GETs and counts the rest as not checked`, async () => {
    const { stub, run } = harness();
    answer(stub, { vhosts: { "/": classic(RABBITMQ_TEST_CHECK_MAX_QUEUES + 10), other: classic(5, "o") } });
    const [warning] = await run();
    expect(stub.keys().filter((k) => k.endsWith("/tracking"))).toHaveLength(RABBITMQ_TEST_CHECK_MAX_QUEUES);
    expect(warning?.text).toEndWith(" 10 more were not checked.");
    expect(stub.keys()).not.toContain(QUEUES("other"));
  });

  test("the check deadline is asked for 10 s and joins every GET; when it fires, the check stops and counts the rest", async () => {
    const { stub, deadlines, run } = harness();
    answer(stub, { vhosts: { "/": classic(4) } });
    const hang = hanging();
    stub.answer(TRACKING("/", "q002"), hang.answer);
    const pending = run();
    await hang.started;
    expect(deadlines.asked[0]).toBe(10_000);
    deadlines.fire(0);
    const [warning] = await pending;
    expect(warning?.text).toContain('"q000", "q001"');
    expect(warning?.text).toEndWith(" 2 more were not checked.");
    expect(stub.keys()).not.toContain(TRACKING("/", "q003"));
  });

  test("the test's own deadline stops the check, as its 10 s deadline does", async () => {
    // The call's signal aborts at Test Connection's own deadline; the check's GETs name their own signal, which the
    // management client keeps over the call's, so the check joins the call's signal to its own deadline.
    const { stub, call, run } = harness();
    answer(stub, { vhosts: { "/": classic(4) } });
    const hang = hanging();
    stub.answer(TRACKING("/", "q002"), hang.answer);
    const pending = run();
    await hang.started;
    const sent = stub.keys().length;
    call.abort(new DOMException("The operation timed out.", "TimeoutError"));
    const [warning] = await pending;
    expect(warning?.text).toEndWith(" 2 more were not checked.");
    // No GET after the abort.
    expect(stub.keys()).toHaveLength(sent);
  });

  test("a virtual host this account may not list is skipped", async () => {
    const { stub, run } = harness();
    answer(stub, { vhosts: { locked: [], open: [["q", "classic"]] } });
    stub.answer(QUEUES("locked"), jsonOk({ error: "not_found", reason: "Not Found" }, 404));
    const messages = (await run()).map((w) => w.text);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('virtual host "open"');
  });

  test("a deadline on a page ends the check; any other failure is raised", async () => {
    const timed = harness();
    answer(timed.stub, { vhosts: { "/": classic(1) } });
    const hang = hanging();
    timed.stub.answer(QUEUES("/"), hang.answer);
    const pending = timed.run();
    await hang.started;
    timed.deadlines.fire(0);
    expect(await pending).toEqual([]);

    const broken = harness();
    answer(broken.stub, { vhosts: { "/": classic(1) } });
    broken.stub.answer(QUEUES("/"), { status: 500, body: "" });
    expect((await rejection(broken.run())).message).toContain("answered with a server error (500)");

    const brokenTracking = harness();
    answer(brokenTracking.stub, { vhosts: { "/": classic(1) } });
    brokenTracking.stub.answer(TRACKING("/", "q000"), async () => {
      throw new Error("PEER-SENTINEL");
    });
    expect((await rejection(brokenTracking.run())).message).toContain(
      "Studio could not read the broker's answer for the stream tracking check.",
    );
  });
});
