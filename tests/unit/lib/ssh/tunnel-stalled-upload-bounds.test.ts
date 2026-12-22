/**
 * A loopback connection whose upload waits for window credit must be released when its channel closes.
 *
 * The pipe into the channel is paused then, so the tunnel's side of the connection never reads the client's end, and
 * without the release it keeps its file descriptor for as long as the process runs. An ordinary bastion restart during
 * a large upload is enough.
 *
 * The client here keeps its own side open after the tunnel's FIN, so its connection closes only when the tunnel
 * releases the socket. Each case runs against ssh2's own `Server` on Bun, in this process, and on Node, which the
 * standalone server runs on, in a bounded child.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import net, { type AddressInfo, type Socket } from "node:net";
import path from "node:path";
import { Server, utils, type Connection, type ServerChannel } from "ssh2";
import { closeSSHTunnel, createSSHTunnel } from "@/lib/ssh/tunnel";
import { boundedChild, CHILD_START_ALLOWANCE_MS } from "../../../helpers/bounded-node-child";

const REPO = path.resolve(import.meta.dir, "../../../..");
/** Above the two waits of a case, 5 s each. */
const CASE_BUDGET_MS = 12_000;

const deps = {
  createSSHTunnel,
  closeSSHTunnel,
  Server,
  utils,
  connect: net.connect,
  randomUUID: crypto.randomUUID,
};

/** Stalls an upload, ends its channel the way `name` says, and answers whether the client's connection closed. */
async function runCase(
  { createSSHTunnel, closeSSHTunnel, Server, utils, connect, randomUUID }: typeof deps,
  name: string,
): Promise<boolean> {
  const settles = async (condition: () => boolean) => {
    const deadline = Date.now() + 5_000;
    while (!condition() && Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop -- a poll: each wait follows the check before it.
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return condition();
  };

  let session: Connection | null = null;
  let channel: ServerChannel | null = null;
  const key = utils.generateKeyPairSync("ecdsa", { bits: 256 });
  const bastion = new Server({ hostKeys: [key.private] }, (client: Connection) => {
    session = client;
    client.on("error", () => {});
    client.on("authentication", (ctx) => ctx.accept());
    // Never read, so the channel's window fills and is not refilled.
    client.on("tcpip", (accept) => {
      channel = accept();
      channel.on("error", () => {});
    });
  });
  await new Promise<void>((resolve) => bastion.listen(0, "127.0.0.1", resolve));

  const id = `stalled-upload-${randomUUID()}`;
  const tunnel = await createSSHTunnel(
    id,
    {
      enabled: true,
      host: "127.0.0.1",
      port: (bastion.address() as AddressInfo).port,
      username: "studio",
      authMethod: "password",
      password: randomUUID(),
    },
    "127.0.0.1",
    5432,
  );

  let closed = false;
  const client = connect({ port: tunnel.localPort, host: "127.0.0.1", allowHalfOpen: true });
  client.on("error", () => {});
  client.on("close", () => {
    closed = true;
  });
  client.resume();
  client.write(Buffer.alloc(32 * 1024 * 1024));
  try {
    // The 2 MiB a channel may send before the bastion grants more.
    if (!(await settles(() => channel !== null && channel.readableLength >= 2 * 1024 * 1024))) {
      throw new Error("the upload never filled the channel's window");
    }
    const bastionSocket = (session as unknown as { _sock: Socket })._sock;
    if (name === "reset") bastionSocket.resetAndDestroy();
    else if (name === "fin") bastionSocket.end();
    else channel!.close();
    return await settles(() => closed);
  } finally {
    client.destroy();
    await closeSSHTunnel(id);
    bastion.close();
  }
}

const child = boundedChild({
  label: "tunnel-stalled-upload",
  imports: [
    { from: path.join(REPO, "src/lib/ssh/tunnel.ts"), names: ["createSSHTunnel", "closeSSHTunnel"] },
    { from: path.join(REPO, "node_modules/ssh2/lib/index.js"), names: ["Server", "utils"] },
    { from: "node:net", names: ["connect"] },
    { from: "node:crypto", names: ["randomUUID"] },
  ],
  runCase,
  // ssh2's optional addon, stubbed as in tunnel-channel-send-bounds.test.ts.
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

describe("a loopback connection whose upload is stalled is released", () => {
  for (const [name, how] of [
    ["reset", "the bastion's connection is reset"],
    ["fin", "the bastion's connection ends with a FIN"],
    ["channel-close", "the bastion closes the channel"],
  ]) {
    test(`on Bun when ${how}`, async () => expect(await runCase(deps, name)).toBe(true), CASE_BUDGET_MS);

    test(
      `on Node when ${how}`,
      async () => expect(await child.run<boolean>(name)).toBe(true),
      CHILD_START_ALLOWANCE_MS + CASE_BUDGET_MS + 2_000,
    );
  }
});
