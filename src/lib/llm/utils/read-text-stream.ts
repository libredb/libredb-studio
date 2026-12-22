/**
 * Decodes a UTF-8 byte stream with a single streaming TextDecoder so multi-byte
 * characters split across chunk boundaries are preserved intact.
 */
export async function readTextStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onText: (accumulated: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const decoder = new TextDecoder();
  let full = "";

  while (true) {
    const { done, value } = await reader.read();
    if (signal?.aborted) return full;
    if (done) break;
    full += decoder.decode(value, { stream: true });
    onText(full);
  }

  full += decoder.decode();
  onText(full);
  return full;
}
