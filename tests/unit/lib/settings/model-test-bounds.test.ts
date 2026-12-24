/**
 * A model server that never stops sending, asked by the model test (src/lib/settings/model-test.ts) in a Node child with
 * a bounded heap: the SDK keeps what it reads, so without the limit on the answer the child ends at its heap limit
 * within seconds (tests/helpers/bounded-node-child.ts). The server runs in the child too and counts what it sent.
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
  readonly sentMiB: number;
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
    const frame = JSON.stringify({ choices: [{ index: 0, delta: { content: "x".repeat(65_536) } }] });
    const piece = name === "stream" ? `data: ${frame}\n\n` : "x".repeat(65_536);
    let sent = 0;
    const closed = Promise.withResolvers<void>();
    const pour = (response: ServerResponse): void => {
      while (!response.destroyed) {
        sent += piece.length;
        if (!response.write(piece)) return void response.once("drain", () => pour(response));
      }
    };
    const server = createServer((request, response) => {
      request.resume();
      response.once("close", closed.resolve);
      response.writeHead(name === "stream" ? 200 : 500, { "content-type": "text/event-stream" });
      pour(response);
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
    return { answer, sentMiB: Math.round(sent / 1_048_576) };
  },
  heapLimitMiB: 256,
  caseBudgetMs: CASE_BUDGET_MS,
});

beforeAll(() => child.build());
afterAll(() => child.remove());

describe("an answer longer than 16 MiB ends the test", () => {
  test.each(["stream", "refusal"])(
    "%s",
    async (name) => {
      const { answer, sentMiB } = await child.run<Report>(name);
      expect(answer?.result).toBe("unreachable");
      expect(answer?.status).toBe(name === "stream" ? undefined : 500);
      expect(sentMiB).toBeGreaterThanOrEqual(16);
      expect(sentMiB).toBeLessThan(64);
    },
    CHILD_START_ALLOWANCE_MS + CASE_BUDGET_MS + 5_000,
  );
});
