/**
 * The tree and the source, held to the legacy provider's own answers: `legacy-tree-answers.json` is what the legacy
 * RabbitMQ provider answered through Studio's legacy bridge at the parent of the move (a2b360bb6), over the recorded
 * management captures of 4.3.6 (a ledger generator ran it; each case keeps the request, the answer or the refusal's
 * kind and sentence, and the management GETs it sent). The implementation's tree and source run here over the same
 * captures, in the same order on one session per capture, so the listing memo the describe reads is the same.
 *
 * The implementation is called as the host calls it after its own checks; the host's checks of a request's shape are
 * the SDK's, held by its own tests. Test Connection's check is called through the served record, as Studio's host calls
 * it on the session a test opened.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { RABBITMQ_AGENT_STREAM_COLUMNS } from "../../src/agent-metadata-read";
import { SYSTEM_CLOCK } from "../../src/limits";
import { rabbitmqProviderImpl } from "../../src/provider";
import legacy from "../fixtures/legacy-tree-answers.json" with { type: "json" };
import { type CaptureSet, loadManagementCapture, stubAnswers } from "../helpers/captures";
import { createManagementStub, jsonOk } from "../helpers/management-stub";
import { AGENT_METADATA, callContext, openContext, served } from "../helpers/served";

interface Case {
  readonly capture: string;
  readonly request: Record<string, unknown>;
  readonly answer?: unknown;
  readonly refusal?: { readonly kind: string; readonly message: string };
  readonly gets: readonly string[];
}

/** The kind a thrown error carries, as the host reads it, and its sentence. */
function refusalOf(error: unknown): { kind: unknown; message: string } {
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as { kind?: unknown } | undefined;
  return { kind: record?.kind, message: (error as Error).message };
}

describe("the tree and the source", () => {
  test("every tree and source request answers as the legacy provider answered it through the legacy bridge", async () => {
    const cases = legacy.cases as unknown as readonly Case[];
    expect(cases.length).toBeGreaterThan(30);
    const byCapture = Map.groupBy(cases, (each) => each.capture);
    for (const [capture, group] of byCapture) {
      const stub = createManagementStub(stubAnswers(loadManagementCapture(legacy.captureSet as CaptureSet, capture)));
      // The generator's clock read 0, so the counts' sample time is the epoch on both sides.
      const impl = rabbitmqProviderImpl({
        managementTransport: stub.factory,
        clock: { ...SYSTEM_CLOCK, now: () => 0 },
      });
      // oxlint-disable-next-line no-await-in-loop -- one session per capture, its requests in the generator's order.
      const { handle } = await impl.open(openContext({ connection: { amqpPort: "" } }));
      for (const each of group) {
        const sent = stub.requests.length;
        let outcome: { answer?: unknown; refusal?: unknown };
        try {
          const answer =
            "source" in each.request
              ? // oxlint-disable-next-line no-await-in-loop -- the requests run in the generator's order.
                await impl.objects?.source?.(handle, each.request.source as never, callContext())
              : // oxlint-disable-next-line no-await-in-loop -- the requests run in the generator's order.
                await impl.objects?.tree?.(handle, each.request as never, callContext());
          outcome = { answer: JSON.parse(JSON.stringify(answer)) };
        } catch (error) {
          outcome = { refusal: refusalOf(error) };
        }
        const gets = stub.requests.slice(sent).map((request) => `${request.path}?${request.query}`);
        expect({ capture, request: each.request, ...outcome, gets }).toEqual({
          capture,
          request: each.request,
          ...(each.refusal === undefined ? { answer: each.answer } : { refusal: each.refusal }),
          gets: [...each.gets],
        });
      }
      // oxlint-disable-next-line no-await-in-loop -- each capture's session closes before the next opens.
      await impl.close(handle, callContext());
    }
  });

  test("an agent-mode session describes a stream with the agent read's columns", async () => {
    const stub = createManagementStub(stubAnswers(loadManagementCapture("4.3.6", "session-studio-reader")));
    const impl = rabbitmqProviderImpl({ managementTransport: stub.factory });
    const { handle } = await impl.open(openContext({ connection: { amqpPort: "" }, policy: AGENT_METADATA }));
    const one = await impl.objects?.tree?.(
      handle,
      { action: "describe", path: ["/", "st-orders"], kind: "stream" },
      callContext(),
    );
    expect(one).toEqual({
      detail: { path: ["/", "st-orders"], columns: RABBITMQ_AGENT_STREAM_COLUMNS, indexes: [], foreignKeys: [] },
    });
    const many = (await impl.objects?.tree?.(
      handle,
      { action: "describeMany", container: ["/"], kind: "stream" },
      callContext(),
    )) as unknown as {
      details: { columns: unknown }[];
    };
    expect(many.details.length).toBeGreaterThan(0);
    for (const detail of many.details) expect(detail.columns).toEqual(RABBITMQ_AGENT_STREAM_COLUMNS);
    await impl.close(handle, callContext());
  });
});

describe("Test Connection's check", () => {
  const QUEUES = (vhost: string) =>
    `GET /api/queues/${encodeURIComponent(vhost)}?columns=name,type,state,messages,messages_ready,messages_unacknowledged&disable_stats=true&enable_queue_totals=true&page=1&page_size=500&sort=name`;

  test("Test Connection's own checks: alarms, vhosts, extensions, the Queues pages and the tracking GETs", async () => {
    const stub = createManagementStub({
      "GET /api/whoami": jsonOk({ name: "studio-reader", tags: ["management"] }),
      "GET /api/overview?columns=rabbitmq_version,product_name": jsonOk({
        rabbitmq_version: "4.3.6",
        product_name: "RabbitMQ",
      }),
      "GET /api/health/checks/alarms": jsonOk({ status: "ok" }),
      "GET /api/vhosts": jsonOk([{ name: "/" }, { name: "billing" }]),
      "GET /api/extensions": jsonOk([{ javascript: ["stream.js"] }]),
      [QUEUES("/")]: jsonOk({
        filtered_count: 2,
        items: [
          { name: "st-orders", type: "stream", state: "running" },
          { name: "orders", type: "classic", state: "running" },
        ],
      }),
      [QUEUES("billing")]: jsonOk({ filtered_count: 1, items: [{ name: "ledger", type: "quorum", state: "running" }] }),
      "GET /api/stream/%2F/orders/tracking": { status: 401, body: "{}" },
      "GET /api/stream/billing/ledger/tracking": { status: 503, body: "{}" },
    });
    const record = served(rabbitmqProviderImpl({ managementTransport: stub.factory }) as never);
    const { handle } = await record.open(openContext({ connection: { amqpPort: "" } }));
    const since = stub.requests.length;
    const answer = await record.testConnection?.check?.(handle, callContext(15_000));
    expect(answer).toEqual({
      cautions: [
        {
          text: 'This account can read classic or quorum queue "ledger" in virtual host "billing": a client using it could take its messages. Studio never does; narrow the read permission to stream names.',
        },
      ],
    });
    expect(stub.keys().slice(since)).toEqual([
      "GET /api/health/checks/alarms",
      "GET /api/vhosts",
      "GET /api/extensions",
      QUEUES("/"),
      "GET /api/stream/%2F/orders/tracking",
      QUEUES("billing"),
      "GET /api/stream/billing/ledger/tracking",
    ]);
    await record.close(handle, callContext());
  });

  test("an unexpected broker failure during the check rises as the boundary's error, which Studio answers as its own caution", async () => {
    const stub = createManagementStub({
      "GET /api/whoami": jsonOk({ name: "studio-reader", tags: ["management"] }),
      "GET /api/overview?columns=rabbitmq_version,product_name": jsonOk({
        rabbitmq_version: "4.3.6",
        product_name: "RabbitMQ",
      }),
      "GET /api/health/checks/alarms": { status: 500, body: "" },
    });
    const record = served(rabbitmqProviderImpl({ managementTransport: stub.factory }) as never);
    const { handle } = await record.open(openContext({ connection: { amqpPort: "" } }));
    let thrown: unknown;
    try {
      await record.testConnection?.check?.(handle, callContext(15_000));
    } catch (error) {
      thrown = error;
    }
    expect(refusalOf(thrown).kind).toBe("connection");
    expect(refusalOf(thrown).message).toContain("answered with a server error (500)");
    await record.close(handle, callContext());
  });
});
