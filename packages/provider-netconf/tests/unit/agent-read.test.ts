/**
 * One agent read end to end below the record: the agent's own client over a scripted device session (the seam),
 * so what is pinned is what reaches the session. The check of the device's modules runs before every read and fails
 * closed; values are answered with every withheld node in its place as [withheld]; refusals and failures are worded by
 * Studio by category; budgets refuse rather than cut, at their edges.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { MetadataProjectionError } from "@libredb/provider-sdk/calls";
import { createNetconfAgentClient, type NetconfAgentClient, NetconfAgentError } from "../../src/agent-client";
import {
  NETCONF_AGENT_FAILURE_SENTENCES as F,
  netconfAgentResult,
  runNetconfAgentReadWithin,
} from "../../src/agent-read";
import { type NetconfAgentPlan, readNetconfAgentStatement } from "../../src/agent-statement";
import { NETCONF_SCHEMA_BUDGET } from "../../src/agent-withheld";
import { NETCONF_NO_EGRESS_SERVICE } from "../../src/egress";
import {
  AuthenticationError,
  CancelledError,
  ConnectionError,
  DatabaseConfigError,
  QueryError,
  TimeoutError,
} from "../../src/kinds";
import { byteBudgetSentence, rowBudgetSentence } from "../../src/read-only-budget";
import { XmlReaderError } from "../../src/reader-port";
import { ALLOWED_OPERATIONS } from "../../src/requests";
import { NetconfSessionError } from "../../src/session";
import { SYSTEM_SCHEDULE } from "../../src/time";
import { netconfXmlPort } from "../../src/xml";
import {
  FAKE_HASH,
  FAKE_MODULES,
  FAKE_SECRET,
  type FakeDeviceOptions,
  fakeNetconfDevice,
  interfacesData,
} from "../helpers/fake-device";
import { manualCall, untimed } from "../helpers/time";

/** The contract kind a package failure carries, as Studio's host reads it. */
const errorKind = (error: unknown): unknown => (error as { kind?: unknown }).kind;

const BUDGET = { maxResultRows: 10, maxResultBytes: 100_000, statementTimeoutMs: 2_000 };
const MODULE_COUNT = Object.keys(FAKE_MODULES).length;

function planOf(text: string): NetconfAgentPlan {
  const reading = readNetconfAgentStatement(text);
  if (!reading.ok) throw new Error(reading.message);
  return reading.plan;
}

async function run(text: string, options: FakeDeviceOptions = {}, budget = BUDGET) {
  const device = fakeNetconfDevice(options);
  const answer = await runNetconfAgentReadWithin(
    async () => createNetconfAgentClient(device.session, netconfXmlPort, untimed()),
    planOf(text),
    budget,
    SYSTEM_SCHEDULE,
  );
  await device.whenClosed;
  return { answer, device };
}

async function refused(text: string, options: FakeDeviceOptions = {}, budget = BUDGET) {
  const device = fakeNetconfDevice(options);
  const caught = await runNetconfAgentReadWithin(
    async () => createNetconfAgentClient(device.session, netconfXmlPort, untimed()),
    planOf(text),
    budget,
    SYSTEM_SCHEDULE,
  ).catch((error: unknown) => error);
  await device.whenClosed;
  expect(caught).toBeInstanceOf(Error);
  return { error: caught, message: (caught as Error).message, device };
}

/** Every RegExp metacharacter escaped, the backslash included, so a sentence matches as written. */
const escapeRegExp = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

const READ = '{"datastore": "running", "path": "ex-if:interfaces"}';

describe("a read answers values, with every withheld node in its place and warned", () => {
  test("the rows as the console shapes them, the deny-all and crypt-hash cells [withheld], and no secret anywhere", async () => {
    const { answer, device } = await run(READ, { data: interfacesData(2) });
    expect(answer.fields).toEqual(["name", "description", "secret", "pw"]);
    expect(answer.rows).toEqual([
      { name: "ge-0", description: "port 0", secret: "[withheld]", pw: "[withheld]" },
      { name: "ge-1", description: "port 1", secret: "[withheld]", pw: "[withheld]" },
    ]);
    const result = netconfAgentResult(answer, BUDGET, 5);
    const text = JSON.stringify(result);
    expect(text).not.toContain(FAKE_SECRET);
    expect(text).not.toContain(FAKE_HASH);
    expect(result.warnings?.map((warning) => warning.message)).toEqual([
      expect.stringMatching(
        new RegExp(
          `^${escapeRegExp("ex-if:interfaces/interface/secret (2 nodes) are withheld from agent mode (nacm:default-deny-all):")}`,
        ),
      ),
      expect.stringMatching(
        new RegExp(
          `^${escapeRegExp("ex-if:interfaces/interface/pw (2 nodes) are withheld from agent mode (crypt-hash):")}`,
        ),
      ),
      "ex-if:users/user is withheld from agent mode (keyed by a withheld leaf): the list is keyed by a withheld leaf, so an entry's path would carry it, so its value is not answered.",
      expect.stringMatching(
        new RegExp(`^${escapeRegExp("ietf-keystore:keystore is withheld from agent mode (ietf-keystore):")}`),
      ),
    ]);
    // The seam: the library, one schema per module, the read, and the close; every one a read of the closed table.
    expect(device.sent.map((request) => request.operation)).toEqual([
      "get",
      ...Array(MODULE_COUNT).fill("get-schema"),
      "get-config",
    ]);
    expect(device.sent.every((request) => (ALLOWED_OPERATIONS as readonly string[]).includes(request.operation))).toBe(
      true,
    );
    expect(device.closed.count).toBe(1);
  });

  test("the check runs again on every read: nothing of one read's modules reaches the next", async () => {
    const first = await run(READ, { data: interfacesData(1) });
    const plain =
      "module ex-if { prefix exif; container interfaces { list interface { key name; leaf name { type string; } leaf secret { type string; } leaf pw { type string; } } } }";
    const second = await run(READ, { data: interfacesData(1), texts: { "ex-if": plain } });
    expect(first.answer.rows[0]?.secret).toBe("[withheld]");
    expect(second.answer.rows[0]?.secret).toBe(FAKE_SECRET);
    expect(second.device.sent.filter((request) => request.operation === "get-schema")).toHaveLength(MODULE_COUNT);
  });

  test("operational is read with get-data, and a path that breaks answers no rows and no fields", async () => {
    const { answer, device } = await run(
      '{"datastore": "operational", "path": "ex-if:interfaces/interface=ge-9/missing"}',
      { data: "" },
    );
    expect(answer).toEqual({ fields: [], rows: [], withheld: [] });
    expect(device.sent.at(-1)?.operation).toBe("get-data");
  });

  test("a container whose every entry is keyed by a withheld leaf answers no row, only the warning", async () => {
    const { answer } = await run('{"datastore": "running", "path": "ex-if:users"}');
    expect(answer.fields).toEqual([]);
    expect(answer.rows).toEqual([]);
    expect(answer.withheld).toContainEqual({ path: "ex-if:users/user", kind: "keyed by a withheld leaf", nodes: 1 });
    // The same container with an entry left answers it as the console does.
    const kept = await run('{"datastore": "running", "path": "ex-if:users"}', {
      data: `<users xmlns="urn:example:ex-if"><note>n</note></users>`,
    });
    expect(kept.answer.rows).toEqual([{ note: "n" }]);
  });

  test("a schema request answers the module text the check already read, with no second request", async () => {
    const { answer, device } = await run('{"schema": "ex-if"}');
    expect(answer).toEqual({
      fields: ["module", "revision", "text"],
      rows: [{ module: "ex-if", revision: "2026-01-01", text: FAKE_MODULES["ex-if"]?.text as string }],
      withheld: [],
    });
    expect(
      device.sent.filter((request) => request.operation === "get-schema" && request.identifier === "ex-if"),
    ).toHaveLength(1);
  });

  test("a path ending at a leaf answers its value as one row and one column, as the console shapes it", async () => {
    const { answer, device } = await run(
      '{"datastore": "running", "path": "ex-if:interfaces/interface=ge-0/description"}',
      {
        data: `<interfaces xmlns="urn:example:ex-if"><interface><name>ge-0</name><description>port 0</description></interface></interfaces>`,
      },
    );
    expect(answer).toEqual({ fields: ["description"], rows: [{ description: "port 0" }], withheld: [] });
    expect(device.sent.at(-1)?.operation).toBe("get-config");
    expect(netconfAgentResult(answer, BUDGET, 5)).toMatchObject({ rowCount: 1 });
  });

  test("a path ending at a leaf-list answers one row per entry, and more entries than the request's limit are refused rather than cut", async () => {
    const options: FakeDeviceOptions = {
      data: `<interfaces xmlns="urn:example:ex-if"><interface><name>ge-0</name><alias>a</alias><alias>b</alias></interface></interfaces>`,
      texts: {
        "ex-if":
          "module ex-if { prefix exif; container interfaces { list interface { key name; leaf name { type string; } leaf-list alias { type string; } } } }",
      },
    };
    const { answer } = await run('{"datastore": "running", "path": "ex-if:interfaces/interface=ge-0/alias"}', options);
    expect(answer).toEqual({ fields: ["alias"], rows: [{ alias: "a" }, { alias: "b" }], withheld: [] });
    // Characterization: a leaf-list's values are its entries, so the request's limit refuses them as it refuses a list's.
    const over = await refused(
      '{"datastore": "running", "path": "ex-if:interfaces/interface=ge-0/alias", "limit": 1}',
      options,
    );
    expect(over.message).toBe(F.overLimit(1));
  });

  test("a leaf the device does not hold, in an entry it does, answers no rows and no fields", async () => {
    // Characterization: green before the fix and after it.
    const { answer } = await run('{"datastore": "running", "path": "ex-if:interfaces/interface=ge-0/description"}', {
      data: `<interfaces xmlns="urn:example:ex-if"><interface><name>ge-0</name></interface></interfaces>`,
    });
    expect(answer).toEqual({ fields: [], rows: [], withheld: [] });
  });
});

describe("refused after the check and before the read is sent", () => {
  const noRead = (sent: { operation: string }[]) =>
    expect(sent.some((request) => request.operation === "get-config" || request.operation === "get-data")).toBe(false);

  test("a path naming a withheld node, a node inside one, or a key filter on a withheld key", async () => {
    for (const [text, at, kind] of [
      [
        '{"datastore": "running", "path": "ex-if:interfaces/interface=ge-0/secret"}',
        "interfaces/interface/secret",
        "nacm:default-deny-all",
      ],
      [
        '{"datastore": "running", "path": "ex-if:interfaces/interface=ge-0/pw"}',
        "interfaces/interface/pw",
        "crypt-hash",
      ],
      ['{"datastore": "running", "path": "ex-if:users/user=guess"}', "users/user", "keyed by a withheld leaf"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each read runs on a fake device of its own, one after the other.
      const { error, message, device } = await refused(text);
      expect(error).toBeInstanceOf(NetconfAgentError);
      expect(message).toBe(F.withheldPath(kind));
      // The request's own path is never quoted back.
      expect(message.includes(at)).toBe(false);
      noRead(device.sent);
    }
  });

  test("a module or schema the library does not name", async () => {
    const read = await refused('{"datastore": "running", "path": "absent:x"}');
    expect(read.error).toBeInstanceOf(NetconfAgentError);
    expect(read.message).toBe(F.notInLibrary);
    expect(read.message.includes("absent")).toBe(false);
    noRead(read.device.sent);
    const schema = await refused('{"schema": "absent"}');
    expect(schema.error).toBeInstanceOf(NetconfAgentError);
    expect(schema.message).toBe(F.notInLibrary);
    // A module named on a later node is Studio's refusal too, never worded as the device's answer.
    const later = await refused('{"datastore": "running", "path": "ex-if:interfaces/absent:interface"}');
    expect(later.error).toBeInstanceOf(NetconfAgentError);
    expect(later.message).toBe(F.notInLibrary);
    noRead(later.device.sent);
  });

  test("fail closed past the check's total: more module texts than it reads, or more bytes, refused as Studio's", async () => {
    const BASE = 'xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"';
    const library = (names: readonly string[]): string =>
      `<rpc-reply ${BASE}><data><modules-state xmlns="urn:ietf:params:xml:ns:yang:ietf-yang-library">${names
        .map((name) => `<module><name>${name}</name><namespace>urn:example:${name}</namespace></module>`)
        .join("")}</modules-state></data></rpc-reply>`;
    const many = await refused(READ, {
      libraryReply: library(Array.from({ length: NETCONF_SCHEMA_BUDGET.maxTexts + 1 }, (_, index) => `m${index}`)),
    });
    expect(many.error).toBeInstanceOf(NetconfAgentError);
    expect(many.message).toBe(F.schemaTooLarge);
    expect(many.device.sent.map((request) => request.operation)).toEqual(["get"]);
    // Each text just under the reader's cap for one message; the fifth passes the total, and nothing more is fetched.
    const names = ["m0", "m1", "m2", "m3", "m4", "m5"];
    const big = `module m { prefix m; } /* ${"x".repeat(3_500_000)} */`;
    const heavy = await refused(READ, {
      libraryReply: library(names),
      texts: Object.fromEntries(names.map((name) => [name, big])),
    });
    expect(heavy.error).toBeInstanceOf(NetconfAgentError);
    expect(heavy.message).toBe(F.schemaTooLarge);
    expect(heavy.message).toContain("This is Studio's refusal, not the device's answer.");
    expect(heavy.device.sent.filter((request) => request.operation === "get-schema")).toHaveLength(5);
    noRead(heavy.device.sent);
  });

  test("fail closed: a library refused, a module text refused, or a text that breaks the grammar, never answered unchecked", async () => {
    for (const options of [
      { libraryReply: "<rpc-reply><rpc-error><error-tag>access-denied</error-tag></rpc-error></rpc-reply>" },
      { refuseSchema: "iana-crypt-hash" },
      { texts: { "ex-if": "module ex-if {" } },
      { libraryReply: "<not-xml" },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each read runs on a fake device of its own, one after the other.
      const { error, message, device } = await refused(READ, options);
      expect(error).toBeInstanceOf(NetconfAgentError);
      expect(message).toBe(F.schemaUnread);
      expect(message).not.toContain(FAKE_SECRET);
      noRead(device.sent);
    }
  });
});

describe("budgets refuse rather than cut, at their edges", () => {
  test("rows: exactly the budget is answered, one more is refused", async () => {
    expect((await run(READ, { data: interfacesData(10) })).answer.rows).toHaveLength(10);
    const over = await refused(READ, { data: interfacesData(11) });
    expect(over.message).toBe(F.overRows(10));
    expect(errorKind(over.error)).toBe("row-budget-refusal");
  });

  test("the request's own limit: exactly the limit is answered, one more is refused, and a limit past the budget is the budget", async () => {
    const limited = '{"datastore": "running", "path": "ex-if:interfaces", "limit": 3}';
    expect((await run(limited, { data: interfacesData(3) })).answer.rows).toHaveLength(3);
    const overLimit = await refused(limited, { data: interfacesData(4) });
    expect(overLimit.error).toBeInstanceOf(NetconfAgentError);
    expect(overLimit.message).toBe(F.overLimit(3));
    expect(errorKind(overLimit.error)).toBe("query");
    const wide = '{"datastore": "running", "path": "ex-if:interfaces", "limit": 50}';
    const overBudget = await refused(wide, { data: interfacesData(11) });
    expect(overBudget.message).toBe(F.overRows(10));
    expect(errorKind(overBudget.error)).toBe("row-budget-refusal");
  });

  test("bytes and rows of a result are refused past the budget, warnings absent when nothing is withheld", () => {
    const answer = { fields: ["a"], rows: [{ a: "x".repeat(50) }], withheld: [] };
    expect(netconfAgentResult(answer, BUDGET, 1)).toEqual({
      fields: ["a"],
      rows: [{ a: "x".repeat(50) }],
      rowCount: 1,
      executionTime: 1,
    });
    const thrown = (result: () => unknown): unknown => {
      try {
        result();
      } catch (error) {
        return error;
      }
      throw new Error("the result was answered");
    };
    const overBytes = thrown(() => netconfAgentResult(answer, { ...BUDGET, maxResultBytes: 10 }, 1));
    expect((overBytes as Error).message).toBe(byteBudgetSentence(60, 10));
    expect(errorKind(overBytes)).toBe("byte-budget-refusal");
    const overRows = thrown(() =>
      netconfAgentResult({ ...answer, rows: [{ a: "1" }, { a: "2" }] }, { ...BUDGET, maxResultRows: 1 }, 1),
    );
    expect((overRows as Error).message).toBe(rowBudgetSentence(2, 1));
    expect(errorKind(overRows)).toBe("row-budget-refusal");
  });

  test("the agent read's time budget is read from the clock it is handed", async () => {
    const device = fakeNetconfDevice();
    const call = manualCall(60_000);
    let release: (() => void) | undefined;
    const opening = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reading = runNetconfAgentReadWithin(
      async () => {
        await opening;
        return createNetconfAgentClient(device.session, netconfXmlPort, untimed());
      },
      planOf(READ),
      { ...BUDGET, statementTimeoutMs: 5 },
      call.time.schedule,
    ).catch((error: unknown) => error);
    // The budget is one timer armed through the seam, for the budget's milliseconds.
    expect(call.timers.map((timer) => timer.ms)).toEqual([5]);
    call.timers[0]?.fire();
    const caught = await reading;
    expect((caught as Error).message).toBe(F.time(5));
    expect(errorKind(caught)).toBe("time-budget-refusal");
    // A session still opening when the budget ran out is closed once it opens, and nothing is sent on it.
    expect(device.closed.count).toBe(0);
    release?.();
    await device.whenClosed;
    expect(device.closed.count).toBe(1);
    expect(device.sent).toEqual([]);
  });

  test("a read that ends before its budget disarms the budget's timer", async () => {
    const device = fakeNetconfDevice({ data: interfacesData(1) });
    const call = manualCall(60_000);
    await runNetconfAgentReadWithin(
      async () => createNetconfAgentClient(device.session, netconfXmlPort, untimed()),
      planOf(READ),
      BUDGET,
      call.time.schedule,
    );
    expect(call.timers.map((timer) => timer.armed)).toEqual([false]);
  });
});

describe("failures by category, never the device's or the credential's own text", () => {
  const failing =
    (error: unknown): (() => Promise<NetconfAgentClient>) =>
    async () => {
      throw error;
    };
  test("open and session failures", async () => {
    const SECRET = randomUUID();
    for (const [error, sentence] of [
      [new AuthenticationError(`refused ${SECRET}`), F.credential],
      [new DatabaseConfigError(`pin ${SECRET}`), F.settings],
      [new ConnectionError(`host ${SECRET}`), F.unreachable],
      [new NetconfSessionError({ reason: "deadline", detail: SECRET }), F.unreachable],
      [new XmlReaderError({ kind: "doctype" }), F.unreadable],
      [new QueryError(SECRET), F.unreadable],
      [new MetadataProjectionError("path", "name"), new MetadataProjectionError("path", "name").message],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each failure is its own read, one after the other.
      const caught = await runNetconfAgentReadWithin(failing(error), planOf(READ), BUDGET, SYSTEM_SCHEDULE).catch(
        (failure: unknown) => failure,
      );
      expect(caught).toBeInstanceOf(NetconfAgentError);
      expect(errorKind(caught)).toBe("query");
      expect((caught as Error).message).toBe(sentence);
      expect((caught as Error).message).not.toContain(SECRET);
    }
  });

  test("a session that ends during the module check is worded by its category, not as the check's refusal", async () => {
    const device = fakeNetconfDevice();
    const ending: typeof device.session = {
      request: async (request, time) => {
        if (request.operation === "get-schema") throw new NetconfSessionError({ reason: "closed-by-peer" });
        return device.session.request(request, time);
      },
      close: device.session.close,
    };
    const caught = await runNetconfAgentReadWithin(
      async () => createNetconfAgentClient(ending, netconfXmlPort, untimed()),
      planOf(READ),
      BUDGET,
      SYSTEM_SCHEDULE,
    ).catch((failure: unknown) => failure);
    expect((caught as Error).message).toBe(F.unreachable);
  });

  test("a defect of Studio's own rises unchanged", async () => {
    const defect = new TypeError("a defect");
    expect(
      await runNetconfAgentReadWithin(failing(defect), planOf(READ), BUDGET, SYSTEM_SCHEDULE).catch(
        (failure: unknown) => failure,
      ),
    ).toBe(defect);
  });

  test("the call's own stop, a call handed no egress service and the egress service's refusal pass as themselves", async () => {
    const refusal = new Error("Studio's egress rule refused this address");
    for (const error of [
      new TimeoutError("The call reached its deadline, so the NETCONF open stopped there and nothing more was sent."),
      new CancelledError("The caller stopped the call, so the NETCONF open stopped there and nothing more was sent."),
      new DatabaseConfigError(NETCONF_NO_EGRESS_SERVICE),
      refusal,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- each failure is its own read, one after the other.
      const caught = await runNetconfAgentReadWithin(failing(error), planOf(READ), BUDGET, SYSTEM_SCHEDULE).catch(
        (failure: unknown) => failure,
      );
      expect(caught).toBe(error);
    }
  });
});
