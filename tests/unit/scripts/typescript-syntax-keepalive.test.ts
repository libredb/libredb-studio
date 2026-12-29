/**
 * A stopped Go runtime can hold `tsc --api` at its blocking stdin read until another message arrives
 * (microsoft/TypeScript#65871). This stand-in answers a parse or close only when such a message arrives, so the
 * regression does not depend on winning that runtime race.
 */
import { beforeEach, expect, mock, test } from "bun:test";

let pings = 0;
let closed = false;
let closeWaitsForPing = false;
let answerParse: (() => void) | undefined;
let answerClose: (() => void) | undefined;

class StdinWaitingAPI {
  readonly client = {
    apiRequest: async (method: string): Promise<string> => {
      if (method !== "ping") throw new Error(`unexpected request: ${method}`);
      pings++;
      answerParse?.();
      answerClose?.();
      return "pong";
    },
  };

  getCanonicalFileName(file: string): string {
    return file;
  }

  createSourceFile(): Promise<{
    readonly sourceFile: { readonly fileName: string };
    dispose(): Promise<void>;
  }> {
    return new Promise((resolve) => {
      answerParse = () =>
        resolve({
          sourceFile: { fileName: "awake.ts" },
          dispose: async () => {},
        });
    });
  }

  async close(): Promise<void> {
    if (!closeWaitsForPing) {
      closed = true;
      return;
    }
    return new Promise((resolve) => {
      answerClose = () => {
        closed = true;
        resolve();
      };
    });
  }
}

beforeEach(() => {
  pings = 0;
  closed = false;
  closeWaitsForPing = false;
  answerParse = undefined;
  answerClose = undefined;
});

mock.module("typescript/async", () => ({ API: StdinWaitingAPI }));
const { withSyntaxParser } = await import("../../../scripts/typescript-syntax.mjs");

/** Runs `operation` but does not leave an unanswered fake compiler holding the test to Bun's much longer limit. */
async function withDeadline<T>(operation: Promise<T>): Promise<T> {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => reject(new Error("the compiler received no message while it was unanswered")), 2000);
  });
  try {
    return await Promise.race([operation, expired]);
  } finally {
    clearTimeout(deadline);
  }
}

test("a parse unanswered until the compiler receives another message is woken by a ping", async () => {
  const tree = await withDeadline(
    withSyntaxParser((parser) => parser.parse("awake.ts", "export const awake = true;\n")),
  );
  expect<string>(tree.fileName).toBe("awake.ts");
  expect(pings).toBeGreaterThan(0);
  expect(closed).toBe(true);
});

test("a close unanswered until the compiler receives another message is woken by a ping", async () => {
  closeWaitsForPing = true;
  await withDeadline(withSyntaxParser(async () => {}));
  expect(pings).toBeGreaterThan(0);
  expect(closed).toBe(true);
});
