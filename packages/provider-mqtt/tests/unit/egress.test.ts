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
 * resolver's own not-found error, so the case cannot wait on a resolver that is slow to say so.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createServer, type LookupFunction, type Server, type Socket } from "node:net";
import { MqttSessionError, readTopics } from "../../src/session";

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

/** A lookup that answers 127.0.0.1 for whatever name it is handed, recording each name. */
function loopbackLookup(called: string[]): LookupFunction {
  return (hostname, options, callback) => {
    called.push(hostname);
    if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
    else callback(null, "127.0.0.1", 4);
  };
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
      await settled(readTopics({ host: "pinned.test", port, tls, dialTimeoutMs: 2_000, lookup: egress.lookup }));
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
    await settled(readTopics({ host: "127.0.0.1", port, tls: false, dialTimeoutMs: 2_000, lookup: egress.lookup }));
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
      const atLiteral = await settled(
        readTopics({ host: "127.0.0.1", port, tls, dialTimeoutMs: 2_000, lookup: before.lookup }),
      );
      expect(atLiteral).toBe(thrown);

      const answered = new Error(randomUUID());
      const through = service(() => (_hostname, _options, callback) => callback(answered, "", 0));
      const atName = await settled(
        readTopics({ host: "pinned.test", port, tls, dialTimeoutMs: 2_000, lookup: through.lookup }),
      );
      expect(atName).toBe(answered);
      expect({ tls, accepted: accepted() }).toEqual({ tls, accepted: 0 });
    }
  });

  test("a name the resolver does not know is a broker that could not be reached, over TCP and TLS", async () => {
    // Studio's checked lookup hands a resolver error to the socket as the resolver gave it, so the service here answers
    // a lookup that fails as the resolver fails for a name under .invalid, which RFC 6761 reserves so that no resolver
    // answers it.
    for (const tls of [false, true]) {
      const egress = service(() => notFoundLookup());
      const failure = await settled(
        readTopics({ host: "no-such-broker.invalid", port: 1883, tls, dialTimeoutMs: 5_000, lookup: egress.lookup }),
      );
      expect(failure).toBeInstanceOf(MqttSessionError);
      const { category, message } = failure as MqttSessionError;
      expect({ tls, category, message }).toEqual({
        tls,
        category: "unreachable",
        message: "The broker could not be reached: getaddrinfo ENOTFOUND no-such-broker.invalid",
      });
    }
  });

  test("a dial handed no egress service is refused by the package's own sentence before any socket", async () => {
    const { port, accepted } = await listener();
    const refused = await settled(readTopics({ host: "127.0.0.1", port, tls: false, dialTimeoutMs: 2_000 }));
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toBe(
      "This connection was handed no egress service, so the broker is not dialled: Studio's host hands one on every call.",
    );
    expect(accepted()).toBe(0);
  });
});
