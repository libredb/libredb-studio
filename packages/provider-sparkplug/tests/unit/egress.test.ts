/**
 * The dial's egress: the session reaches a socket only through the lookup the egress service answers for the host it
 * dials, and a refusal of that service reaches the read as the very object the service raised.
 *
 * Studio's host hands every call a socket egress service whose `lookup(host)` throws its refusal for an address literal
 * its rule refuses and otherwise answers the lookup the socket dials through; the rule itself is Studio's and is held by
 * Studio's own tests. Here the service is a stand-in that records what it is asked and answers as each case needs, and
 * a loopback listener counts what reached it, so every case runs on this machine and sends nothing to a broker.
 *
 * A socket calls its `lookup` for a name and never for an address literal, since the runtime checks the host for an
 * address before any lookup (measured on Node 24.22.1 and Bun 1.4.4 by the egress service's own change; the check is
 * the runtime's JavaScript, the same on every platform), which is why the literal case expects the service asked and
 * its lookup not called.
 *
 * No case asks this machine's resolver: a name no resolver knows is answered by a lookup that fails at once with the
 * resolver's own not-found error, so the case cannot wait on a resolver that is slow to say so, which is a different
 * outcome, held by its own case.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createServer, type LookupFunction, type Server, type Socket } from "node:net";
import { readOnce, type SessionOptions } from "../../src/session";

const servers: Server[] = [];
afterAll(() => {
  for (const server of servers) server.close();
});

/** A loopback listener that closes every connection it accepts, counting them. */
async function listener(): Promise<{ readonly port: number; readonly accepted: () => number }> {
  let accepted = 0;
  const server = createServer((socket: Socket) => {
    accepted += 1;
    socket.on("error", () => {});
    socket.destroy();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as { port: number }).port, accepted: () => accepted };
}

/** A stand-in egress service: it records each host it is asked for and answers `answer(host)`. */
function service(answer: (host: string) => LookupFunction): {
  readonly lookup: (host: string) => LookupFunction;
  readonly asked: string[];
} {
  const asked: string[] = [];
  return {
    lookup: (host) => {
      asked.push(host);
      return answer(host);
    },
    asked,
  };
}

/** A lookup that answers 127.0.0.1 for whatever name it is handed, recording each name. */
function loopbackLookup(called: string[]): LookupFunction {
  return (hostname, options, callback) => {
    called.push(hostname);
    if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
    else callback(null, "127.0.0.1", 4);
  };
}

/**
 * A lookup that fails at once as `dns.lookup` fails for a name no resolver knows: `getaddrinfo ENOTFOUND <name>`, with
 * the `code`, `syscall` and `hostname` Node sets on it (its `errno` is the platform's number, which nothing here reads).
 * `syscall: "getaddrinfo"` is what the session reads to tell the resolver's own error from a refusal of the service.
 */
function notFoundLookup(): LookupFunction {
  return (hostname, _options, callback) =>
    callback(
      Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
        code: "ENOTFOUND",
        syscall: "getaddrinfo",
        hostname,
      }),
      "",
      0,
    );
}

/** A lookup that never answers, as a resolver that does not answer within the read's window. */
const silentLookup: LookupFunction = () => {};

/** One read of `host`:`port`, its window two seconds, so a listener that never answers cannot hold a case longer. */
function read(
  host: string,
  port: number,
  tls: boolean,
  lookup?: SessionOptions["lookup"],
): ReturnType<typeof readOnce> {
  return readOnce({
    host,
    port,
    filters: ["spBv1.0/#"],
    windowMs: 2_000,
    maxMessages: 10,
    maxBytes: 1_024,
    ...(tls ? { tls: { rejectUnauthorized: true, identity: host } } : {}),
    ...(lookup === undefined ? {} : { lookup }),
  });
}

/** What a read settles as: the value it rejected with, or "resolved". */
async function settled(read: Promise<unknown>): Promise<unknown> {
  try {
    await read;
    return "resolved";
  } catch (error) {
    return error;
  }
}

describe("the dial's egress service", () => {
  test("the dial asks the egress service for the host it dials and hands the socket the lookup it answers", async () => {
    for (const tls of [false, true]) {
      const { port, accepted } = await listener();
      const called: string[] = [];
      const egress = service(() => loopbackLookup(called));
      await settled(read("pinned.test", port, tls, egress.lookup));
      // `pinned.test` is a name no resolver knows, so reaching the listener by it proves the socket dialled the
      // address the service's lookup answered.
      expect({ tls, asked: egress.asked, called, accepted: accepted() }).toEqual({
        tls,
        asked: ["pinned.test"],
        called: ["pinned.test"],
        accepted: 1,
      });
    }
    const { port, accepted } = await listener();
    const called: string[] = [];
    const egress = service(() => loopbackLookup(called));
    await settled(read("127.0.0.1", port, false, egress.lookup));
    expect({ asked: egress.asked, called, accepted: accepted() }).toEqual({
      asked: ["127.0.0.1"],
      called: [],
      accepted: 1,
    });
  });

  test("a refusal of the egress service reaches the read unchanged, before any socket or through the socket's error", async () => {
    for (const tls of [false, true]) {
      const { port, accepted } = await listener();
      const thrown = new Error(randomUUID());
      const before = service(() => {
        throw thrown;
      });
      const atLiteral = await settled(read("127.0.0.1", port, tls, before.lookup));
      expect(atLiteral).toBe(thrown);

      const answered = new Error(randomUUID());
      const through = service(() => (_hostname, _options, callback) => callback(answered, "", 0));
      const atName = await settled(read("pinned.test", port, tls, through.lookup));
      expect(atName).toBe(answered);
      expect({ tls, accepted: accepted() }).toEqual({ tls, accepted: 0 });
    }
  });

  test("a name the resolver does not know is a dial that failed, over TCP and TLS", async () => {
    // Studio's checked lookup hands a resolver error to the socket as the resolver gave it, so the service here answers
    // a lookup that fails as the resolver fails for a name under .invalid, which RFC 6761 reserves so that no resolver
    // answers it.
    for (const tls of [false, true]) {
      const egress = service(() => notFoundLookup());
      const outcome = await read("no-such-broker.invalid", 1883, tls, egress.lookup);
      expect({
        tls,
        endReason: outcome.endReason,
        handshook: outcome.handshook,
        transportErrorCode: outcome.transportErrorCode,
      }).toEqual({
        tls,
        endReason: "dial-failed",
        handshook: false,
        transportErrorCode: "ENOTFOUND",
      });
    }
  });

  test("a name whose lookup never answers ends on the read's time budget, not as a dial that failed, over TCP and TLS", async () => {
    // Both reads at once, so the case waits one two-second window and not two.
    const outcomes = await Promise.all(
      [false, true].map(async (tls) => {
        const egress = service(() => silentLookup);
        const outcome = await read("silent-broker.invalid", 1883, tls, egress.lookup);
        return { tls, endReason: outcome.endReason, handshook: outcome.handshook };
      }),
    );
    expect(outcomes).toEqual([
      { tls: false, endReason: "time-budget", handshook: false },
      { tls: true, endReason: "time-budget", handshook: false },
    ]);
  });

  test("a dial handed no egress service is refused by the package's own sentence before any socket", async () => {
    const { port, accepted } = await listener();
    const refused = await settled(read("127.0.0.1", port, false));
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toBe(
      "This connection was handed no egress service, so the broker is not dialled: Studio's host hands one on every call.",
    );
    expect(accepted()).toBe(0);
  });
});
