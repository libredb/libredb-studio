/**
 * The record. The device's reader is injected, so every rule here is the record's own: which call answers, which
 * refuses with a sentence, and which is empty because the engine truly has none. Each call is made as Studio's host
 * makes it, on the implementation the package's entry serves.
 */
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { checkSourceAnswer, type ProviderImpl } from "@libredb/provider-sdk/calls";
import { encodeSegment } from "../../src/keypath";
import { QueryError, TimeoutError } from "../../src/kinds";
import { type DeviceReader, type NetconfHandle, netconfProviderImpl } from "../../src/provider";
import { parseReadRequest } from "../../src/read-request";
import { XmlReaderError } from "../../src/reader-port";
import { buildRpc } from "../../src/requests";
import { NetconfSessionError } from "../../src/session";
import { fingerprintOf } from "../../src/hostkey";
import { expectBe, expectEqual, expectMatch, expectTruthy } from "../helpers/assertions";
import { openedReader } from "../helpers/opened-reader";
import { answered, callContext, openContext, refusalOf, rejection } from "../helpers/served";

const facts = {
  datastores: ["running", "candidate", "startup", "operational"],
  modules: ["ietf-interfaces", "ietf-system"],
  nmda: true,
  capabilities: [
    "urn:ietf:params:netconf:capability:xpath:1.0",
    "urn:ietf:params:netconf:capability:candidate:1.0",
    "urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring",
    // A module URI, which a real hello carries 14 of. Without one here the assertion that no panel
    // repeats the module list could not fail, whatever the filter did.
    "urn:ietf:params:xml:ns:yang:ietf-interfaces?module=ietf-interfaces&revision=2018-02-20",
  ],
  sessionId: "7",
};

function reader(over: Partial<DeviceReader> = {}): DeviceReader {
  return {
    facts,
    topLevelNodes: async () => [{ module: "ietf-interfaces", name: "interfaces" }],
    children: async () => [],
    rows: async () => ({ fields: ["name"], rows: [{ name: "ge-0/0/0" }], rowCount: 1, executionTime: 0 }),
    moduleText: async () => "module ietf-interfaces { }",
    sourceXml: async () => "<interface><name>ge-0/0/1</name><description>port 1</description></interface>",
    close: async () => {},
    ...over,
  };
}

/** A connection the record reads before it opens anything: an address, an account, a key and a pin. */
const connection = () => ({
  host: "192.0.2.7",
  user: "ro-key",
  privateKey: randomUUID(),
  hostKeyFingerprint: fingerprintOf(Buffer.from("the device's host key")),
});

/** An open record over `device`, and the surface a legacy test drove, one call each. */
async function open(device: DeviceReader = reader()) {
  const provider: ProviderImpl<NetconfHandle> = netconfProviderImpl({ openReader: async () => openedReader(device) });
  const { handle } = await provider.open(openContext({ connection: connection() }));
  const tree = provider.objects?.tree;
  const source = provider.objects?.source;
  if (tree === undefined || source === undefined) throw new Error("the record serves no tree or no source");
  return {
    provider,
    handle,
    query: async (statement: string) =>
      answered(await provider.console.execute(handle, { statement, page: { unlimited: true } }, callContext())),
    containers: async (parent?: string[]) => {
      const answer = await tree(handle, { action: "containers", ...(parent ? { parent } : {}) }, callContext());
      if (!("containers" in answer)) throw new Error("not a containers answer");
      return answer.containers;
    },
    count: async (container: string[]) => {
      const answer = await tree(handle, { action: "count", container }, callContext());
      if (!("counts" in answer)) throw new Error("not a count answer");
      return answer.counts;
    },
    list: async (container: string[], kind: string) => {
      const answer = await tree(handle, { action: "list", container, kind }, callContext());
      if (!("objects" in answer)) throw new Error("not a list answer");
      return answer.objects;
    },
    describe: async (path: string[], kind: string) => {
      const answer = await tree(handle, { action: "describe", path, kind }, callContext());
      if (!("detail" in answer)) throw new Error("not a describe answer");
      return answer.detail;
    },
    describeMany: async (container: string[], kind: string, limit?: number) => {
      const answer = await tree(
        handle,
        { action: "describeMany", container, kind, ...(limit === undefined ? {} : { limit }) },
        callContext(),
      );
      if (!("details" in answer)) throw new Error("not a describeMany answer");
      return answer;
    },
    source: (path: string[], kind: string) => source(handle, { path, kind }, callContext()),
    health: () => provider.health(handle, callContext()),
    overview: async () => {
      const panel = await provider.monitoring?.panel?.(handle, { panel: "overview" }, callContext());
      if (panel === undefined || !("overview" in panel)) throw new Error("the overview panel is not served");
      return panel.overview;
    },
  };
}

test("the container levels are answered as the datastore and then the module, and a third is refused", async () => {
  const p = await open();
  expectEqual(
    (await p.containers()).map((c) => c.name),
    facts.datastores,
  );
  expectEqual(
    (await p.containers(["running"])).map((c) => c.name),
    facts.modules,
  );
  expectMatch(
    refusalOf(await rejection(p.containers(["running", "ietf-interfaces", "extra"]))).message,
    /datastore and then a module/,
  );
});

test("a container carries its path and its level, which the tree addresses it by", async () => {
  const p = await open();
  const modules = await p.containers(["running"]);
  expectEqual(modules[0]?.path, ["running", "ietf-interfaces"]);
  expectBe(modules[0]?.level, 1);
});

test("the key kind is not counted and not listed here, because the Keys panel enumerates it", async () => {
  const p = await open();
  expectEqual(Object.keys(await p.count(["running", "ietf-interfaces"])), ["node"]);
  expectMatch(refusalOf(await rejection(p.list(["running", "ietf-interfaces"], "key"))).message, /Browse Keys/);
});

/**
 * What answers `{ unavailable }` and what rises is decided by scope: a refusal of this one read belongs to this kind,
 * and anything that spoils the whole connection has to rise, or every module would be drawn "unavailable" while the
 * connection still looked healthy. The third case matters most: a defect of the package's own is never drawn in the
 * tree as the module's count.
 */
test("a refused count is a sentence, not a zero", async () => {
  const p = await open(
    reader({
      topLevelNodes: async () => {
        throw new QueryError("access-denied on this module");
      },
    }),
  );
  expectEqual(await p.count(["running", "ietf-interfaces"]), { node: { unavailable: "access-denied on this module" } });
});

test("a deadline on the count is the same answer: the kind alone, with the wait as its sentence", async () => {
  const p = await open(
    reader({
      topLevelNodes: async () => {
        throw new TimeoutError("the device did not answer within 5 seconds");
      },
    }),
  );
  expectEqual(await p.count(["running", "ietf-interfaces"]), {
    node: { unavailable: "the device did not answer within 5 seconds" },
  });
});

test("an unrelated failure rises unchanged, so this provider's own defect is never drawn as a count", async () => {
  const planted = new RangeError("a defect in this provider, not a fact about the device");
  const p = await open(
    reader({
      topLevelNodes: async () => {
        throw planted;
      },
    }),
  );
  // The same object, not a copy and not a conversion: nothing read it and rewrote it on the way out.
  expectBe(await rejection(p.count(["running", "ietf-interfaces"])), planted);
});

test("a write typed into the console is answered with what this provider is", async () => {
  const p = await open();
  expectMatch(refusalOf(await rejection(p.query("edit-config running"))).message, /reads a device and does not write/);
  expectMatch(refusalOf(await rejection(p.query("lock"))).message, /reads a device and does not write/);
});

/**
 * The write check reads words, so it has to stand down for a request that is plainly a read. A device's own data
 * holds words like "delete" and "update", and refusing a valid read because a note mentions one would be worse than
 * the thing it guards against.
 */
test("a valid read request is not refused merely because it carries a word like delete", async () => {
  const p = await open();
  const result = await p.query('{"datastore":"running","path":"x","note":"please delete it"}');
  expectBe(result.rowCount, 1);
});

test("a read request is parsed after the write check, so a valid read still runs", async () => {
  const p = await open();
  const result = await p.query('{"datastore":"running","path":"ietf-interfaces:interfaces"}');
  expectEqual(result.fields, ["name"]);
  expectEqual(result.rows, [{ name: "ge-0/0/0" }]);
});

test("the overview says what the engine is, and counts no tables because it has none", async () => {
  const p = await open();
  const overview = await p.overview();
  expectBe(overview.tableCount, 0);
  expectBe(overview.indexCount, 0);
  expectTruthy(overview.version?.includes("NMDA"));
});

test("health omits what it cannot measure instead of sending a fabricated zero", async () => {
  const p = await open();
  const health = await p.health();
  expectBe(health.cacheHitRatio, "unknown");
  expectBe(health.activeConnections, undefined);
  // The module list is sensitive (RFC 8525 section 6), so no panel repeats it.
  expectBe(JSON.stringify(health).includes("ietf-interfaces"), false);
});

test("a description carries no leaf value, because a read only account still reads secrets", async () => {
  const p = await open();
  const detail = await p.describe(["running", "ietf-system", "authentication"], "node");
  expectEqual(detail.columns, []);
  expectEqual(detail.path, ["running", "ietf-system", "authentication"]);
});

test("describeObjects answers a batch and says when it cut the listing", async () => {
  const p = await open();
  const all = await p.describeMany(["running", "ietf-interfaces"], "node");
  expectBe(all.details.length, 1);
  expectBe(all.truncated, undefined);
  const cut = await p.describeMany(["running", "ietf-interfaces"], "node", 0);
  expectBe(cut.details.length, 0);
  expectTruthy(cut.truncated !== undefined);
});

test("a read request with no datastore or no path is refused, never defaulted", () => {
  expectRejectsSync(() => parseReadRequest("not json"), /is JSON/);
  expectRejectsSync(() => parseReadRequest("[]"), /is JSON/);
  expectRejectsSync(() => parseReadRequest('{"path":"a"}'), /names no datastore/);
  expectRejectsSync(() => parseReadRequest('{"datastore":"running"}'), /names no path/);
  expectRejectsSync(() => parseReadRequest('{"datastore":"running","path":"a","limit":0}'), /whole number/);
  const request = parseReadRequest(
    '{"datastore":"operational","path":"ietf-interfaces:interfaces/interface=ge-0%2F0%2F0"}',
  );
  expectBe(request.datastore, "operational");
  expectBe(request.limit, 1000);
  expectEqual(request.path[1], { name: "interface", keys: ["ge-0/0/0"] });
});

function expectRejectsSync(fn: () => unknown, pattern: RegExp): void {
  let message = "";
  try {
    fn();
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  expectTruthy(pattern.test(message));
}

/**
 * Every refusal a user can reach on the record is the `query` kind, asserted by the kind Studio's host reads rather
 * than by the message, because a message can be reworded and a kind cannot.
 */
test("every refusal a user can reach is a QueryError, measured by type and not by message", async () => {
  const p = await open();
  const reached = await Promise.all([
    rejection(p.query("edit-config running")),
    rejection(p.query("not json")),
    rejection(p.query('{"datastore":"running"}')),
    rejection(p.containers(["a", "b", "c"])),
    rejection(p.list(["running", "ietf-interfaces"], "key")),
  ]);
  expectBe(reached.length, 5);
  for (const error of reached) expectBe(refusalOf(error).kind, "query");
});

/**
 * The unknown-module refusal lives in the request builder rather than in the record, and it is reachable whenever a
 * filter names a module the device's YANG library did not, so a wrong namespace is not sent and answered with an
 * empty document.
 */
test("a filter naming a module the library does not know is refused as a QueryError", () => {
  let caught: unknown;
  try {
    buildRpc({ operation: "get", filter: { nodes: [{ module: "no-such-module", name: "x" }] } }, 1);
  } catch (error) {
    caught = error;
  }
  expectTruthy(caught instanceof QueryError);
});

test("a key value that cannot be spelled as a path is refused as a QueryError too", () => {
  let caught: unknown;
  try {
    encodeSegment("\uD800");
  } catch (error) {
    caught = error;
  }
  expectTruthy(caught instanceof QueryError);
});

test("a node's source is the module's YANG text, and it says the text is the device's own", async () => {
  const p = await open();
  const document = await p.source(["running", "ietf-interfaces", "interfaces"], "node");
  expectBe(document.kind, "node");
  expectEqual(document.path, ["running", "ietf-interfaces", "interfaces"]);
  expectBe(document.parts.length, 1);
  const part = document.parts[0];
  expectTruthy(part !== undefined && "text" in part);
  // `plaintext` rather than `yang`: the editor registers no YANG language, and mis-declaring it as a near relative
  // would colour the text wrongly.
  expectBe(part.language, "plaintext");
  expectBe(part.origin, "stored");
  expectBe(part.form, "complete");
  expectMatch(part.text, /module ietf-interfaces/);
});

test("a key's source is the entry's own XML, sliced from the reply rather than reprinted", async () => {
  const p = await open();
  const document = await p.source(["running/ietf-interfaces:interfaces/interface=ge-0%2F0%2F1"], "key");
  const part = document.parts[0];
  expectTruthy(part !== undefined && "text" in part);
  expectBe(part.language, "xml");
  expectBe(part.origin, "stored");
  expectMatch(part.text, /<description>port 1<\/description>/);
});

/**
 * A device answers `<data/>` for a key that holds no data, which the reader's `sourceXml` slices to the empty text,
 * and a `<data>` of only whitespace to a blank one. Neither is a text to show, and a source part is never empty, so
 * the key's part is the engine's statement naming the datastore and the path below it, which the SDK's own check of a
 * source answer admits.
 */
test("a key read the device answers with no data is the engine's statement, never an empty part, as the SDK's source check reads it", async () => {
  const keyPath = "running/ietf-interfaces:interfaces/interface=ge-0%2F0%2F1";
  for (const answer of ["", " \n  "]) {
    // oxlint-disable-next-line no-await-in-loop -- one read at a time, so each answer is its own.
    const p = await open(reader({ sourceXml: async () => answer }));
    // oxlint-disable-next-line no-await-in-loop -- one read at a time, so each answer is its own.
    const document = await p.source([keyPath], "key");
    expectEqual(document, {
      path: [keyPath],
      kind: "key",
      parts: [
        {
          id: keyPath,
          label: keyPath,
          unavailable: "The running datastore holds no data at ietf-interfaces:interfaces/interface=ge-0%2F0%2F1.",
          statement: true,
        },
      ],
    });
    expect(checkSourceAnswer({ path: [keyPath], kind: "key" }, document).kind).toBe("read");
  }
});

test("a path of the wrong shape is refused with what was expected, not read wrongly", async () => {
  const p = await open();
  expectMatch(refusalOf(await rejection(p.source(["running"], "node"))).message, /three names/);
  expectMatch(refusalOf(await rejection(p.source(["running", "a"], "key"))).message, /one name/);
  expectMatch(
    refusalOf(await rejection(p.source(["running", "x", "y"], "folder"))).message,
    /no source text for the kind folder/,
  );
  // One name, but a datastore alone or an empty datastore names no key.
  for (const keyPath of ["running", "/ietf-interfaces:interfaces"]) {
    // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
    expectMatch(
      refusalOf(await rejection(p.source([keyPath], "key"))).message,
      /key path, which begins with the datastore/,
    );
  }
});

test("a read on a session that ended is the connection's failure, and a reply the reader refused is this read's", async () => {
  const ended = await open(
    reader({
      rows: async () => {
        throw new NetconfSessionError({ reason: "closed-by-peer" });
      },
    }),
  );
  const closed = refusalOf(await rejection(ended.query('{"datastore":"running","path":"ietf-interfaces:interfaces"}')));
  expectBe(closed.kind, "connection");
  expectBe(closed.message, "the device closed this session");
  const unreadable = await open(
    reader({
      moduleText: async () => {
        throw new XmlReaderError({ kind: "doctype" });
      },
    }),
  );
  expectBe(refusalOf(await rejection(unreadable.source(["running", "ietf-interfaces", "x"], "node"))).kind, "query");
});
