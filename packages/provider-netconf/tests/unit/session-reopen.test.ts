/**
 * A handle Studio's host still holds keeps answering after the session under it ended (issue #3376).
 *
 * MEASURED before the change, against an in-process SSH device that closed its channel as a device's idle timeout
 * does: every call after the close failed with "the device closed this session", and the host kept the dead handle
 * cached until its own idle sweep. Now the next call that reads the device opens a new session through the same open
 * path: the same dial, the same host key pin, the same credential, the YANG library read again. A call in flight when
 * the session ended fails with the existing sentence and is never sent again.
 *
 * The record runs over the package's real composition root, session and XML reader; the ports are a scripted device
 * (tests/helpers/scripted-device.ts) that answers as the Netopeer2 capture did and records every dial, host key check
 * and credential.
 */
import { test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ProviderImpl, TreeRequest } from "@libredb/provider-sdk/calls";
import { fingerprintOf } from "../../src/hostkey";
import { openNetconfReader } from "../../src/open";
import { type NetconfHandle, netconfProviderImpl } from "../../src/provider";
import { netconfXmlPort } from "../../src/xml";
import { expectBe, expectEqual, expectTruthy } from "../helpers/assertions";
import { type ScriptedDevice, scriptedDevice } from "../helpers/scripted-device";
import { callContext, openContext, refusalOf, rejection } from "../helpers/served";

const DEVICE_KEY = Buffer.from("the scripted device's host key");
const PIN = fingerprintOf(DEVICE_KEY);
const HOST = "198.51.100.7";
const USER = "ro-pass";

const COUNT: TreeRequest = { action: "count", container: ["running", "ietf-interfaces"] };
/** What the capture's device answers a count of `running` and `ietf-interfaces` with, measured. */
const COUNTED = { counts: { node: { count: 1 } } };

interface Opened {
  readonly device: ScriptedDevice;
  readonly provider: ProviderImpl<NetconfHandle>;
  readonly handle: NetconfHandle;
  readonly password: string;
}

/** The record over the scripted device, and one open of it. */
async function opened(): Promise<Opened> {
  const device = scriptedDevice(DEVICE_KEY);
  const provider = netconfProviderImpl({
    openReader: (connection, call) => openNetconfReader(connection, call, device.ports, netconfXmlPort),
  });
  const password = randomUUID();
  const { handle } = await provider.open(
    openContext({ connection: { host: HOST, user: USER, password, hostKeyFingerprint: PIN } }),
  );
  return { device, provider, handle, password };
}

const count = ({ provider, handle }: Opened) => provider.objects?.tree?.(handle, COUNT, callContext());

/** Lets the record's continuations run until the device has been written what the call sent. */
const settledSoon = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The message-ids a session was written, in order. */
const idsOf = (requests: readonly string[]): number[] =>
  requests.map((request) => Number(/message-id="(\d+)"/.exec(request)?.[1]));

test("a device that closed the session after a read: the next call dials again with the same credential, checks the host key against the same pin, and is answered on the new session", async () => {
  const run = await opened();
  const { device } = run;
  expectEqual(await count(run), COUNTED);
  device.sessions[0]?.drop();
  expectEqual(await count(run), COUNTED);

  expectEqual(device.dials, [
    { host: HOST, port: 830 },
    { host: HOST, port: 830 },
  ]);
  expectEqual(device.credentials, [
    { username: USER, password: run.password },
    { username: USER, password: run.password },
  ]);
  expectEqual(device.hostKeyChecks, [
    { presented: DEVICE_KEY, accepted: true },
    { presented: DEVICE_KEY, accepted: true },
  ]);
  expectBe(device.sessions.length, 2);
  // The new session read the device's YANG library again before the count's two reads.
  expectBe(device.sessions[1]?.requests.length, 4);
  // The old session was written nothing after the device closed it.
  expectBe(device.sessions[0]?.requests.length, 4);
});

test("a call in flight when the device closes the session fails with the existing sentence, and nothing dials for it", async () => {
  const run = await opened();
  const { device } = run;
  const first = device.sessions[0];
  if (first === undefined) throw new Error("the open opened no session");
  first.answering = false;
  const inFlight = rejection(count(run));
  await settledSoon();
  expectBe(first.requests.length, 3, "the count's read was not written");
  first.drop();
  expectEqual(refusalOf(await inFlight), { kind: "connection", message: "the device closed this session" });
  await settledSoon();
  expectBe(device.dials.length, 1, "the failure itself dialled");
  // The next call is answered on a new session.
  expectEqual(await count(run), COUNTED);
  expectBe(device.dials.length, 2);
});

test("no request is written twice: the failed call's request is on the old session alone, and each session's message-ids count up once", async () => {
  const run = await opened();
  const { device } = run;
  const first = device.sessions[0];
  if (first === undefined) throw new Error("the open opened no session");
  first.answering = false;
  const inFlight = rejection(count(run));
  await settledSoon();
  first.drop();
  await inFlight;
  await count(run);
  expectEqual(idsOf(first.requests), [1, 2, 3]);
  expectEqual(idsOf(device.sessions[1]?.requests ?? []), [1, 2, 3, 4]);
  expectBe(device.sessions.length, 2);
});

test("reads that arrive together after the device closed the session share one new session", async () => {
  const run = await opened();
  const { device, provider, handle } = run;
  device.reads = "no-data";
  device.sessions[0]?.drop();
  const keySource = { path: ["running/ietf-interfaces:interfaces"], kind: "key" };
  const answers = await Promise.all([1, 2, 3].map(() => provider.objects?.source?.(handle, keySource, callContext())));
  expectBe(device.dials.length, 2);
  expectBe(device.sessions.length, 2);
  for (const answer of answers) {
    expectEqual(answer?.parts, [
      {
        id: "running/ietf-interfaces:interfaces",
        label: "running/ietf-interfaces:interfaces",
        unavailable: "The running datastore holds no data at ietf-interfaces:interfaces.",
        statement: true,
      },
    ]);
  }
  // The library read once, then the three reads, on the one new session.
  expectEqual(idsOf(device.sessions[1]?.requests ?? []), [1, 2, 3, 4, 5]);
});

test("a reopen the device refuses fails the call as the open words it, the device named, a tree count included, and the next call dials again", async () => {
  const run = await opened();
  const { device } = run;
  device.sessions[0]?.drop();
  device.refusing = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  // A tree count rises with the failure rather than drawing the module as unavailable.
  expectEqual(refusalOf(await rejection(count(run))), {
    kind: "connection",
    message: `${HOST}:830: the device could not be reached (ECONNREFUSED)`,
  });
  expectBe(device.dials.length, 2);
  device.refusing = null;
  expectEqual(await count(run), COUNTED);
  expectBe(device.dials.length, 3);
});

test("a device that presents another host key on the reopen is refused with both fingerprints, and no credential is offered", async () => {
  const run = await opened();
  const { device } = run;
  device.sessions[0]?.drop();
  const other = Buffer.from("another device's host key");
  device.presenting = other;
  const refusal = refusalOf(await rejection(count(run)));
  expectBe(refusal.kind, "connection");
  expectTruthy(refusal.message.includes(fingerprintOf(other)), "the refusal did not name the key presented");
  expectTruthy(refusal.message.includes(PIN), "the refusal did not name the pin");
  expectEqual(device.hostKeyChecks.at(-1), { presented: other, accepted: false });
  expectBe(device.credentials.length, 1, "a credential was offered to a device the pin refused");
  expectBe(device.sessions.length, 1);
});

test("after the host closed the handle a call dials nothing and is refused as closed", async () => {
  const run = await opened();
  const { device, provider, handle } = run;
  await provider.close(handle, callContext());
  expectBe(device.sessions[0]?.closes.count, 1);
  expectEqual(refusalOf(await rejection(count(run))), { kind: "connection", message: "this session was closed" });
  expectBe(device.dials.length, 1);
});

test("a session that ended on a framing fault, or on a failed channel, is replaced the same way", async () => {
  const endings: ((run: Opened) => void)[] = [
    (run) => run.device.sessions[0]?.send("\n#zz\n"),
    (run) => run.device.sessions[0]?.fail(new Error("stream.push() after EOF")),
  ];
  for (const end of endings) {
    const run = await opened();
    end(run);
    expectBe(run.device.sessions[0]?.closes.count, 1, "the ending did not close the session's connection");
    expectEqual(await count(run), COUNTED);
    expectBe(run.device.dials.length, 2);
  }
});

test("the tree's containers, health and the overview answer from the last open and dial nothing", async () => {
  const run = await opened();
  const { device, provider, handle } = run;
  device.sessions[0]?.drop();
  const containers = await provider.objects?.tree?.(handle, { action: "containers" }, callContext());
  expectEqual(containers, {
    containers: ["running", "candidate", "startup", "operational"].map((name) => ({ path: [name], name, level: 0 })),
  });
  const health = await provider.health?.(handle, callContext());
  expectBe(health?.databaseSize, "52 modules in the YANG library");
  const panel = await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext());
  if (panel === undefined || !("overview" in panel)) throw new Error("the overview panel is not served");
  expectBe(panel.overview.databaseSize, "4 datastores, 52 modules");
  expectBe(device.dials.length, 1, "a call that sends nothing dialled");
});
