import { describe, expect, mock, test } from "bun:test";
import { readTextStream } from "@/lib/llm/utils/read-text-stream";

const TEXT = "müşteri 日本";

/** A reader over `bytes` cut into chunks of `size`, and whether it was cancelled. */
function cutInto(bytes: Uint8Array, size: number) {
  const cancel = mock(() => {});
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
      controller.close();
    },
    cancel,
  });
  return { reader: stream.getReader(), cancel };
}

describe("readTextStream", () => {
  test.each([1, 2, 3, 5])("a character cut between chunks of %d bytes is handed on whole", async (size) => {
    const seen: string[] = [];
    const { reader } = cutInto(new TextEncoder().encode(TEXT), size);
    expect(await readTextStream(reader, (text) => void seen.push(text))).toBe(TEXT);
    expect(seen.at(-1)).toBe(TEXT);
    expect(seen.filter((text) => !TEXT.startsWith(text))).toEqual([]);
  });

  test("an answer that ends inside a character keeps a replacement character for it", async () => {
    const seen: string[] = [];
    const { reader } = cutInto(new TextEncoder().encode("日本").slice(0, 5), 5);
    expect(await readTextStream(reader, (text) => void seen.push(text))).toBe("日\uFFFD");
    expect(seen).toEqual(["日", "日\uFFFD"]);
  });

  test("the end of an answer hands nothing on again", async () => {
    const onText = mock((_text: string) => {});
    await readTextStream(cutInto(new TextEncoder().encode("done"), 4).reader, onText);
    expect(onText.mock.calls).toEqual([["done"]]);
  });

  test("an answer nobody wants any more is cancelled, hands nothing more on and is null", async () => {
    const seen: string[] = [];
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const cancel = mock(() => {});
    const stream = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c), cancel });
    let wanted = true;
    const answer = readTextStream(
      stream.getReader(),
      (text) => void seen.push(text),
      () => wanted,
    );
    controller!.enqueue(new TextEncoder().encode("one"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    wanted = false;
    controller!.enqueue(new TextEncoder().encode("two"));
    expect(await answer).toBeNull();
    expect(seen).toEqual(["one"]);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
