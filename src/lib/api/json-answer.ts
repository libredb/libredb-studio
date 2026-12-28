/**
 * A JSON answer sent a piece at a time, each piece made once its client asked for it.
 *
 * What is large in the body of such an answer stands in it as `HeldJson`, a form of its own that writes its JSON as it
 * is sent, so the answer never stands in memory as values nor as one text. What it holds is let go of once nobody takes
 * it any more: when the last piece was taken, when the client left, or when the client took next to nothing for
 * `STALLED_ANSWER_MS`. The status is stated before the first piece, so an answer that breaks off is a 200 whose body
 * ends early.
 */
import { logger } from "@/lib/logger";

/**
 * How long a client may take to ask for the next piece before its answer is broken off. The system takes several pieces
 * at once to send, so what counts as taking is about a mebibyte in that time on a common connection.
 */
export const STALLED_ANSWER_MS = 60_000;

/** The least one piece of an answer holds, its last aside. */
const PIECE_BYTES = 32_768;

const STALLED = "An answer was broken off: its client took next to nothing of it for a minute";

const BROKEN_OFF = "The answer broke off before its end.";

/** Something large in the body of an answer, held in a form of its own. */
export abstract class HeldJson {
  /** Its JSON, in parts of about 64 KiB, each made as it is taken. */
  abstract json(): Iterable<string | Uint8Array>;
}

/** The answer of one request. */
interface JsonAnswerOptions {
  /** The request's signal. */
  readonly signal: AbortSignal;
  /** What a stalled client and a failure to write are logged under. */
  readonly route: string;
  /** Called once, when nothing of the body is taken any more. */
  readonly over?: () => void;
}

/** The response of `body`: its JSON, each `HeldJson` in it written out. */
export function jsonAnswer(body: object, { signal, route, over = () => {} }: JsonAnswerOptions): Response {
  return new Response(piecesUntil(signal, inPieces(body), over, route), {
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * The body of a response that sends `pieces`, each once its client asked for it, and calls `over` once it asks for no
 * more: after the last one, or once `signal` aborts, the client closes the response, or it stalls.
 */
function piecesUntil(
  signal: AbortSignal,
  pieces: Iterator<Uint8Array, void>,
  over: () => void,
  route: string,
): ReadableStream<Uint8Array> {
  let stall: ReturnType<typeof setTimeout> | undefined;
  /** Breaks the response off, once there is one. */
  let breakOff = (): void => {};
  const ended = (): void => {
    clearTimeout(stall);
    signal.removeEventListener("abort", breakOff);
    over();
  };
  const waits = (): void => {
    stall = setTimeout(() => {
      logger.warn(STALLED, { route });
      breakOff();
    }, STALLED_ANSWER_MS);
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        breakOff = () => {
          ended();
          // An abort: the server logs no failure of its own, and ends the connection once what it wrote last was taken.
          controller.error(new DOMException(BROKEN_OFF, "AbortError"));
        };
        if (signal.aborted) return breakOff();
        signal.addEventListener("abort", breakOff, { once: true });
        waits();
      },
      pull(controller) {
        clearTimeout(stall);
        try {
          const { done, value } = pieces.next();
          if (done === true) {
            ended();
            controller.close();
            return;
          }
          controller.enqueue(value);
          waits();
        } catch (error) {
          logger.error("An answer could not be written", error, { route });
          breakOff();
        }
      },
      cancel: ended,
    },
    // Nothing is written ahead of the client.
    { highWaterMark: 0 },
  );
}

/** The JSON of `body` as bytes, in pieces of about `PIECE_BYTES`, so that a small answer is one. */
function* inPieces(body: object): Generator<Uint8Array, void, undefined> {
  let text = "";
  let parts: Uint8Array[] = [];
  let size = 0;
  const gather = (part: Uint8Array): void => {
    if (part.length > 0) parts.push(part);
    size += part.length;
  };
  /** The parts gathered as one piece; a held part that stands alone goes as it is. */
  const piece = (): Uint8Array => (parts.length === 1 ? (parts[0] as Uint8Array) : Buffer.concat(parts));
  for (const next of jsonParts(body)) {
    if (typeof next === "string") {
      text += next;
      if (size + text.length < PIECE_BYTES) continue;
    }
    gather(Buffer.from(text));
    text = "";
    if (typeof next !== "string") gather(next);
    if (size < PIECE_BYTES) continue;
    yield piece();
    parts = [];
    size = 0;
  }
  gather(Buffer.from(text));
  yield piece();
}

/** The JSON of `value`, part by part: what it holds as it is written out, a list item by item, anything else at once. */
function* jsonParts(value: unknown): Generator<string | Uint8Array, void, undefined> {
  if (value instanceof HeldJson) {
    yield* value.json();
  } else if (Array.isArray(value)) {
    let before = "[";
    for (const item of value) {
      yield before;
      yield* jsonParts(item ?? null);
      before = ",";
    }
    yield before === "[" ? "[]" : "]";
  } else if (holdsJson(value)) {
    let before = "{";
    for (const [name, member] of Object.entries(value)) {
      if (member === undefined) continue;
      yield `${before}${JSON.stringify(name)}:`;
      yield* jsonParts(member);
      before = ",";
    }
    yield "}";
  } else {
    yield JSON.stringify(value);
  }
}

/** Whether `value` is an object with a `HeldJson` in it, at any depth. */
function holdsJson(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  return value instanceof HeldJson || Object.values(value).some(holdsJson);
}
