/**
 * The accept signal the egress tests wait on before they say a dial reached a server.
 *
 * A client's dial settles when its own socket connects, and the server's connection callback may run on a later turn of
 * the event loop (macOS delivers it so, Linux mostly does not), so a count read straight after the dial can still be 0.
 * Here the server's accept is held behind a gate the test opens, which is that later turn made certain on any platform.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { connect, createServer, type Server } from "node:net";
import { acceptCount } from "../helpers/accepts";

const servers: Server[] = [];
afterAll(() => {
  for (const server of servers) server.close();
});

/** A loopback server whose connection callback records its accept only once `gate` resolves. */
async function heldServer(gate: Promise<void>) {
  const accepts = acceptCount();
  const server = createServer((socket) => {
    socket.on("error", () => {});
    void gate.then(() => {
      accepts.accept();
      socket.destroy();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as { port: number }).port, accepts };
}

/** A client dial to `port` that settles when the client's socket connects, as the Modbus dial does. */
async function dialled(port: number) {
  const socket = connect({ host: "127.0.0.1", port });
  socket.on("error", () => {});
  await once(socket, "connect");
  return socket;
}

describe("the accept signal", () => {
  test("a count read straight after the dial misses an accept the server records on a later turn", async () => {
    let open = () => {};
    const { port, accepts } = await heldServer(new Promise<void>((resolve) => (open = resolve)));
    const socket = await dialled(port);
    // The egress tests read the count here before they waited on the accept, and macOS's CI read 0.
    expect(accepts.count()).toBe(0);
    open();
    socket.destroy();
  });

  test("waiting on the n-th accept holds until the server has recorded it", async () => {
    let open = () => {};
    const { port, accepts } = await heldServer(new Promise<void>((resolve) => (open = resolve)));
    const socket = await dialled(port);
    let reached = false;
    const waiting = accepts.reached(1).then(() => {
      reached = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(reached).toBe(false);
    open();
    await waiting;
    expect(accepts.count()).toBe(1);
    socket.destroy();
  });

  test("waiting on an accept already recorded resolves at once", async () => {
    const accepts = acceptCount();
    accepts.accept();
    await accepts.reached(1);
    expect(accepts.count()).toBe(1);
  });
});
