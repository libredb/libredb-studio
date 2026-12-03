/**
 * Oxia's data servers in the connection form hook, a field Oxia's declaration declares for itself: the form is composed
 * from Oxia's entry in the bundled engine catalog by the real composer, with no module mock, so what is held here is
 * what a browser runs. The cases moved out of the describe "the dataServers field" of
 * tests/hooks/use-connection-form.test.ts, each title and its inputs kept, read through the declared values. Oxia's
 * switch ports or retires each title here through its case table.
 */
import "../setup-dom";

import { describe, expect, test } from "bun:test";
import { act } from "@testing-library/react";
import { useConnectionForm } from "@/hooks/use-connection-form";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";

/** The data servers a saved connection holds, a field Oxia declares for itself and no core type names. */
const serversOf = (connection: DatabaseConnection | undefined): unknown =>
  (connection as Readonly<Record<string, unknown>> | undefined)?.dataServers;

/** An Oxia connection to edit, holding `extra`. */
const cluster = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    name: "Cluster",
    type: "oxia",
    host: "a.internal",
    port: 6648,
    createdAt: new Date(0),
    ...extra,
  }) as unknown as DatabaseConnection;

/** The hook over the bundled catalog, opened on `editConnection`, its saves recorded. */
function renderForm(editConnection: DatabaseConnection | null = null) {
  const saved: DatabaseConnection[] = [];
  const view = renderHook(
    ({ isOpen, target }: { isOpen: boolean; target: DatabaseConnection | null }) =>
      useConnectionForm({
        isOpen,
        onClose: () => {},
        onConnect: (connection: DatabaseConnection) => {
          saved.push(connection);
        },
        editConnection: target,
        onTestConnection: async () => ({ success: true }),
      }),
    { initialProps: { isOpen: true, target: editConnection } },
  );
  return { ...view, saved };
}

describe("the dataServers field", () => {
  test("typed text is saved as typed for a type that takes the field", async () => {
    const { result, saved } = renderForm();
    act(() => result.current.setType("oxia"));
    act(() => result.current.setFieldValue("dataServers", "  a.internal:6648, b.internal:6648 "));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(saved).toHaveLength(1);
    expect(serversOf(saved[0])).toBe("  a.internal:6648, b.internal:6648 ");
  });

  test.each(["", "   "])("an empty or blank box writes no key (%p)", async (typed) => {
    const { result, saved } = renderForm();
    act(() => result.current.setType("oxia"));
    act(() => result.current.setFieldValue("dataServers", typed));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toHaveProperty("dataServers");
  });

  test("a type that does not take the field drops it", async () => {
    const { result, saved } = renderForm();
    act(() => result.current.setType("oxia"));
    act(() => result.current.setFieldValue("dataServers", "a.internal:6648"));
    act(() => result.current.setType("postgres"));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toHaveProperty("dataServers");
  });

  test("editing a connection without one shows an empty box", () => {
    const listed = cluster("c1", { dataServers: "a.internal:6648" });
    const unlisted = cluster("c2", { name: "Other cluster", host: "b.internal" });

    const { result, rerender } = renderForm(listed);
    expect(result.current.declaredValues.dataServers).toBe("a.internal:6648");

    rerender({ isOpen: true, target: unlisted });
    expect(result.current.declaredValues.dataServers).toBe("");
  });

  test("emptying the box of an edited connection clears the list it had", async () => {
    // The text box owns the field: a list kept from the stored connection would keep sending the
    // token to servers the user took off it.
    const listed = cluster("c1", { dataServers: "a.internal:6648,b.internal:6648" });
    const { result, saved } = renderForm(listed);
    expect(result.current.declaredValues.dataServers).toBe("a.internal:6648,b.internal:6648");
    act(() => result.current.setFieldValue("dataServers", ""));
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toHaveProperty("dataServers");
  });

  test("closing the dialog resets it", () => {
    const { result, rerender } = renderForm();
    act(() => result.current.setType("postgres"));
    act(() => result.current.setType("oxia"));
    act(() => result.current.setFieldValue("dataServers", "a.internal:6648"));
    expect(result.current.declaredValues.dataServers).toBe("a.internal:6648");

    rerender({ isOpen: false, target: null });
    rerender({ isOpen: true, target: null });
    expect(result.current.declaredValues.dataServers).toBeUndefined();
    act(() => result.current.setType("oxia"));
    expect(result.current.declaredValues.dataServers).toBe("");
  });
});
