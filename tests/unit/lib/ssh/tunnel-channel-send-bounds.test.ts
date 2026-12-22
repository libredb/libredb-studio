/**
 * A channel of the forward that can no longer send must end its own loopback connection and the tunnel, never the
 * process (#3812).
 *
 * ssh2 encrypts each packet synchronously inside the call that sends it, and the channel's calls run in stream
 * callbacks (a pipe's write, a 'finish', a read after a drain) where nothing above them catches a throw. Each case
 * opens a real tunnel to ssh2's own `Server`, breaks the session cipher's `encrypt`, and drives one of the sends.
 *
 * The regression ends the process, so every case runs in a child, and on Node, which the standalone server runs on.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import type { AddressInfo, Server as NetServer, Socket } from "node:net";
import type { ClientChannel, Connection } from "ssh2";
import { boundedChild, CHILD_START_ALLOWANCE_MS } from "../../../helpers/bounded-node-child";

const REPO = path.resolve(import.meta.dir, "../../../..");
const CASE_BUDGET_MS = 6_000;

interface Deps {
  readonly createSSHTunnel: typeof import("@/lib/ssh/tunnel").createSSHTunnel;
  readonly hasTunnel: typeof import("@/lib/ssh/tunnel").hasTunnel;
  readonly logger: { warn: (message: string) => void; error: (message: string, error?: unknown) => void };
  readonly Client: typeof import("ssh2").Client;
  readonly Server: typeof import("ssh2").Server;
  readonly utils: typeof import("ssh2").utils;
  readonly connect: typeof import("node:net").connect;
  readonly createServer: typeof import("node:net").createServer;
  readonly randomUUID: typeof import("node:crypto").randomUUID;
}

interface Report {
  /** Whether the loopback connection the send belonged to was closed. */
  readonly loopbackClosed: boolean;
  /** Whether the bastion saw the SSH connection close. */
  readonly sessionClosed: boolean;
  readonly pooled: boolean;
  /** What a new connection to the loopback endpoint meets. */
  readonly redial: string;
  readonly warnings: string[];
  readonly errors: string[];
}

/** One send of the channel per name, each made after the session's cipher broke. */
async function runCase(deps: Deps, name: string): Promise<Report> {
  const { createSSHTunnel, hasTunnel, logger, Client, Server, utils, connect, createServer, randomUUID } = deps;
  const warnings: string[] = [];
  const errors: string[] = [];
  logger.warn = (message) => void warnings.push(message);
  logger.error = (message) => void errors.push(message);

  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const settles = async (condition: () => boolean) => {
    const deadline = Date.now() + 2_000;
    while (!condition() && Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop -- a poll: each wait follows the check before it.
      await wait(10);
    }
    return condition();
  };
  const listen = (server: { listen: NetServer["listen"]; address: NetServer["address"] }) =>
    new Promise<number>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
    });

  // The channel and the cipher of the one session, taken where the tunnel asks for its channel.
  type Internals = { _protocol: { _cipher: { encrypt: () => void } } };
  type ChannelInternals = ClientChannel & { _chunk?: Buffer; _waitChanDrain: boolean; incoming: { window: number } };
  let session: Internals | null = null;
  let channel: ChannelInternals | null = null;
  const forwardOut = Client.prototype.forwardOut;
  Client.prototype.forwardOut = function (srcIP, srcPort, dstIP, dstPort, callback) {
    session = this as unknown as Internals;
    return forwardOut.call(this, srcIP, srcPort, dstIP, dstPort, (error, stream) => {
      channel = stream as ChannelInternals;
      callback!(error, stream);
    });
  };

  let farEndReceived = 0;
  let farEndReads: () => void = () => {};
  const farEnd = createServer((socket) => {
    socket.on("error", () => {});
    farEndReads = () => {
      socket.on("data", (chunk) => {
        farEndReceived += chunk.length;
      });
    };
    socket.write(name === "window-adjust" ? Buffer.alloc(8 * 1024 * 1024) : "hello");
  });
  const farEndPort = await listen(farEnd);

  let sessionClosed = false;
  const key = utils.generateKeyPairSync("ecdsa", { bits: 256 });
  const bastion = new Server({ hostKeys: [key.private] }, (client: Connection) => {
    client.on("close", () => {
      sessionClosed = true;
    });
    client.on("error", () => {});
    client.on("authentication", (ctx) => ctx.accept());
    client.on("tcpip", (accept, _reject, info) => {
      const accepted = accept();
      const upstream = connect(info.destPort, info.destIP);
      upstream.on("error", () => {});
      accepted.on("error", () => {});
      accepted.pipe(upstream).pipe(accepted);
    });
  });
  const bastionPort = await listen(bastion);

  const tunnel = await createSSHTunnel(
    "channel-send",
    {
      enabled: true,
      host: "127.0.0.1",
      port: bastionPort,
      username: "studio",
      authMethod: "password",
      password: randomUUID(),
    },
    "127.0.0.1",
    farEndPort,
  );

  let loopbackClosed = false;
  const loopback: Socket = connect(tunnel.localPort, "127.0.0.1");
  loopback.on("error", () => {});
  loopback.on("close", () => {
    loopbackClosed = true;
  });
  await new Promise((resolve) => loopback.once("readable", resolve));
  // Past the 2 MiB window, so a write of the channel waits for credit. ssh2 keeps the chunk that waited, even after it
  // was sent, and while it holds one Channel.close() waits for a 'finish'. That never comes while a write is waiting or
  // after one threw, so the close node makes after a throw in `_write` or `_read` sends nothing and reports nothing.
  if (name === "data" || name === "window-adjust") {
    const sent = 32 * 1024 * 1024;
    loopback.write(Buffer.alloc(sent));
    if (!(await settles(() => channel!._chunk !== undefined))) throw new Error("the channel never waited for credit");
    if (name === "data") {
      farEndReads();
      if (!(await settles(() => farEndReceived === sent))) throw new Error("the far end did not get the first bytes");
    }
  }
  // Long enough, with the client not reading, for the far end's bytes to fill the channel and stall it.
  if (name === "window-adjust") {
    await settles(() => channel!._waitChanDrain && channel!.incoming.window === 0);
    if (!channel!._waitChanDrain) throw new Error("the channel never stalled");
  }

  session!._protocol._cipher.encrypt = () => {
    throw new Error("injected cipher failure");
  };

  if (name === "eof") {
    loopback.resume();
    loopback.end();
  } else if (name === "close") {
    loopback.resetAndDestroy();
  } else if (name === "data") {
    loopback.resume();
    loopback.write("ping");
  } else if (name === "window-adjust") {
    loopback.resume();
  } else {
    // The read node schedules once an extended data packet arrived. The channel's stderr shares its window, so on a
    // stalled channel that read sends the window adjust.
    loopback.resume();
    channel!._waitChanDrain = true;
    channel!.incoming.window = 1;
    channel!.stderr.read(0);
  }

  await settles(() => loopbackClosed && sessionClosed);
  // Time for a throw left in a later callback to end the process.
  await wait(50);

  const redial = await new Promise<string>((resolve) => {
    const socket = connect(tunnel.localPort, "127.0.0.1");
    socket.on("connect", () => resolve("accepted"));
    socket.on("error", (error: NodeJS.ErrnoException) => resolve(String(error.code)));
  });
  return { loopbackClosed, sessionClosed, pooled: hasTunnel("channel-send"), redial, warnings, errors };
}

const child = boundedChild({
  label: "tunnel-channel-send",
  imports: [
    { from: path.join(REPO, "src/lib/ssh/tunnel.ts"), names: ["createSSHTunnel", "hasTunnel"] },
    { from: path.join(REPO, "src/lib/logger.ts"), names: ["logger"] },
    { from: path.join(REPO, "node_modules/ssh2/lib/index.js"), names: ["Client", "Server", "utils"] },
    { from: "node:net", names: ["connect", "createServer"] },
    { from: "node:crypto", names: ["randomUUID"] },
  ],
  runCase,
  // ssh2's optional addon, which no install script builds under bun and the bundler cannot resolve. ssh2 catches this
  // throw and goes on without it, as it does in an install.
  stubs: [
    {
      specifier: "../build/Release/cpufeatures.node",
      source: 'throw new Error("cpu-features is not built"); export {};',
    },
  ],
  heapLimitMiB: 256,
  caseBudgetMs: CASE_BUDGET_MS,
});

beforeAll(() => child.build());
afterAll(() => child.remove());

describe("a forwarded connection whose channel can no longer send", () => {
  for (const [name, when] of [
    ["eof", "the loopback client ends"],
    ["close", "the loopback client resets"],
    ["data", "the loopback client writes"],
    ["window-adjust", "a stalled loopback client reads again"],
    ["stderr-window-adjust", "node reads the stderr of a stalled channel"],
  ]) {
    test(
      `closes that connection and the tunnel, and not the process, on ${name}: ${when}`,
      async () => {
        const report = await child.run<Report>(name);

        expect(report).toEqual({
          loopbackClosed: true,
          sessionClosed: true,
          pooled: false,
          redial: "ECONNREFUSED",
          warnings: [
            expect.stringMatching(
              /^SSH tunnel for channel-send to 127\.0\.0\.1:\d+ closed: .*injected cipher failure$/,
            ),
          ],
          errors: [],
        });
      },
      CHILD_START_ALLOWANCE_MS + CASE_BUDGET_MS + 2_000,
    );
  }
});
