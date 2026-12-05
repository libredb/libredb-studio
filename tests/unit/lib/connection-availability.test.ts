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

const postgres: DatabaseConnection = {
  id: "pg",
  name: "Orders",
  type: "postgres",
  host: "localhost",
  port: 5432,
  createdAt: new Date("2026-11-21T10:00:00.000Z"),
};
const oracle: DatabaseConnection = { ...postgres, id: "my", name: "Billing", type: "oracle" };
const unknown = { ...postgres, id: "u", name: "Acme", type: "acmefoo" } as unknown as DatabaseConnection;
const absent = { ...postgres, id: "n", name: "Untyped", type: undefined } as unknown as DatabaseConnection;
const malformed = {
  ...postgres,
  id: "m",
  name: "Malformed",
  type: { id: "postgres" },
} as unknown as DatabaseConnection;

/** The bundled engines, a served package engine and an engine only refused packages name. */
const PLANTED = plantedClientCatalog(["acmeavail"], ["acmegone"]).client;
const served = { ...postgres, id: "s", name: "Acme Served", type: "acmeavail" } as unknown as DatabaseConnection;
const gone = { ...postgres, id: "g", name: "Acme Gone", type: "acmegone" } as unknown as DatabaseConnection;
const GONE_SENTENCE = unavailableTypeSentence("acmegone", [PLANTED_REFUSAL_CODE]);

describe("defaultConnection (FND-1)", () => {
  test("answers the saved connection while it is listed and a provider can open it", () => {
    expect(defaultConnection(BUNDLED, [postgres, oracle], "my")).toBe(oracle);
  });

  test.each([
    ["names no provider", unknown],
    ["names no type", absent],
    ["has a type that is not text", malformed],
  ])("answers the first available connection when the saved one %s", (_label, saved) => {
    expect(defaultConnection(BUNDLED, [saved, oracle, postgres], saved.id)).toBe(oracle);
  });

  test("answers the first available connection when the saved one is not listed, or there is no saved id", () => {
    expect(defaultConnection(BUNDLED, [unknown, postgres, oracle], "gone")).toBe(postgres);
    expect(defaultConnection(BUNDLED, [unknown, postgres, oracle], null)).toBe(postgres);
  });

  test("answers null for an empty list and for a list with no available connection", () => {
    expect(defaultConnection(BUNDLED, [], null)).toBeNull();
    expect(defaultConnection(BUNDLED, [], "pg")).toBeNull();
    expect(defaultConnection(BUNDLED, [unknown, absent, malformed], "u")).toBeNull();
  });

  test("reading the served catalog: a package engine's connection is available, an unavailable engine's is not", () => {
    expect(defaultConnection(PLANTED, [gone, served, postgres], "s")).toBe(served);
    expect(defaultConnection(PLANTED, [gone, served, postgres], "g")).toBe(served);
    expect(defaultConnection(PLANTED, [gone], "g")).toBeNull();
    expect(defaultConnection(BUNDLED, [served, postgres], "s")).toBe(postgres);
  });
});

describe("shownConnection (FND-1)", () => {
  test("answers the shown connection while it is listed, whatever its type", () => {
    const shownNowUnknown = { ...postgres, type: "acmefoo" } as unknown as DatabaseConnection;
    expect(shownConnection(BUNDLED, [oracle, shownNowUnknown], "pg", "my")).toBe(shownNowUnknown);
    expect(shownConnection(BUNDLED, [oracle, postgres], "pg", "my")).toBe(postgres);
  });

  test("answers defaultConnection when nothing is shown yet or the shown connection left the list", () => {
    expect(shownConnection(BUNDLED, [unknown, postgres, oracle], null, "my")).toBe(oracle);
    expect(shownConnection(BUNDLED, [unknown, postgres, oracle], "gone", "my")).toBe(oracle);
    expect(shownConnection(BUNDLED, [unknown, postgres], "gone", null)).toBe(postgres);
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
    expect(savedConnectionNotice(BUNDLED, [postgres, unknown], "u")).toEqual({
      title: "Connection unavailable",
      description: `Acme: ${SENTENCE}`,
    });
  });

  test("answers null for an available saved connection, one that is not listed, and no saved id", () => {
    expect(savedConnectionNotice(BUNDLED, [postgres, unknown], "pg")).toBeNull();
    expect(savedConnectionNotice(BUNDLED, [postgres, unknown], "gone")).toBeNull();
    expect(savedConnectionNotice(BUNDLED, [postgres, unknown], null)).toBeNull();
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
