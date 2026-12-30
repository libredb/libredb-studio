/**
 * A JSON list held as deflated text until its answer is sent (`jsonAnswer` in ./json-answer.ts).
 *
 * Each item becomes text as it is added, so the caller can let go of the values, and the text is deflated in parts:
 * what such a list holds, the descriptions of a schema's tables, repeats itself, and takes a tenth of its size or less
 * then. Each part is inflated as it is sent, so an answer costs little while its client takes it.
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { HeldJson } from "./json-answer";

/** About how much text one part holds. */
const PART_CHARACTERS = 65_536;

/** After how many parts the event loop has a turn: about a mebibyte of text, written in a few milliseconds. */
const PARTS_A_TURN = 16;

/** Deflate's level. The highest ones take twice the time and save little of what is left. */
const LEVEL = 3;

/** A part of the text: deflated, in a buffer of its own size, and how many bytes it has inflated. */
interface HeldPart {
  readonly deflated: Buffer;
  readonly bytes: number;
}

export class HeldList extends HeldJson {
  readonly #parts: HeldPart[] = [];
  /** The text that is no part yet, with the bracket the list opens with. */
  #text = "[";
  #before = "";

  /** What the list's parts take in memory. */
  get heldBytes(): number {
    return this.#parts.reduce((bytes, { deflated }) => bytes + deflated.buffer.byteLength, 0);
  }

  /** Adds `items`, each as its JSON, and gives the event loop a turn now and then. */
  async add(items: Iterable<unknown>): Promise<void> {
    for (const item of items) {
      this.#text += this.#before + JSON.stringify(item);
      this.#before = ",";
      if (this.#text.length < PART_CHARACTERS) continue;
      this.#parts.push(heldPart(this.#text));
      this.#text = "";
      // oxlint-disable-next-line no-await-in-loop -- the turn is what this waits for.
      if (this.#parts.length % PARTS_A_TURN === 0) await nextTurn();
    }
  }

  override *json(): Iterable<string | Uint8Array> {
    // One buffer that has room for the whole part, where zlib would fill several small ones and join them.
    for (const { deflated, bytes } of this.#parts) yield inflateRawSync(deflated, { chunkSize: bytes + 1 });
    yield `${this.#text}]`;
  }
}

/** `text` as a part. What zlib answers is a slice of a larger buffer, which the part would keep, so it is copied. */
function heldPart(text: string): HeldPart {
  const inflated = Buffer.from(text);
  const slice = deflateRawSync(inflated, { level: LEVEL });
  const deflated = Buffer.allocUnsafeSlow(slice.length);
  slice.copy(deflated);
  return { deflated, bytes: inflated.length };
}
