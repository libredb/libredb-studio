/**
 * Reads a streamed text answer to its end and hands `onText` the text so far each time it grows. One decoder reads the
 * whole answer, so a character whose bytes arrive in two chunks stays whole, and an answer that ends inside a character
 * shows a replacement character for it.
 *
 * `isWanted` is asked after each read. Once it answers false the stream is cancelled, nothing more is handed on and the
 * result is null, so a part of an answer is never taken for the whole of it.
 */
export async function readTextStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onText: (text: string) => void,
  isWanted: () => boolean = () => true,
): Promise<string | null> {
  const decoder = new TextDecoder();
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (!isWanted()) {
      await reader.cancel();
      return null;
    }
    const piece = decoder.decode(value, { stream: !done });
    if (piece) {
      text += piece;
      onText(text);
    }
    if (done) return text;
  }
}
