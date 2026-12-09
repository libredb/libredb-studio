/**
 * Studio's close of a NETCONF session as the device receives it, over a real SSH connection on loopback.
 *
 * The device is ssh2's own `Server` (tests/helpers/ssh-server.ts), which replies to the close-session and then closes
 * the channel, as RFC 6242 section 5 requires a device to, and records the endings it receives from ssh2's documented
 * `debug` option. Studio's side is the package's own open: the real socket, the real SSH client and the real channel.
 *
 * The order is the point. libnetconf2, which the fixture device runs, polls for the client's channel end once it
 * answered a close-session, and a disconnect that arrives with the end reads to it as an error, so it logs "Timeout for
 * receiving SSH channel EOF from the client elapsed." for a session Studio closed. MEASURED before the change: the
 * device received the channel's end and the disconnect in the same millisecond, and no channel close from Studio.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readConnection } from "../../src/connection-options";
import { openSession } from "../../src/wire";
import { PASS_THROUGH_EGRESS } from "../helpers/egress";
import { type SshFixture, startSshServer } from "../helpers/ssh-server";
import { untimed } from "../helpers/time";

const USER = "ro-pass";
const password = randomUUID();

let device: SshFixture;

beforeAll(async () => {
  device = await startSshServer(
    { username: USER, password },
    { closeChannelAfterCloseSession: true, recordEndings: true },
  );
});

afterAll(() => {
  device.close();
});

test("Studio's close reaches the device as the channel's EOF, then the close of the channel, then the disconnect", async () => {
  const connection = readConnection({
    connection: {
      host: "127.0.0.1",
      port: device.port,
      user: USER,
      password,
      hostKeyFingerprint: device.fingerprint,
    },
  });
  const { session } = await openSession(connection, { egress: PASS_THROUGH_EGRESS, time: untimed() });
  const closed = device.connectionClosed();
  await session.close(untimed());
  await closed;
  expect(device.endings).toEqual(["CHANNEL_EOF", "CHANNEL_CLOSE", "DISCONNECT"]);
}, 10_000);
