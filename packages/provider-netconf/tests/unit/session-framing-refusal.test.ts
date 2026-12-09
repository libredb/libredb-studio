/**
 * A request whose framed text cannot be sent leaves the session as it found it.
 *
 * End-of-message framing cannot carry a body that already holds `]]>]]>` (RFC 6242 section 4.3),
 * so `frame()` refuses one. The real request builder cannot produce that text today, so this file
 * replaces it with one that does. That replacement is process-wide in bun, which is why the case
 * lives in its own file. What it holds: the refusal happens before the session takes the request
 * as in flight, so the next request on the same session is sent rather than refused as busy. A request that waited its
 * turn behind another is refused the same way when its turn comes, and the turn after it is still taken.
 */
import { mock, test } from "bun:test";
import { expectBe, expectTruthy } from "../helpers/assertions";
import { untimed } from "../helpers/time";
import { QueryError } from "../../src/kinds";
import { EOM } from "../../src/framing";
import * as requests from "../../src/requests";

const realBuildRpc = requests.buildRpc;
let unframeable = true;
const unframeableIds = new Set<number>();
mock.module("../../src/requests", () => ({
  ...requests,
  buildRpc: (request: requests.NetconfRequest, messageId: number): string =>
    unframeable || unframeableIds.has(messageId)
      ? `<rpc message-id="${messageId}"><get>]]>]]></get></rpc>`
      : realBuildRpc(request, messageId),
}));

const { NetconfSession } = await import("../../src/session");

class FakeTransport {
  written: string[] = [];
  private data: ((chunk: string) => void) | null = null;
  write(text: string): void {
    this.written.push(text);
  }
  onData(handler: (chunk: string) => void): void {
    this.data = handler;
  }
  onClose(): void {}
  onError(): void {}
  end(): void {}
  close(): void {}
  send(chunk: string): void {
    this.data?.(chunk);
  }
}

test("a request refused by end-of-message framing leaves the session free for the next one", async () => {
  const transport = new FakeTransport();
  const opening = NetconfSession.open(
    transport,
    {
      maxMessageBytes: 1024 * 1024,
      maxBufferBytes: 4 * 1024 * 1024,
      helloMs: 500,
      requestMs: 5_000,
      closeMs: 500,
    },
    untimed(),
  );
  transport.send(
    `<hello xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><capabilities><capability>urn:ietf:params:netconf:base:1.0</capability></capabilities><session-id>7</session-id></hello>${EOM}`,
  );
  const { session } = await opening;
  const written = transport.written.length;

  const refused = await Promise.resolve()
    .then(() => session.request({ operation: "get" }, untimed()))
    .catch((e: unknown) => e);
  expectTruthy(refused instanceof QueryError);
  expectBe(transport.written.length, written, "a refused request writes nothing");

  unframeable = false;
  const reply = session.request({ operation: "get" }, untimed());
  expectBe(transport.written.length, written + 1, "the next request is sent");
  const sent = transport.written[written] ?? "";
  const id = /message-id="(\d+)"/.exec(sent)?.[1];
  transport.send(
    `<rpc-reply xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="${id}"><data/></rpc-reply>${EOM}`,
  );
  expectTruthy((await reply).includes("<data"));
});

test("a request refused by end-of-message framing when its turn comes rejects its caller, and the next turn is sent", async () => {
  unframeable = false;
  const transport = new FakeTransport();
  const opening = NetconfSession.open(
    transport,
    {
      maxMessageBytes: 1024 * 1024,
      maxBufferBytes: 4 * 1024 * 1024,
      helloMs: 500,
      requestMs: 5_000,
      closeMs: 500,
    },
    untimed(),
  );
  transport.send(
    `<hello xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><capabilities><capability>urn:ietf:params:netconf:base:1.0</capability></capabilities><session-id>7</session-id></hello>${EOM}`,
  );
  const { session } = await opening;

  const first = session.request({ operation: "get" }, untimed());
  const firstId = Number(/message-id="(\d+)"/.exec(transport.written.at(-1) ?? "")?.[1]);
  const waiting = session.request({ operation: "get" }, untimed()).catch((e: unknown) => e);
  const after = session.request({ operation: "get" }, untimed());
  unframeableIds.add(firstId + 1);
  const written = transport.written.length;

  transport.send(
    `<rpc-reply xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="${firstId}"><data/></rpc-reply>${EOM}`,
  );
  expectTruthy((await first).includes("<data"));
  expectTruthy((await waiting) instanceof QueryError);
  expectBe(transport.written.length, written + 1, "the refused turn writes nothing and the turn after it is sent");
  const sent = transport.written[written] ?? "";
  const id = /message-id="(\d+)"/.exec(sent)?.[1];
  expectBe(id, String(firstId + 2), "the turn after the refused one is the one sent");
  transport.send(
    `<rpc-reply xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="${id}"><data/></rpc-reply>${EOM}`,
  );
  expectTruthy((await after).includes("<data"));
});
