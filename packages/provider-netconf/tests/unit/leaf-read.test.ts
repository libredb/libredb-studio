/**
 * A read whose path ends at a leaf or a leaf-list: the value is answered as rows under one column named after the node,
 * never as a row with no column, and every list, keyed-entry and container read answers as it did before.
 *
 * Every reply is canned text read through the real XML port: the reader cases go through `DeviceReaderImpl.rows` over a
 * scripted device session, and the shaping cases parse a canned `<rpc-reply>` and call `rowsIn` with a module text and
 * limits of their own. What a real device sends for such a read is held by the package's live check and the lead's
 * verification on the fixture device, not here.
 */
import { describe, expect, test } from "bun:test";
import type { PathNode } from "../../src/keypath";
import { DeviceReaderImpl, elementAt, rowsIn } from "../../src/reader";
import { READER_LIMITS, type XmlElement } from "../../src/reader-port";
import { ROW_LIMITS } from "../../src/rows";
import { netconfXmlPort } from "../../src/xml";
import { scanYangModule } from "../../src/yangkeys";
import { fakeNetconfDevice } from "../helpers/fake-device";
import { untimed } from "../helpers/time";

const BASE = 'xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"';
const EX_IF = 'xmlns="urn:example:ex-if"';

/** The module the scripted device serves: what every reply below holds is declared here. */
const MODULE_TEXT = `module ex-if { prefix exif; leaf hostname { type string; }
  container interfaces { list interface { key name; leaf name { type string; } leaf description { type string; }
    leaf-list alias { type string; } container statistics { leaf discards { type string; } } } } }`;
const SCAN = scanYangModule(MODULE_TEXT);

const INTERFACES: PathNode = { module: "ex-if", name: "interfaces" };
const entryPath = (last: string): PathNode[] => [INTERFACES, { name: "interface", keys: ["ge-0/0/7"] }, { name: last }];

/** One read through the reader over a scripted device answering `data` to every data read. */
async function read(data: string, path: readonly PathNode[], limit = 1000) {
  const device = fakeNetconfDevice({ data, texts: { "ex-if": MODULE_TEXT } });
  const reader = await DeviceReaderImpl.open(
    device.session,
    netconfXmlPort,
    { sessionId: "1", capabilities: [] },
    untimed(),
  );
  const answer = await reader.rows("running", path, limit, untimed());
  return { answer: { fields: answer.fields, rows: answer.rows, rowCount: answer.rowCount }, device };
}

/** The element at `names` below the `<data>` of a canned reply holding `inner`, read through the real port. */
function at(inner: string, names: readonly string[]): XmlElement {
  const root = netconfXmlPort.parse(`<rpc-reply ${BASE}><data>${inner}</data></rpc-reply>`, READER_LIMITS);
  const found = elementAt(root, ["data", ...names]);
  if (found === undefined) throw new Error(`the canned reply holds no ${names.join("/")}`);
  return found;
}

const entry = (inside: string): string =>
  `<interfaces ${EX_IF}><interface><name>ge-0/0/7</name>${inside}</interface></interfaces>`;

describe("a path ending at a leaf", () => {
  test("a leaf under a keyed list entry answers one row and one column named after the leaf", async () => {
    const path = entryPath("description");
    const { answer, device } = await read(entry("<description>port 7 uplink</description>"), path);
    expect(answer).toEqual({ fields: ["description"], rows: [{ description: "port 7 uplink" }], rowCount: 1 });
    // The read stays narrow: the filter names the whole path, the entry's key and the leaf.
    expect(device.sent.filter((request) => request.operation === "get-config")).toEqual([
      { operation: "get-config", source: "running", filter: { nodes: path } },
    ]);
    // A device that leaves the content match node out of its reply answers the same value.
    const keyless = await read(
      `<interfaces ${EX_IF}><interface><description>port 7 uplink</description></interface></interfaces>`,
      path,
    );
    expect(keyless.answer).toEqual(answer);
  });

  test("a leaf's value arrives as the device sent it, non-ASCII text included", async () => {
    const value = "Z\u00fcrich \u2192 \u6771\u4eac \u{1F600}";
    const { answer } = await read(entry(`<description>${value}</description>`), entryPath("description"));
    expect(answer.fields).toEqual(["description"]);
    expect(answer.rows).toEqual([{ description: value }]);
  });

  test("an empty leaf answers one row holding the empty text, never a row with no column", async () => {
    for (const empty of ["<description/>", "<description></description>"]) {
      // oxlint-disable-next-line no-await-in-loop -- one shape at a time, each its own device
      const { answer } = await read(entry(empty), entryPath("description"));
      expect(answer).toEqual({ fields: ["description"], rows: [{ description: "" }], rowCount: 1 });
    }
  });

  test("a top-level leaf, a path of one node, answers its value", async () => {
    const { answer } = await read(`<hostname ${EX_IF}>r1</hostname>`, [{ module: "ex-if", name: "hostname" }]);
    expect(answer).toEqual({ fields: ["hostname"], rows: [{ hostname: "r1" }], rowCount: 1 });
  });

  test("a leaf that shares its name with a keyed list of the module answers its value, not the list's key column", () => {
    // OpenConfig's interface-ref has this shape: a leaf named like a list the module declares elsewhere, and a key
    // statement is found by the list's name alone.
    const scan = scanYangModule(
      "module m { container top { leaf interface { type string; } } list interface { key name; leaf name { type string; } } }",
    );
    expect(rowsIn(at(`<top xmlns="urn:m"><interface>eth0</interface></top>`, ["top"]), "interface", scan)).toEqual({
      columns: ["interface"],
      rows: [{ interface: "eth0" }],
    });
  });

  test("no shape answers a row with no column", () => {
    const shapes: readonly { shape: string; inner: string; name: string }[] = [
      { shape: "a leaf", inner: "<description>d</description>", name: "description" },
      { shape: "a leaf-list", inner: "<alias>a</alias><alias>b</alias>", name: "alias" },
      { shape: "an empty element", inner: "<description/>", name: "description" },
      { shape: "a list", inner: "<interface><name>a</name></interface>", name: "interface" },
      { shape: "a keyless list", inner: "<row><a>1</a></row><row><a>2</a></row>", name: "row" },
      {
        shape: "a container holding several children",
        inner: "<statistics><a>1</a><b>2</b></statistics>",
        name: "statistics",
      },
      {
        shape: "a container holding one keyed list",
        inner: "<interfaces><interface><name>a</name></interface></interfaces>",
        name: "interfaces",
      },
      { shape: "mixed entries", inner: "<e/><e><a>1</a></e>", name: "e" },
    ];
    const rowsWithoutColumns = shapes
      .map(({ shape, inner, name }) => ({ shape, built: rowsIn(at(`<p ${EX_IF}>${inner}</p>`, ["p"]), name, SCAN) }))
      .filter(({ built }) => built.rows.length > 0 && built.columns.length === 0)
      .map(({ shape }) => shape);
    expect(rowsWithoutColumns).toEqual([]);
  });
});

describe("a path ending at a leaf-list", () => {
  const ALIASES = "<alias>b</alias><alias>a</alias><alias>b</alias>";

  test("a leaf-list answers one row per entry in the device's order, under one column named after it", async () => {
    const { answer } = await read(entry(ALIASES), entryPath("alias"));
    // A state leaf-list may repeat a value (RFC 7950 section 7.7), so a repeat is kept.
    expect(answer).toEqual({ fields: ["alias"], rows: [{ alias: "b" }, { alias: "a" }, { alias: "b" }], rowCount: 3 });
  });

  test("a limit smaller than a leaf-list cuts its rows, and the count follows the rows", async () => {
    const five = ["v1", "v2", "v3", "v4", "v5"].map((value) => `<alias>${value}</alias>`).join("");
    const { answer } = await read(entry(five), entryPath("alias"), 2);
    expect(answer).toEqual({ fields: ["alias"], rows: [{ alias: "v1" }, { alias: "v2" }], rowCount: 2 });
  });

  test("the row cap cuts a leaf-list and says so, and the cell cap cuts a value as it cuts a cell", () => {
    const five = ["v1", "v2", "v3", "v4", "v5"].map((value) => `<alias>${value}</alias>`).join("");
    const capped = rowsIn(at(entry(five), ["interfaces", "interface"]), "alias", SCAN, {
      maxRows: 2,
      maxCellChars: ROW_LIMITS.maxCellChars,
    });
    expect(capped.columns).toEqual(["alias"]);
    expect(capped.rows).toEqual([{ alias: "v1" }, { alias: "v2" }]);
    expect(capped.warning).toMatch(/first 2 are shown/);
    const cut = rowsIn(
      at(entry("<description>port 7 uplink</description>"), ["interfaces", "interface"]),
      "description",
      SCAN,
      {
        maxRows: 10,
        maxCellChars: 4,
      },
    );
    expect(cut).toEqual({ columns: ["description"], rows: [{ description: "port" }] });
  });
});

describe("a node the device does not hold", () => {
  // Characterization: green before the fix and after it. It holds that an absent node is not read as a value.
  test("a leaf the device does not hold answers no rows and no fields, as an absent list with no key statement does", async () => {
    const none = { fields: [], rows: [], rowCount: 0 };
    // The entry is held and the leaf is not.
    expect((await read(entry(""), entryPath("description"))).answer).toEqual(none);
    // The reply holds nothing.
    expect((await read("", entryPath("description"))).answer).toEqual(none);
    // Unchanged by design: an absent node whose name the module declares as a keyed list answers that list's key
    // columns and no rows, as it did before.
    expect((await read(`<interfaces ${EX_IF}/>`, [INTERFACES, { name: "interface" }])).answer).toEqual({
      fields: ["name"],
      rows: [],
      rowCount: 0,
    });
  });
});

describe("the reads that answered before", () => {
  // Characterization: green before the fix and after it.
  test("a list, one entry by its key and a container holding one keyed list answer as they did", async () => {
    const first =
      "<interface><name>ge-0</name><description>port 0</description><alias>a</alias><alias>b</alias>" +
      "<statistics><discards>3</discards></statistics></interface>";
    const both = `<interfaces ${EX_IF}>${first}<interface><name>ge-1</name></interface></interfaces>`;
    const listRows = [
      { name: "ge-0", description: "port 0", alias: '["a","b"]', statistics: '{"discards":"3"}' },
      { name: "ge-1", description: "", alias: "", statistics: "" },
    ];
    const fields = ["name", "description", "alias", "statistics"];
    expect((await read(both, [INTERFACES, { name: "interface" }])).answer).toEqual({
      fields,
      rows: listRows,
      rowCount: 2,
    });
    const one = await read(`<interfaces ${EX_IF}>${first}</interfaces>`, [
      INTERFACES,
      { name: "interface", keys: ["ge-0"] },
    ]);
    expect(one.answer).toEqual({ fields, rows: [listRows[0]], rowCount: 1 });
    expect((await read(both, [INTERFACES])).answer).toEqual({ fields, rows: listRows, rowCount: 2 });
  });

  test("an entry holding no element beside entries that hold some stays a row of the list", () => {
    const scan = scanYangModule("module m { container l { list e { leaf a { type string; } } } }");
    expect(rowsIn(at(`<l xmlns="urn:m"><e/><e><a>1</a></e></l>`, ["l"]), "e", scan)).toEqual({
      columns: ["a"],
      rows: [{ a: "" }, { a: "1" }],
    });
  });
});
