/**
 * The connection form hook over a provider package's engine that declares connection fields of its own, with no module
 * mock: the form is composed from the engine's entry in the page's engine catalog by the real composer, so what is held
 * here is what a browser runs. The planted engine (tests/helpers/planted-declared-fields.ts) declares a select, a
 * secret text box, a conditioned text area and two readable text boxes; each is held, reset, loaded and saved by its
 * declared dialog. Every fabricated secret is generated at run time.
 */
import "../setup-dom";

import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act } from "@testing-library/react";
import { useConnectionForm } from "@/hooks/use-connection-form";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../helpers/mock-fetch";
import { DECLARING_ENGINE, publishedDeclaredFieldsCatalog } from "../helpers/planted-declared-fields";

/** The planted engine beside the published engines, so a switch to PostgreSQL's served engine is one the form takes. */
const CATALOG = publishedDeclaredFieldsCatalog();

/** A new form's declared values: the select at its absent value, every other box empty. */
const STARTS = { tenantRegion: "eu", tenantPhrase: "", routeMap: "", viewNote: "", planNote: "" };

/** The declared members of `connection`, by name, in declaration order, each only where it is set. */
function declaredOf(connection: DatabaseConnection | undefined): Record<string, unknown> {
  const record = (connection ?? {}) as Record<string, unknown>;
  return Object.fromEntries(Object.keys(STARTS).flatMap((name) => (name in record ? [[name, record[name]]] : [])));
}

/** The hook over the planted catalog, opened on `editConnection`, its probe and its save recorded. */
function renderForm(editConnection: DatabaseConnection | null = null) {
  const sent: DatabaseConnection[] = [];
  const saved: DatabaseConnection[] = [];
  const onTestConnection = mock(async (connection: DatabaseConnection) => {
    sent.push(connection);
    return { success: true };
  });
  const view = renderHook(
    ({ isOpen, target }: { isOpen: boolean; target: DatabaseConnection | null }) =>
      useConnectionForm({
        isOpen,
        onClose: () => {},
        onConnect: (connection: DatabaseConnection) => {
          saved.push(connection);
        },
        editConnection: target,
        onTestConnection,
      }),
    { catalog: CATALOG, initialProps: { isOpen: true, target: editConnection } },
  );
  return { ...view, sent, saved };
}

describe("a field an engine declares for itself in the connection form hook", () => {
  test("a planted package engine's declared select, text and textarea fields load, edit and save by their declared rules", async () => {
    const { result, saved } = renderForm();
    act(() => result.current.setType(DECLARING_ENGINE));
    expect(result.current.declaredValues).toEqual(STARTS);

    const phrase = randomUUID();
    act(() => {
      result.current.setFieldValue("password", randomUUID());
      result.current.setFieldValue("tenantPhrase", ` ${phrase} `);
      result.current.setFieldValue("routeMap", "a -> b\n  c -> d  ");
      result.current.setFieldValue("viewNote", "  shown  ");
      result.current.setFieldValue("planNote", "   ");
    });
    await act(async () => {
      await result.current.handleConnect();
    });
    // always: the choice as held; nonEmpty: byte for byte; trimmed: trimmed; typed: nothing for a box of spaces.
    expect(declaredOf(saved[0])).toEqual({
      tenantRegion: "eu",
      tenantPhrase: ` ${phrase} `,
      routeMap: "a -> b\n  c -> d  ",
      viewNote: "shown",
    });

    // Editing the saved connection loads each declared value, and an emptied box is left out of the next save.
    const edit = renderForm(saved[0]);
    expect(edit.result.current.declaredValues).toEqual({
      ...STARTS,
      tenantPhrase: ` ${phrase} `,
      routeMap: "a -> b\n  c -> d  ",
      viewNote: "shown",
    });
    act(() => edit.result.current.setFieldValue("viewNote", ""));
    // A choice that hides the route map clears it from the form, and a save leaves it out.
    act(() => edit.result.current.setFieldValue("tenantRegion", "us"));
    expect(edit.result.current.declaredValues.routeMap).toBe("");
    await act(async () => {
      await edit.result.current.handleConnect();
    });
    expect(declaredOf(edit.saved[0])).toEqual({ tenantRegion: "us", tenantPhrase: ` ${phrase} ` });
    expect(edit.saved[0]?.id).toBe(saved[0]?.id);
  });

  test("switching engine, pasting a new address and closing reset every declared field", async () => {
    const { result, rerender } = renderForm();
    const fill = () =>
      act(() => {
        result.current.setFieldValue("tenantRegion", "us");
        result.current.setFieldValue("tenantPhrase", randomUUID());
        result.current.setFieldValue("viewNote", "kept nowhere");
      });

    act(() => result.current.setType(DECLARING_ENGINE));
    fill();
    act(() => result.current.setType("postgres"));
    expect(result.current.declaredValues).toEqual({});
    act(() => result.current.setType(DECLARING_ENGINE));
    expect(result.current.declaredValues).toEqual(STARTS);

    // A paste that names another engine starts a new target, and coming back starts the declared fields again.
    // PostgreSQL's package reads its paste on Studio's server, so the paste is awaited.
    fill();
    const fields = { host: "db.example", port: "5432", user: "reader", database: "app" };
    mockGlobalFetch({ "/api/connections/paste": { json: { outcome: "read", fields, notices: [], cautions: [] } } });
    act(() => {
      result.current.setPasteInput("postgres://reader@db.example:5432/app");
    });
    await act(async () => {
      await result.current.handlePasteConnectionString();
    });
    restoreGlobalFetch();
    expect(result.current.type).toBe("postgres");
    expect(result.current.declaredValues).toEqual({});
    act(() => result.current.setType(DECLARING_ENGINE));
    expect(result.current.declaredValues).toEqual(STARTS);

    // Closing the dialog clears them with every other connection field.
    fill();
    rerender({ isOpen: false, target: null });
    expect(result.current.declaredValues).toEqual({});
  });

  test("Duplicate carries a declared field and Test sends what Save writes", async () => {
    const phrase = randomUUID();
    const original = {
      id: `declared-${randomUUID()}`,
      name: "declared",
      type: DECLARING_ENGINE,
      host: "db.internal",
      port: 7000,
      createdAt: new Date(0),
      tenantRegion: "us",
      tenantPhrase: phrase,
      viewNote: "copied",
    } as unknown as DatabaseConnection;
    // Duplicate opens the dialog on a copy of the record as an edit target (Studio's duplicate).
    const copy = { ...original, id: `copy-${randomUUID()}`, name: "declared (copy)" } as DatabaseConnection;
    const { result, sent, saved } = renderForm(copy);
    expect(result.current.editRefusal).toBeNull();
    expect(result.current.declaredValues).toEqual({
      ...STARTS,
      tenantRegion: "us",
      tenantPhrase: phrase,
      viewNote: "copied",
    });

    await act(async () => {
      await result.current.handleTestConnection();
    });
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(declaredOf(sent[0])).toEqual({ tenantRegion: "us", tenantPhrase: phrase, viewNote: "copied" });
    expect(declaredOf(saved[0])).toEqual(declaredOf(sent[0]));
    expect(saved[0]?.id).toBe(copy.id);
  });

  test("an edit target holding a declared value that is not text is refused by name, never drawn empty", () => {
    const target = {
      id: `declared-${randomUUID()}`,
      name: "declared",
      type: DECLARING_ENGINE,
      host: "db.internal",
      port: 7000,
      createdAt: new Date(0),
      tenantRegion: 7,
    } as unknown as DatabaseConnection;
    const { result } = renderForm(target);
    expect(result.current.editRefusal?.sentence).toBe(
      "This connection holds a value in Region that is not text, which the connection dialog cannot draw or save.",
    );
    // Nothing of the target is seeded: the form keeps its defaults, so no save can write the value away.
    expect(result.current.type).toBeNull();
    expect(result.current.declaredValues).toEqual({});
  });

  test("a blank required declared secret is refused before Test or Save sends anything", async () => {
    const { result, sent, saved } = renderForm();
    act(() => result.current.setType(DECLARING_ENGINE));
    act(() => result.current.setFieldValue("tenantPhrase", "   "));
    await act(async () => {
      await result.current.handleTestConnection();
    });
    expect(result.current.testResult).toEqual({ tone: "error", message: "Enter the tenant phrase." });
    await act(async () => {
      await result.current.handleConnect();
    });
    expect([sent, saved]).toEqual([[], []]);
  });
});
