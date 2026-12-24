/**
 * A model server that sends too much, asked by the model test (src/lib/settings/model-test.ts) in a Node child with the
 * heap of the image and as much in it as a working Studio holds. The SDK keeps and parses what it reads, and nested
 * JSON takes many times its bytes, so without the limit on the answer the child ends at its heap limit within seconds
 * (tests/helpers/bounded-node-child.ts). The server runs in the child too and counts what it sent.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import type { ServerResponse } from "node:http";
import type { ModelTestAnswer } from "@/lib/settings/answer";
import type { testModel } from "@/lib/settings/model-test";
import { boundedChild, CHILD_START_ALLOWANCE_MS } from "../../../helpers/bounded-node-child";

const CASE_BUDGET_MS = 20_000;

interface Report {
  readonly answer: ModelTestAnswer | null;
  /** What the endless answers sent until the connection was closed. */
  readonly sentMiB: number;
  readonly live: number;
}

const child = boundedChild({
  label: "model-test-bounds",
  imports: [
    {
      from: path.join(import.meta.dir, "..", "..", "..", "..", "src", "lib", "settings", "model-test.ts"),
      names: ["testModel"],
    },
  ],
  runCase: async (deps: { readonly testModel: typeof testModel }, name: string): Promise<Report> => {
    const { createServer } = await import("node:http");
    // What a working Studio holds beside the test, about 100 MB of small objects.
    const live = Array.from({ length: 1_000_000 }, (_, at) => ({ at, text: `row ${at}` }));
    const [shape, status] = name.split(" ");
    const frame = JSON.stringify({ choices: [{ index: 0, delta: { content: "x".repeat(65_536) } }] });
    const endless = shape === "stream" ? `data: ${frame}\n\n` : "x".repeat(65_536);
    const depth = 7_000_000;
    // One JSON text of 14 MB that a parser takes, whole or as a frame of a stream.
    const nested = () => `{"error":${"[".repeat(depth)}${"]".repeat(depth)}}`;
    let sent = 0;
    const closed = Promise.withResolvers<void>();
    const pour = (response: ServerResponse): void => {
      while (!response.destroyed) {
        sent += endless.length;
        if (!response.write(endless)) return void response.once("drain", () => pour(response));
      }
    };
    const server = createServer((request, response) => {
      request.resume();
      response.once("close", closed.resolve);
      response.writeHead(Number(status), { "content-type": "text/event-stream" });
      if (shape === "word") return void response.end(JSON.stringify({ error: { message: "a".repeat(1_000_000) } }));
      if (shape !== "nested") return pour(response);
      response.end(status === "200" ? `data: ${nested()}\n\n` : nested());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as { readonly port: number };
    const texts: Record<string, string> = {
      LLM_PROVIDER: "custom",
      LLM_API_URL: `http://127.0.0.1:${address.port}/v1`,
      LLM_MODEL: "m",
    };
    const answer = await deps.testModel(
      (asked) => (texts[asked] === undefined ? { from: "default" } : { from: "store", text: texts[asked] }),
      { signal: new AbortController().signal, timeoutMs: 15_000 },
    );
    await closed.promise;
    return { answer, sentMiB: Math.round(sent / 1_048_576), live: live.length };
  },
  heapLimitMiB: 384,
  caseBudgetMs: CASE_BUDGET_MS,
});

beforeAll(() => child.build());
afterAll(() => child.remove());

describe("an answer longer than 1 MiB ends the test", () => {
  for (const name of ["stream 200", "refusal 500", "nested 500", "nested 400", "nested 200"]) {
    test(
      name,
      async () => {
        const { answer, sentMiB } = await child.run<Report>(name);
        // A refusal keeps its status, and with 400 it is one of the request also where its body was cut off.
        const result = name === "nested 400" ? "request-refused" : "unreachable";
        expect(answer?.result).toBe(result);
        expect(answer?.status).toBe(name.endsWith("200") ? undefined : Number(name.slice(-3)));
        expect(sentMiB).toBeLessThan(16);
      },
      CHILD_START_ALLOWANCE_MS + CASE_BUDGET_MS + 5_000,
    );
  }
});

// The message of a refusal is searched for the key, and Studio does nothing else meanwhile.
test(
  "a refusal of one long word is read before the time of the test is up",
  async () => {
    const { answer } = await child.run<Report>("word 400");
    expect(answer).toMatchObject({ result: "request-refused", status: 400 });
  },
  CHILD_START_ALLOWANCE_MS + CASE_BUDGET_MS + 5_000,
);
