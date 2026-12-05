import { describe, expect, test } from "bun:test";
import {
  defaultConnection,
  savedConnectionNotice,
  shownConnection,
  unavailableConnectionNotice,
  unavailableSavedQueryNotice,
} from "@/lib/connection-availability";
import type { DatabaseConnection } from "@/lib/types";
import { bundledClientCatalog } from "../../helpers/engine-catalog";
import { PLANTED_REFUSAL_CODE, plantedClientCatalog } from "../../helpers/planted-client-catalog";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";

/** The bundled catalog, the one GET /api/engines answers with nothing installed. */
const BUNDLED = bundledClientCatalog();

const SENTENCE = 'No provider for the connection type "acmefoo" is installed in this LibreDB Studio.';

const orders: DatabaseConnection = {
  id: "pg",
  name: "Orders",
  type: "libredb",
  host: "localhost",
  port: 5432,
  createdAt: new Date("2026-11-21T10:00:00.000Z"),
};
const db2: DatabaseConnection = { ...orders, id: "my", name: "Billing", type: "libredb" };
const unknown = { ...orders, id: "u", name: "Acme", type: "acmefoo" } as unknown as DatabaseConnection;
const absent = { ...orders, id: "n", name: "Untyped", type: undefined } as unknown as DatabaseConnection;
const malformed = {
  ...orders,
  id: "m",
  name: "Malformed",
  type: { id: "libredb" },
} as unknown as DatabaseConnection;

/** The bundled engines, a served package engine and an engine only refused packages name. */
const PLANTED = plantedClientCatalog(["acmeavail"], ["acmegone"]).client;
const served = { ...orders, id: "s", name: "Acme Served", type: "acmeavail" } as unknown as DatabaseConnection;
const gone = { ...orders, id: "g", name: "Acme Gone", type: "acmegone" } as unknown as DatabaseConnection;
const GONE_SENTENCE = unavailableTypeSentence("acmegone", [PLANTED_REFUSAL_CODE]);

describe("defaultConnection (FND-1)", () => {
  test("answers the saved connection while it is listed and a provider can open it", () => {
    expect(defaultConnection(BUNDLED, [orders, db2], "my")).toBe(db2);
  });

  test.each([
    ["names no provider", unknown],
    ["names no type", absent],
    ["has a type that is not text", malformed],
  ])("answers the first available connection when the saved one %s", (_label, saved) => {
    expect(defaultConnection(BUNDLED, [saved, db2, orders], saved.id)).toBe(db2);
  });

  test("answers the first available connection when the saved one is not listed, or there is no saved id", () => {
    expect(defaultConnection(BUNDLED, [unknown, orders, db2], "gone")).toBe(orders);
    expect(defaultConnection(BUNDLED, [unknown, orders, db2], null)).toBe(orders);
  });

  test("answers null for an empty list and for a list with no available connection", () => {
    expect(defaultConnection(BUNDLED, [], null)).toBeNull();
    expect(defaultConnection(BUNDLED, [], "pg")).toBeNull();
    expect(defaultConnection(BUNDLED, [unknown, absent, malformed], "u")).toBeNull();
  });

  test("reading the served catalog: a package engine's connection is available, an unavailable engine's is not", () => {
    expect(defaultConnection(PLANTED, [gone, served, orders], "s")).toBe(served);
    expect(defaultConnection(PLANTED, [gone, served, orders], "g")).toBe(served);
    expect(defaultConnection(PLANTED, [gone], "g")).toBeNull();
    expect(defaultConnection(BUNDLED, [served, orders], "s")).toBe(orders);
  });
});

describe("shownConnection (FND-1)", () => {
  test("answers the shown connection while it is listed, whatever its type", () => {
    const shownNowUnknown = { ...orders, type: "acmefoo" } as unknown as DatabaseConnection;
    expect(shownConnection(BUNDLED, [db2, shownNowUnknown], "pg", "my")).toBe(shownNowUnknown);
    expect(shownConnection(BUNDLED, [db2, orders], "pg", "my")).toBe(orders);
  });

  test("answers defaultConnection when nothing is shown yet or the shown connection left the list", () => {
    expect(shownConnection(BUNDLED, [unknown, orders, db2], null, "my")).toBe(db2);
    expect(shownConnection(BUNDLED, [unknown, orders, db2], "gone", "my")).toBe(db2);
    expect(shownConnection(BUNDLED, [unknown, orders], "gone", null)).toBe(orders);
    expect(shownConnection(BUNDLED, [unknown], "gone", null)).toBeNull();
  });

  test("reading the served catalog: a package engine's connection is available, an unavailable engine's is not", () => {
    expect(shownConnection(PLANTED, [gone, served], "gone", "g")).toBe(served);
    expect(shownConnection(PLANTED, [gone, served], "g", "s")).toBe(gone);
    expect(shownConnection(PLANTED, [gone], null, "g")).toBeNull();
  });
});

describe("savedConnectionNotice (FND-1)", () => {
  test("names a listed saved connection whose type names no provider", () => {
    expect(savedConnectionNotice(BUNDLED, [orders, unknown], "u")).toEqual({
      title: "Connection unavailable",
      description: `Acme: ${SENTENCE}`,
    });
  });

  test("answers null for an available saved connection, one that is not listed, and no saved id", () => {
    expect(savedConnectionNotice(BUNDLED, [orders, unknown], "pg")).toBeNull();
    expect(savedConnectionNotice(BUNDLED, [orders, unknown], "gone")).toBeNull();
    expect(savedConnectionNotice(BUNDLED, [orders, unknown], null)).toBeNull();
  });

  test("reading the served catalog: a package engine's connection is available, an unavailable engine's is not", () => {
    expect(savedConnectionNotice(PLANTED, [served, gone], "s")).toBeNull();
    expect(savedConnectionNotice(PLANTED, [served, gone], "g")).toEqual({
      title: "Connection unavailable",
      description: `Acme Gone: ${GONE_SENTENCE}`,
    });
    expect(GONE_SENTENCE).toContain(PLANTED_REFUSAL_CODE);
  });
});

describe("unavailableConnectionNotice (FND-1)", () => {
  test("names the connection and gives the reason", () => {
    expect(unavailableConnectionNotice(unknown, SENTENCE)).toEqual({
      title: "Connection unavailable",
      description: `Acme: ${SENTENCE}`,
    });
  });

  test.each([
    ["missing", {}],
    ["empty", { name: "" }],
    ["not text", { name: 5 }],
  ])('calls a connection whose name is %s "This connection"', (_label, connection) => {
    expect(unavailableConnectionNotice(connection, SENTENCE)).toEqual({
      title: "Connection unavailable",
      description: `This connection: ${SENTENCE}`,
    });
  });
});

describe("unavailableSavedQueryNotice (FND-1)", () => {
  test("names the saved query and gives the reason", () => {
    expect(unavailableSavedQueryNotice({ name: "Acme report" }, SENTENCE)).toEqual({
      title: "Saved query unavailable",
      description: `Acme report: ${SENTENCE}`,
    });
  });

  test.each([
    ["missing", {}],
    ["empty", { name: "" }],
    ["not text", { name: ["Acme"] }],
  ])('calls a saved query whose name is %s "This saved query"', (_label, query) => {
    expect(unavailableSavedQueryNotice(query, SENTENCE)).toEqual({
      title: "Saved query unavailable",
      description: `This saved query: ${SENTENCE}`,
    });
  });
});
