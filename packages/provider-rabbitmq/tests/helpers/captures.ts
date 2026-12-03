/**
 * The recorded RabbitMQ answers under the package's `tests/fixtures/`, byte copies of Studio's recordings, and what
 * replays them.
 *
 * Studio's live evidence run ran the legacy provider against a pinned broker with two recording seams: the management
 * transport factory, whose every GET is kept with its status, content type and body text, and the AMQP dial, whose
 * every byte in both directions is kept. `tests/integration/rabbitmq-provider.test.ts` replays them through the served
 * record: the management answers through the management API stub, keyed by the stub's own `requestKey`, and the AMQP
 * server bytes through the fake peer.
 *
 * Every capture names the image, the digest, the broker version and the seed content hash it was taken from, and
 * expected outcomes are keyed by the directory, which is the pinned version (`4.3.6`, `4.2.9`) or `nightly`, never by
 * a version a broker reports. A capture built by hand rather than recorded carries `$built` with its reason.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { StubAnswer } from "./management-stub";

export type CaptureSet = "4.3.6" | "4.2.9" | "nightly";

export interface CaptureHeader {
  readonly image: string;
  readonly digest: string;
  readonly version: string;
  /** `seedHash()` of `tests/live/rabbitmq-seed.ts` when the broker was seeded. */
  readonly seed: string;
  readonly date: string;
  /** What ran, as whom: "connect() and the tree as studio-reader". */
  readonly surface: string;
}

export interface ManagementExchange {
  readonly method: "GET";
  /** The management API stub's key for this request, `requestKey` of the URL as sent. */
  readonly key: string;
  /** As sent: the Path prefix included, percent-encoding kept. */
  readonly path: string;
  /** The key's query: the pairs decoded and sorted, joined by "&"; empty when there is none. */
  readonly query: string;
  readonly status: number;
  readonly contentType: string | null;
  readonly body: string;
}

export interface ManagementCapture {
  readonly $captured: CaptureHeader;
  readonly $built?: string;
  readonly exchanges: readonly ManagementExchange[];
}

export interface AmqpCapture {
  readonly $captured: CaptureHeader;
  readonly $built?: string;
  /** The read request the provider ran. */
  readonly request: string;
  /** Every byte the broker sent on the connection, base64. */
  readonly serverBytes: string;
}

/** Resolved from this file's directory. */
const RABBITMQ_CAPTURES_ROOT = path.join(import.meta.dir, "../fixtures");

function read<T>(set: CaptureSet, kind: "management" | "amqp", name: string): T {
  return JSON.parse(readFileSync(path.join(RABBITMQ_CAPTURES_ROOT, set, kind, `${name}.json`), "utf8")) as T;
}

export const loadManagementCapture = (set: CaptureSet, name: string): ManagementCapture =>
  read(set, "management", name);
export const loadAmqpCapture = (set: CaptureSet, name: string): AmqpCapture => read(set, "amqp", name);

/** The capture's answers for `createManagementStub`, one per key, as the recording transport kept them. */
export function stubAnswers(capture: ManagementCapture): Record<string, StubAnswer> {
  const answers: Record<string, StubAnswer> = {};
  for (const exchange of capture.exchanges) {
    // The key the management API stub answers this exchange by, recorded with `requestKey` so the two never differ.
    const key = exchange.key;
    if (answers[key]) throw new Error(`${capture.$captured.surface}: ${key} is recorded twice`);
    answers[key] = { status: exchange.status, body: exchange.body, contentType: exchange.contentType ?? undefined };
  }
  return answers;
}

export interface SplitFrame {
  readonly type: number;
  readonly channel: number;
  readonly classId?: number;
  readonly methodId?: number;
  /** Offsets of the whole frame, header to frame-end, in the byte stream. */
  readonly start: number;
  readonly end: number;
}

/** Splits a server byte stream into frames, after the eight bytes of a protocol header if the stream starts with one. */
export function splitFrames(bytes: Uint8Array): SplitFrame[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frames: SplitFrame[] = [];
  let at = 0;
  while (at + 8 <= bytes.length) {
    const size = view.getUint32(at + 3);
    const end = at + 8 + size;
    if (end > bytes.length) break;
    const type = bytes[at];
    const method = type === 1 ? { classId: view.getUint16(at + 7), methodId: view.getUint16(at + 9) } : {};
    frames.push({ type, channel: view.getUint16(at + 1), ...method, start: at, end });
    at = end;
  }
  return frames;
}

/** The server bytes after `basic.consume-ok`, which the replay peer sends after its own handshake. */
export function bytesAfterConsumeOk(bytes: Uint8Array): Uint8Array {
  const consumeOk = splitFrames(bytes).find((frame) => frame.classId === 60 && frame.methodId === 21);
  if (!consumeOk) throw new Error("the capture holds no basic.consume-ok");
  return bytes.slice(consumeOk.end);
}

/** The last method frame the server sent, whole: the close a failure capture ends with. */
export function lastMethodFrame(bytes: Uint8Array): Uint8Array {
  const methods = splitFrames(bytes).filter((frame) => frame.type === 1);
  const last = methods[methods.length - 1];
  if (!last) throw new Error("the capture holds no method frame");
  return bytes.slice(last.start, last.end);
}

/** The base64 bytes of an AMQP capture. */
export const captureBytes = (capture: AmqpCapture): Uint8Array =>
  new Uint8Array(Buffer.from(capture.serverBytes, "base64"));
