import "../setup-dom";

import { describe, test, expect, mock } from "bun:test";
import { randomUUID } from "node:crypto";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { PLANTED_REFUSAL_CODE, plantedClientCatalog } from "../helpers/planted-client-catalog";

import { useConnectionForm } from "@/hooks/use-connection-form";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { unknownTypeSentence } from "@/lib/db/type-id";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";
import type { DatabaseConnection } from "@/lib/types";

/**
 * The connection form handed an edit target whose type the page's engine catalog does not serve, through the real hook
 * and the real `DB_UI_CONFIG`: unlike tests/hooks/use-connection-form.test.ts, nothing here mocks a module the form
 * reads, and the page's engine catalog (`engineRefusal`) is what refuses such a type, so a test here cannot pass
 * against a mocked table. A target of a provider package's engine the catalog serves is seeded like any other.
 *
 * A host application hands the published `ConnectionModal` any record it holds, so the target may carry a type this
 * package has no provider for. The form seeds nothing from it and answers its refusal, so the dialog can say why
 * instead of throwing in render or rebinding the record to another engine.
 */

/** A fabricated credential, only ever compared against the form's state. */
const CANARY = "SEED-CANARY-7f3a";

const P1 = {
  id: "p1",
  name: "DB One",
  type: "postgres",
  host: "one.internal",
  port: 5432,
  user: "reader",
  password: CANARY,
  createdAt: new Date(0),
} as DatabaseConnection;
const P2 = {
  id: "p2",
  name: "DB Two",
  type: "postgres",
  host: "two.internal",
  createdAt: new Date(0),
} as DatabaseConnection;
const U = {
  id: "u",
  name: "Acme",
  type: "acmefoo",
  host: "acme.internal",
  port: 7000,
  createdAt: new Date(0),
} as unknown as DatabaseConnection;

function formFor(editConnection: DatabaseConnection, catalog?: ClientCatalog) {
  return renderHook(
    ({ target }) => useConnectionForm({ isOpen: true, onClose: mock(), onConnect: mock(), editConnection: target }),
    { initialProps: { target: editConnection }, ...(catalog ? { catalog } : {}) },
  );
}

describe("useConnectionForm and an edit target whose type names no provider (FND-1)", () => {
  test("seeds nothing from an edit target whose type names no provider and answers its refusal", () => {
    const { result } = formFor(U);

    expect(result.current.editRefusal).toEqual({
      reason: "unknown",
      typeId: "acmefoo",
      sentence: unknownTypeSentence("acmefoo"),
      word: "Unavailable",
    });
    // The form keeps a new connection's state, which names no engine.
    expect(result.current.type).toBeNull();
    expect(result.current.name).toBe("");
    expect(result.current.host).toBe("localhost");
  });

  test("applying such a target withdraws the previous target's values", () => {
    const { result, rerender } = formFor(P1);
    expect(result.current.fieldValues.password).toBe(CANARY);
    expect(result.current.editRefusal).toBeNull();

    rerender({ target: U });

    expect(result.current.name).toBe("");
    expect(result.current.host).toBe("localhost");
    expect(result.current.fieldValues.password).toBe("");
    expect(result.current.editRefusal).not.toBeNull();
  });

  test("a later target a provider can open is seeded as before", () => {
    const { result, rerender } = formFor(U);

    rerender({ target: P2 });

    expect(result.current.editRefusal).toBeNull();
    expect(result.current.type).toBe("postgres");
    expect(result.current.name).toBe("DB Two");
    expect(result.current.host).toBe("two.internal");
  });
});

describe("useConnectionForm and an edit target of a provider package's engine", () => {
  test("an edit target of a provider package's engine the page's catalog serves is seeded with its values", () => {
    const password = randomUUID();
    const target = {
      id: "s",
      name: "Acme Seeded",
      type: "acmeseed",
      host: "seed.acme.example",
      port: 7100,
      user: "writer",
      password,
      database: "ledger",
      ssl: { mode: "require" },
      createdAt: new Date(0),
    } as unknown as DatabaseConnection;

    const { result } = formFor(target, plantedClientCatalog(["acmeseed"]).client);

    expect(result.current.editRefusal).toBeNull();
    expect(result.current.type as string).toBe("acmeseed");
    expect(result.current.name).toBe("Acme Seeded");
    expect(result.current.host).toBe("seed.acme.example");
    expect(result.current.port).toBe("7100");
    expect(result.current.fieldValues.user).toBe("writer");
    expect(result.current.fieldValues.password).toBe(password);
    expect(result.current.fieldValues.database).toBe("ledger");
    expect(result.current.sslMode).toBe("require");
  });

  test("an edit target of an engine only refused packages name answers the server's sentence and seeds nothing", () => {
    const target = {
      id: "g",
      name: "Acme Gone",
      type: "acmeseedgone",
      host: "gone.acme.example",
      createdAt: new Date(0),
    } as unknown as DatabaseConnection;

    const { result } = formFor(target, plantedClientCatalog([], ["acmeseedgone"]).client);

    expect(result.current.editRefusal).toEqual({
      reason: "unavailable",
      typeId: "acmeseedgone",
      codes: [PLANTED_REFUSAL_CODE],
      sentence: unavailableTypeSentence("acmeseedgone", [PLANTED_REFUSAL_CODE]),
      word: "Unavailable",
    });
    expect(result.current.type).toBeNull();
    expect(result.current.host).toBe("localhost");
  });
});
