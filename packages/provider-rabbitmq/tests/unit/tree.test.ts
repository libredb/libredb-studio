/**
 * The tree and the source, held to the legacy provider's own answers: `legacy-tree-answers.json` is what the legacy
 * RabbitMQ provider answered through Studio's legacy bridge at the parent of the move (a2b360bb6), over the recorded
 * management captures of 4.3.6 (a ledger generator ran it; each case keeps the request, the answer or the refusal's
 * kind and sentence, and the management GETs it sent). The implementation's tree and source run here over the same
 * captures, in the same order on one session per capture, so the listing memo the describe reads is the same.
 *
 * The implementation is called as the host calls it after its own checks; the host's checks of a request's shape are
 * the SDK's, held by its own tests.
 */
import { describe, expect, test } from "bun:test";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { RABBITMQ_AGENT_STREAM_COLUMNS } from "../../src/agent-metadata-read";
import { SYSTEM_CLOCK } from "../../src/limits";
import { rabbitmqProviderImpl } from "../../src/provider";
import legacy from "../fixtures/legacy-tree-answers.json" with { type: "json" };
import { type CaptureSet, loadManagementCapture, stubAnswers } from "../helpers/captures";
import { createManagementStub } from "../helpers/management-stub";
import { AGENT_METADATA, callContext, openContext } from "../helpers/served";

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
