import { describe, test, expect } from "bun:test";
import { encodeText, createSSEParser, withStreamFailure } from "@/lib/llm/utils/streaming";

// ============================================================================
// Helpers: decode one chunk, and read all chunks from a ReadableStream
// ============================================================================

const decodeText = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

async function readAllChunks(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  let result = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    result += decodeText(value);
  }
  return result;
}

async function pipeSSE(input: string): Promise<string> {
  const parser = createSSEParser();
  const inputStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encodeText(input));
      controller.close();
    },
  });
  const outputStream = inputStream.pipeThrough(parser);
  return readAllChunks(outputStream);
}

// ============================================================================
// encodeText
// ============================================================================

describe("encodeText", () => {
  test("converts string to Uint8Array", () => {
    const result = encodeText("hello");
    expect(result).toBeInstanceOf(Uint8Array);
    expect(result.length).toBeGreaterThan(0);
  });
});

describe("encodeText roundtrip", () => {
  test("roundtrip preserves the string", () => {
    const original = "Hello, World! 123 @#$";
    const encoded = encodeText(original);
    const decoded = decodeText(encoded);
    expect(decoded).toBe(original);
  });

  test("roundtrip handles unicode characters", () => {
    const original = "Merhaba dunya";
    const encoded = encodeText(original);
    const decoded = decodeText(encoded);
    expect(decoded).toBe(original);
  });
});

// ============================================================================
// createSSEParser
// ============================================================================

describe("createSSEParser", () => {
  test("parses OpenAI-format SSE data line and extracts content", async () => {
    const input = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n';
    const output = await pipeSSE(input);
    expect(output).toBe("hello");
  });

  test("handles [DONE] marker without producing output", async () => {
    const input = 'data: {"choices":[{"delta":{"content":"hi"}}]}\ndata: [DONE]\n\n';
    const output = await pipeSSE(input);
    expect(output).toBe("hi");
  });

  test("skips malformed JSON lines", async () => {
    const input = 'data: not-valid-json\ndata: {"choices":[{"delta":{"content":"ok"}}]}\n\n';
    const output = await pipeSSE(input);
    expect(output).toBe("ok");
  });

  test("handles multiple data chunks and concatenates content", async () => {
    const input = [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}',
      'data: {"choices":[{"delta":{"content":" World"}}]}',
      "data: [DONE]",
      "",
    ].join("\n");

    const output = await pipeSSE(input);
    expect(output).toBe("Hello World");
  });

  test('skips comment lines starting with ":"', async () => {
    const input = [": this is a comment", 'data: {"choices":[{"delta":{"content":"content"}}]}', ""].join("\n");

    const output = await pipeSSE(input);
    expect(output).toBe("content");
  });

  test("skips empty lines", async () => {
    const input = ["", 'data: {"choices":[{"delta":{"content":"value"}}]}', "", ""].join("\n");

    const output = await pipeSSE(input);
    expect(output).toBe("value");
  });

  test("skips data lines whose JSON is not an object", async () => {
    const input = ["data: null", 'data: "plain string"', 'data: {"choices":[{"delta":{"content":"obj"}}]}', ""].join(
      "\n",
    );

    const output = await pipeSSE(input);
    expect(output).toBe("obj");
  });

  test("a character cut between two chunks of the response reaches the content whole", async () => {
    const event = encodeText('data: {"choices":[{"delta":{"content":"müşteri 日本"}}]}\n\n');
    const outputs = new Set<string>();
    for (let cut = 1; cut < event.length; cut++) {
      const response = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(event.slice(0, cut));
          controller.enqueue(event.slice(cut));
          controller.close();
        },
      });
      outputs.add(await readAllChunks(response.pipeThrough(createSSEParser())));
    }
    expect([...outputs]).toEqual(["müşteri 日本"]);
  });

  test("two responses read at once do not share a cut character", async () => {
    const event = encodeText('data: {"choices":[{"delta":{"content":"日"}}]}\n\n');
    const cut = event.indexOf(encodeText("日")[0]!) + 1;
    const parsers = [createSSEParser(), createSSEParser()];
    const outputs = parsers.map((parser) => readAllChunks(parser.readable));
    const writers = parsers.map((parser) => parser.writable.getWriter());
    for (const part of [event.slice(0, cut), event.slice(cut)]) {
      for (const writer of writers) await writer.write(part);
    }
    for (const writer of writers) await writer.close();
    expect(await Promise.all(outputs)).toEqual(["日", "日"]);
  });

  test("skips data lines where delta has no content field", async () => {
    const input = ['data: {"choices":[{"delta":{}}]}', 'data: {"choices":[{"delta":{"content":"real"}}]}', ""].join(
      "\n",
    );

    const output = await pipeSSE(input);
    expect(output).toBe("real");
  });
});

// ============================================================================
// streamFromAsyncIterable
// ============================================================================

import { streamFromAsyncIterable, createStreamFromSSEResponse } from "@/lib/llm/utils/streaming";

describe("streamFromAsyncIterable", () => {
  test("transforms async iterable items into stream chunks", async () => {
    async function* generate() {
      yield "hello";
      yield " world";
    }

    const stream = streamFromAsyncIterable(generate(), (item) => encodeText(item));
    const output = await readAllChunks(stream);
    expect(output).toBe("hello world");
  });

  test("skips null transform results", async () => {
    async function* generate() {
      yield "keep";
      yield "skip";
      yield "also-keep";
    }

    const stream = streamFromAsyncIterable(generate(), (item) => (item === "skip" ? null : encodeText(item)));
    const output = await readAllChunks(stream);
    expect(output).toBe("keepalso-keep");
  });

  test("handles empty iterable", async () => {
    async function* generate(): AsyncGenerator<string> {
      // empty
    }

    const stream = streamFromAsyncIterable(generate(), (item) => encodeText(item));
    const output = await readAllChunks(stream);
    expect(output).toBe("");
  });

  test("handles error in iterable", async () => {
    async function* generate() {
      yield "ok";
      throw new Error("iteration error");
    }

    const stream = streamFromAsyncIterable(generate(), (item) => encodeText(item));
    const reader = stream.getReader();

    // First chunk should be 'ok'
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(decodeText(first.value!)).toBe("ok");

    // Next read should error
    try {
      await reader.read();
      expect(true).toBe(false);
    } catch (error) {
      expect((error as Error).message).toBe("iteration error");
    }
  });

  test("stops consuming null-transform items after cancellation", async () => {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    let pulled = 0;
    let transformed = 0;
    async function* generate() {
      try {
        for (let i = 0; i < 200; i++) {
          pulled += 1;
          if (i > 0) await resume.promise;
          yield i;
        }
      } finally {
        finished.resolve();
      }
    }
    const stream = streamFromAsyncIterable(generate(), () => {
      transformed += 1;
      started.resolve();
      return null;
    });
    const reader = stream.getReader();
    const pendingRead = reader.read();
    await started.promise;
    // Cancel before EOF, while the next item is suspended.
    await reader.cancel();
    resume.resolve();
    await finished.promise;

    expect(await pendingRead).toEqual({ done: true, value: undefined });
    expect(pulled).toBe(2);
    expect(transformed).toBe(1);
  });

  test("stops consuming enqueueing items after cancellation", async () => {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    let pulled = 0;
    async function* generate() {
      try {
        for (let i = 0; i < 200; i++) {
          pulled += 1;
          if (i > 0) await resume.promise;
          yield `item-${i}`;
        }
      } finally {
        finished.resolve();
      }
    }
    const stream = streamFromAsyncIterable(generate(), (item) => {
      started.resolve();
      return encodeText(item);
    });
    const reader = stream.getReader();
    const first = await reader.read();
    expect(decodeText(first.value!)).toBe("item-0");
    // Cancel before EOF, while the next item is suspended.
    await reader.cancel();
    resume.resolve();
    await finished.promise;

    expect(pulled).toBe(2);
  });

  test("propagates real TypeErrors mentioning closed", async () => {
    const failure = new TypeError("Cannot read properties of undefined (reading 'closed')");
    async function* generate() {
      yield "item";
    }
    const stream = streamFromAsyncIterable(generate(), () => {
      throw failure;
    });
    const reader = stream.getReader();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("reader did not settle")), 1000);
    });
    try {
      await expect(Promise.race([reader.read(), timeout])).rejects.toBe(failure);
    } finally {
      clearTimeout(timer);
      await reader.cancel().catch(() => {});
    }
  });
});

// ============================================================================
// createStreamFromSSEResponse
// ============================================================================

describe("createStreamFromSSEResponse", () => {
  test("parses SSE response body and extracts content", async () => {
    const sseData = [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" World"}}]}\n\n',
      "data: [DONE]\n\n",
    ].join("");

    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encodeText(sseData));
        controller.close();
      },
    });

    const response = new Response(body);
    const stream = createStreamFromSSEResponse(response, "openai");
    const output = await readAllChunks(stream);
    expect(output).toBe("Hello World");
  });

  test("throws LLMStreamError when body is null", () => {
    const response = new Response(null);
    // Force body to be null
    Object.defineProperty(response, "body", { value: null });

    expect(() => createStreamFromSSEResponse(response, "openai")).toThrow("Response body is empty");
  });
});

// ============================================================================
// SSE Parser flush behavior
// ============================================================================

describe("createSSEParser flush", () => {
  test("flushes remaining buffered data", async () => {
    // Send data without trailing newline — should be flushed
    const input = 'data: {"choices":[{"delta":{"content":"flushed"}}]}';
    const output = await pipeSSE(input);
    expect(output).toBe("flushed");
  });

  test("flush ignores [DONE] in buffer", async () => {
    const input = "data: [DONE]";
    const output = await pipeSSE(input);
    expect(output).toBe("");
  });

  test("flush ignores malformed JSON in buffer", async () => {
    const input = "data: {invalid-json}";
    const output = await pipeSSE(input);
    expect(output).toBe("");
  });
});

// ============================================================================
// withStreamFailure
// ============================================================================

test("withStreamFailure asks for nothing before its reader does", async () => {
  let asked = 0;
  const source = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        asked += 1;
        controller.enqueue(encodeText(`${asked}`));
      },
    },
    { highWaterMark: 0 },
  );
  const reader = withStreamFailure(source, (error) => error).getReader();
  await Bun.sleep(1);
  expect(asked).toBe(0);
  expect(decodeText((await reader.read()).value!)).toBe("1");
  await Bun.sleep(1);
  expect(asked).toBe(1);
});
