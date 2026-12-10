/**
 * Opening and closing a session, including the opener the record uses when none is injected.
 *
 * Every other record test hands the record a reader, which is what makes them readable, and the cost is that the
 * DEFAULT opener is never the one under test. So the first test here builds the record with no opener and lets the
 * real one run: it reaches the driver through `wire.ts` and calls `openNetconfReader`. The device is not reached, and
 * does not need to be, because the claim is about which code the record reaches for.
 */
import { test } from "bun:test";
import { randomUUID } from "node:crypto";
import { fingerprintOf } from "../../src/hostkey";
import { type DeviceReader, netconfProviderImpl } from "../../src/provider";
import { expectBe, expectMatch } from "../helpers/assertions";
import { recordingEgress } from "../helpers/egress";
import { openedReader } from "../helpers/opened-reader";
import { callContext, openContext, refusalOf, rejection } from "../helpers/served";
import { untimed } from "../helpers/time";

const PIN = fingerprintOf(Buffer.from("the device's host key"));

/** A reader that records its closes and reaches nothing. */
function countingReader(): { reader: DeviceReader; closes: () => number } {
  let closes = 0;
  const reader = { close: async () => void (closes += 1) } as unknown as DeviceReader;
  return { reader, closes: () => closes };
}

const credentialed = () => ({
  host: "127.0.0.1",
  port: 9,
  user: "ro-key",
  privateKey: randomUUID(),
  hostKeyFingerprint: PIN,
});

test("a provider built with no opener uses the real one, which refuses this connection itself", async () => {
  // The refusal is the evidence: a stub would have opened. The real opener goes through the driver chunk, and a key
  // that is not a key is ssh2's own refusal at connect, after the socket to 127.0.0.1:9 was refused or before it.
  const egress = recordingEgress();
  const provider = netconfProviderImpl();
  const refusal = refusalOf(
    await rejection(provider.open(openContext({ connection: credentialed(), socketEgress: egress }))),
  );
  expectBe(refusal.kind, "connection");
  expectMatch(refusal.message, /^127\.0\.0\.1:9: the device could not be reached/);
  // The egress service was asked for the host, which only the real dial does.
  expectBe(egress.asked.join(), "127.0.0.1");
});

test("connect stores the reader the opener returned, so the provider reads through it", async () => {
  let opened = 0;
  const { reader } = countingReader();
  const provider = netconfProviderImpl({
    openReader: async () => {
      opened += 1;
      return openedReader(reader);
    },
  });
  const { handle } = await provider.open(openContext({ connection: credentialed() }));
  expectBe(opened, 1);
  expectBe(await handle.link.reader({ egress: undefined, time: untimed() }), reader);
});

test("closing a session closes its reader once", async () => {
  const { reader, closes } = countingReader();
  const provider = netconfProviderImpl({ openReader: async () => openedReader(reader) });
  const { handle } = await provider.open(openContext({ connection: credentialed() }));
  await provider.close(handle, callContext());
  expectBe(closes(), 1);
});

test("an opener that refuses leaves no session", async () => {
  const refused = new Error("the device refused the subsystem");
  const provider = netconfProviderImpl({
    openReader: async () => {
      throw refused;
    },
  });
  expectBe(await rejection(provider.open(openContext({ connection: credentialed() }))), refused);
});

test("a connection the record cannot read is refused before any opener is asked", async () => {
  let opened = 0;
  const provider = netconfProviderImpl({
    openReader: async () => {
      opened += 1;
      return openedReader(countingReader().reader);
    },
  });
  const refusal = refusalOf(
    await rejection(provider.open(openContext({ connection: { host: "127.0.0.1", hostKeyFingerprint: PIN } }))),
  );
  expectBe(refusal.kind, "config");
  expectMatch(refusal.message, /account name/);
  expectBe(opened, 0);
});
