/**
 * A session the device closed is replaced on the next call, over real SSH on loopback (issue #3376).
 *
 * The device is tests/helpers/capture-device.ts, ssh2's own `Server` answering with the Netopeer2 capture, which
 * closes its channels when told, as a device's idle timeout does. Studio's side is the record as the package's entry
 * builds it, with its real opener: the real dial, socket, SSH client and channel.
 *
 * MEASURED before the change: after the device closed the channel, the same tree count failed with "the device closed
 * this session" on every call, and the device saw no second connection.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { netconfProviderImpl } from "../../src/provider";
import { type CaptureDevice, startCaptureDevice } from "../helpers/capture-device";
import { callContext, openContext } from "../helpers/served";

let device: CaptureDevice;

beforeAll(async () => {
  device = await startCaptureDevice();
});

afterAll(() => {
  device.close();
});

test("a device that closed the channel is dialled again by the next call, over a new SSH connection, and the call answers", async () => {
  const provider = netconfProviderImpl();
  const { handle } = await provider.open(
    openContext({
      connection: {
        host: "127.0.0.1",
        port: device.port,
        user: "ro-pass",
        password: randomUUID(),
        hostKeyFingerprint: device.pin,
      },
    }),
  );
  const request = { action: "count", container: ["running", "ietf-interfaces"] } as const;
  expect(await provider.objects?.tree?.(handle, request, callContext())).toEqual({ counts: { node: { count: 1 } } });
  device.closeChannels();
  await device.noneOpen();
  expect(await provider.objects?.tree?.(handle, request, callContext())).toEqual({ counts: { node: { count: 1 } } });
  expect(device.connections.total).toBe(2);
  await provider.close(handle, callContext());
  await device.noneOpen();
  expect(device.connections.open).toBe(0);
}, 20_000);
