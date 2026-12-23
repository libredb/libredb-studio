import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { COLUMN_VALUES_MOST, readColumnValues } from "@/lib/agent/column-values";
import { columnValuesOf } from "@/lib/agent/column-values-body";
import { COLUMN_VALUES_EXCEPT_MAX, COLUMN_VALUES_NAME_MAX_CHARACTERS } from "@/lib/agent/column-values-request";
import { AGENT_WORKFLOW_BUDGETS, catalogReadPolicy } from "@/lib/agent/execution-policy";
import type { AgentPermission } from "@/lib/agent/types";
import { DEFAULT_MASKING_CONFIG } from "@/lib/data-masking";
import { ExecutionProfileError } from "@/lib/db/errors";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { providerError } from "@libredb/provider-sdk/errors";
import {
  plantedOverlayRun,
  type PlantedRunOptions,
  type PlantedSqlOverlayOptions,
  plantedSqlOverlay,
} from "../../../helpers/planted-sql-overlay";
import { withCatalog } from "../../../helpers/package-catalog";

const CAPTURE = { kinds: ["columns"], kindWords: [{ word: "base", kind: "table" }], build: () => new Map() } as const;
const STATEMENT = `SELECT listed FROM acme_values WHERE held <= ${COLUMN_VALUES_MOST}`;

type Values = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
const mapsOf = (values: Values) =>
  new Map(Object.entries(values).map(([table, columns]) => [table, new Map(Object.entries(columns))]));

interface Case {
  readonly setting?: boolean;
  readonly permission?: AgentPermission;
  readonly except?: readonly string[] | null;
  readonly offers?: boolean;
  readonly build?: NonNullable<PlantedSqlOverlayOptions["columnValues"]>["build"];
  readonly answer?: PlantedRunOptions["answer"];
}

/** One reading on a planted engine whose package lists `values`, and what reached the database for it. */
async function readingOf(values: Values, more: Case = {}) {
  const planted = plantedSqlOverlay({
    capture: CAPTURE,
    ...(more.offers === false
      ? {}
      : {
          columnValues: {
            compose: (most) => `SELECT listed FROM acme_values WHERE held <= ${most}`,
            build: more.build ?? (() => mapsOf(values)),
          },
        }),
  });
  return await withCatalog(planted.catalog, async () => {
    // At least one row for each column the answer holds: an answer of more columns than rows is refused.
    const { context, requests } = plantedOverlayRun(planted, {
      mode: "agent",
      estimates: 10,
      ...(more.answer === undefined ? {} : { answer: more.answer }),
    });
    const reading = await readColumnValues(
      { ...context, connection: { ...context.connection, agentColumnValues: more.setting ?? true } },
      {
        permission: more.permission ?? "read-data",
        ...(more.except === null ? {} : { columnValues: { except: more.except ?? [] } }),
      },
    );
    return { reading, requests };
  });
}

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

let quiet: ReturnType<typeof spyOn>[] = [];
let warned: ReturnType<typeof spyOn>;
beforeEach(() => {
  warned = spyOn(console, "warn").mockImplementation(() => {});
  quiet = [
    warned,
    spyOn(console, "log").mockImplementation(() => {}),
    spyOn(console, "error").mockImplementation(() => {}),
  ];
});
afterEach(() => quiet.forEach((spy) => spy.mockRestore()));

describe("reading the values of columns", () => {
  test("sends the package's one statement, within the limits of a catalog read, and sorts each list", async () => {
    const { reading, requests } = await readingOf({ orders: { status: ["paid", "open"], kind: ["b", "a"] } });
    expect(reading).toMatchObject({
      kind: "read",
      columns: 2,
      values: mapsOf({ orders: { status: ["open", "paid"], kind: ["a", "b"] } }),
      charged: { statements: 1 },
    });
    expect(requests.map(({ statement }) => statement)).toEqual([STATEMENT]);
    const { budgets } = catalogReadPolicy(AGENT_WORKFLOW_BUDGETS.investigation.policy);
    expect(requests[0].readOnly?.budget).toEqual({
      maxRows: budgets.maxResultRows,
      maxBytes: budgets.maxResultBytes,
    });
  });

  test.each<[string, Case]>([
    ["the setting of the connection is off", { setting: false }],
    ["the question only suggests queries", { permission: "suggest-only" }],
    ["the question is about server activity", { permission: "server-activity" }],
    ["the question says nothing about masking", { except: null }],
    ["the engine's package has no such reading", { offers: false }],
  ])("sends nothing where %s", async (_, more) => {
    const { reading, requests } = await readingOf({ orders: { status: ["paid"] } }, more);
    expect(reading).toBeNull();
    expect(requests).toEqual([]);
  });

  test("leaves out a column a masking rule names, in any letter case and in each form the grid compares", async () => {
    const { reading } = await readingOf(
      {
        people: { Email: ["a"], "phone (2)": ["b"], CITY: ["c"], "city (2)": ["d"], city_code: ["e"], rank: ["f"] },
        only: { SALARY: ["g"] },
      },
      { except: ["City"] },
    );
    expect(reading).toMatchObject({
      columns: 2,
      values: mapsOf({ people: { city_code: ["e"], rank: ["f"] } }),
    });
  });

  test("each built-in rule is a plain name, which is all the server compares", () => {
    for (const { columnPatterns } of DEFAULT_MASKING_CONFIG.patterns) {
      for (const pattern of columnPatterns) expect(pattern).toMatch(/^\w+$/);
    }
  });

  test("a reading that fails says why and throws nothing", async () => {
    const refused = await readingOf(
      {},
      { answer: () => Promise.reject(providerError("query", { message: "permission denied" })) },
    );
    expect(refused.reading).toMatchObject({ kind: "unread", reason: "READ_REFUSED", charged: { statements: 1 } });
    const unopened = await readingOf(
      {},
      { answer: () => Promise.reject(new ExecutionProfileError("no", "PROFILE_UNSUPPORTED_BY_ENGINE" as never)) },
    );
    expect(unopened.reading).toMatchObject({ kind: "unread", reason: "READ_REFUSED" });
    const long = Array.from({ length: COLUMN_VALUES_MOST + 1 }, (_, at) => `v${at}`);
    expect((await readingOf({ orders: { status: long } })).reading).toMatchObject({
      kind: "unread",
      reason: "PACKAGE_ANSWER_REFUSED",
    });
  });

  test("a reading that fails is logged with its reason and the kind of the error, and with no value", async () => {
    const value = "paid-7f3a";
    const long = Array.from({ length: COLUMN_VALUES_MOST + 1 }, (_, at) => `${value}-${at}`);
    await readingOf({ orders: { status: long } });
    const lines = warned.mock.calls.map((call: readonly unknown[]) => call.join(" ")).join("\n");
    expect(lines).toContain("the values of columns could not be read");
    expect(lines).toContain("PACKAGE_ANSWER_REFUSED");
    expect(lines).toContain("PackageFunctionError");
    expect(lines).not.toContain(value);
  });
});

describe("columnValues of a request", () => {
  test("is read as it is sent, and none is none", () => {
    expect(columnValuesOf(undefined, "suggest-only")).toEqual({});
    expect(columnValuesOf({ except: ["city"] }, "read-data")).toEqual({ columnValues: { except: ["city"] } });
    const most = Array(COLUMN_VALUES_EXCEPT_MAX).fill("x".repeat(COLUMN_VALUES_NAME_MAX_CHARACTERS));
    expect(columnValuesOf({ except: most }, "read-data")).toEqual({ columnValues: { except: most } });
  });

  test.each<[string, unknown, string]>([
    ["null", null, "columnValues: "],
    ["a list", [], "columnValues: "],
    ["no except", {}, "columnValues.except: "],
    ["another member", { except: [], all: true }, "columnValues: "],
    ["an empty name", { except: ["a", ""] }, "columnValues.except[1]: "],
    ["a number", { except: [1] }, "columnValues.except[0]: "],
    ["a long name", { except: ["x".repeat(COLUMN_VALUES_NAME_MAX_CHARACTERS + 1)] }, "columnValues.except[0]: "],
    ["many names", { except: Array(COLUMN_VALUES_EXCEPT_MAX + 1).fill("a") }, "columnValues.except: "],
  ])("%s is refused", (_, value, start) => {
    const read = columnValuesOf(value, "read-data");
    expect("refusal" in read && read.refusal).toStartWith(start);
  });

  test.each<AgentPermission>(["suggest-only", "server-activity"])("is refused with %s", (permission) => {
    expect(columnValuesOf({ except: [] }, permission)).toEqual({
      refusal: "columnValues goes only with the permission read-data",
    });
  });
});
