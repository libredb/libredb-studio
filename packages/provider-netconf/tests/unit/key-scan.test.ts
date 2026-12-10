/**
 * The Keys panel's level page, through the record as Studio's host calls it, every page held to the SDK's own check of
 * a key scan answer for the request and the manifest's key scan shape (`checkKeyScanAnswer`), which is the rule the
 * host holds a page to before it reaches the panel.
 */
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { checkKeyScanAnswer, type KeyScanRequest } from "@libredb/provider-sdk/calls";
import type { KeyScanShape } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { fingerprintOf } from "../../src/hostkey";
import type { LevelEntry, PathNode } from "../../src/keypath";
import { NETCONF_WHOLE_WALK_REFUSED } from "../../src/key-scan";
import { type DeviceReader, netconfProviderImpl } from "../../src/provider";
import { openedReader } from "../helpers/opened-reader";
import { callContext, openContext, refusalOf, rejection } from "../helpers/served";

const SHAPE = manifest.engines[0]?.objects.keyScan as KeyScanShape;

/** A device whose tree has a folder under a container, and a leaf and a folder under that; it records each read. */
function treeReader(levels: Readonly<Record<string, readonly LevelEntry[]>> = {}): {
  reader: DeviceReader;
  read: string[];
} {
  const read: string[] = [];
  const reader = {
    facts: { datastores: ["running"], modules: ["ietf-interfaces"], nmda: false, capabilities: [], sessionId: "1" },
    children: async (_datastore: string, path: readonly PathNode[]) => {
      const at = path.map((node) => node.name).join("/");
      read.push(at);
      const held = levels[at];
      if (held !== undefined) return held;
      if (at === "interfaces") return [{ name: "interface", kind: "folder" as const }];
      if (at === "interfaces/interface") {
        return [
          { name: "ge-0/0/1", kind: "folder" as const },
          { name: "name", kind: "key" as const },
        ];
      }
      return [];
    },
  } as unknown as DeviceReader;
  return { reader, read };
}

/** A key scan over an open record of `reader`, and the request's page held to the SDK's check. */
async function scanner(reader: DeviceReader) {
  const provider = netconfProviderImpl({ openReader: async () => openedReader(reader) });
  const { handle } = await provider.open(
    openContext({
      connection: {
        host: "192.0.2.7",
        user: "ro-key",
        privateKey: randomUUID(),
        hostKeyFingerprint: fingerprintOf(Buffer.from("the device's host key")),
      },
    }),
  );
  const keyScan = provider.objects?.keyScan;
  if (keyScan === undefined) throw new Error("the record serves no key scan");
  return async (request: KeyScanRequest) => {
    const page = await keyScan(handle, request, callContext());
    expect(checkKeyScanAnswer(request, SHAPE, page).kind).toBe("read");
    return page;
  };
}

const level = (pattern: string, cursor = "0", count = 10): KeyScanRequest => ({ cursor, pattern, count, level: true });

test("a folder's own prefix lists its level, and every row sits inside it", async () => {
  // The spelling the panel sends when a reader OPENS a folder, and the one its placeholder teaches.
  const scan = await scanner(treeReader().reader);
  const page = await scan(level("running/ietf-interfaces:interfaces/"));
  expect(page.prefixes).toEqual(["running/ietf-interfaces:interfaces/interface/"]);
  expect(page.keys).toEqual([]);
});

test("a folder is answered as a folder and a leaf as a key, and a name holding the separator is escaped", async () => {
  const scan = await scanner(treeReader().reader);
  const page = await scan(level("running/ietf-interfaces:interfaces/interface/"));
  expect(page.keys).toEqual(["running/ietf-interfaces:interfaces/interface/name"]);
  expect(page.prefixes).toEqual(["running/ietf-interfaces:interfaces/interface/ge-0%2F0%2F1/"]);
});

test("the filter box's text is kept as a filter on the level above it", async () => {
  // The panel sends the FILTER BOX verbatim, so a half-typed name arrives with no trailing separator. It names the
  // level above and filters that level, which is why `inter` keeps `interface` and `xyz` keeps nothing.
  const scan = await scanner(treeReader().reader);
  const kept = await scan(level("running/ietf-interfaces:interfaces/inter"));
  expect(kept.prefixes).toEqual(["running/ietf-interfaces:interfaces/interface/"]);
  const none = await scan(level("running/ietf-interfaces:interfaces/xyz"));
  expect(none.keys).toEqual([]);
  expect(none.prefixes).toEqual([]);
});

test("a prefix naming only a datastore and a node is refused by name, not answered with nothing", async () => {
  const { reader, read } = treeReader();
  const scan = await scanner(reader);
  const refusal = refusalOf(await rejection(scan(level("running/ietf-interfaces:interfaces"))));
  expect(refusal.message).toMatch(/ends with the separator/);
  // And the sentence shows the spelling that works, so a reader is not left to guess it.
  expect(refusal.message).toMatch(/running\/ietf-interfaces:interfaces\//);
  expect(read).toEqual([]);
});

test("a key level is answered on the SDK's levels with a cursor inside the opaque characters", async () => {
  const entries: LevelEntry[] = [
    { name: "ge-0/0/2", kind: "key" },
    { name: "ge-0/0/1", kind: "key" },
    { name: "ge-0/0/1", kind: "key" },
    { name: "ge-0/0/3", kind: "key" },
  ];
  const scan = await scanner(treeReader({ interfaces: entries }).reader);
  const pattern = "running/ietf-interfaces:interfaces/";
  // Repeats removed, sorted on the decoded name, and a page of two of the three.
  const first = await scan(level(pattern, "0", 2));
  expect(first.keys).toEqual([`${pattern}ge-0%2F0%2F1`, `${pattern}ge-0%2F0%2F2`]);
  expect(first.cursor).toMatch(/^after:[A-Za-z0-9_-]+$/);
  expect(first.total).toBe(0);
  expect(first.types).toEqual({});
  // The next page starts after the last key the first answered, and the level's last page ends with "0".
  const second = await scan(level(pattern, first.cursor, 2));
  expect(second.keys).toEqual([`${pattern}ge-0%2F0%2F3`]);
  expect(second.cursor).toBe("0");
});

test("a cursor the package did not write is refused before anything is sent", async () => {
  const { reader, read } = treeReader();
  const scan = await scanner(reader);
  const pattern = "running/ietf-interfaces:interfaces/";
  const ofAnotherLevel = `after:${Buffer.from("running/ietf-interfaces:interfacex/ge-1").toString("base64url")}`;
  const padded = `after:${Buffer.from(`${pattern}xy`).toString("base64")}`;
  const notUtf8 = `after:${Buffer.from([0xff, 0xfe]).toString("base64url")}`;
  for (const cursor of ["after:", "ge-0", ofAnotherLevel, padded, notUtf8]) {
    // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
    const refusal = refusalOf(await rejection(scan(level(pattern, cursor))));
    expect(refusal.kind).toBe("query");
    expect(refusal.message).toMatch(/was not written for this level/);
  }
  expect(read).toEqual([]);
});

test("a walk of keys that asks for no level is refused", async () => {
  const { reader, read } = treeReader();
  const scan = await scanner(reader);
  const refusal = refusalOf(await rejection(scan({ cursor: "0", pattern: "running/", count: 10 })));
  expect(refusal.message).toBe(NETCONF_WHOLE_WALK_REFUSED);
  expect(read).toEqual([]);
});
