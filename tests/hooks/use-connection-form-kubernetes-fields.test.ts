/**
 * The connection form hook over Kubernetes' namespace list and TLS server name, two fields core's vocabulary once named
 * and Kubernetes' package declares for itself (#3309), read from its bundled package's entry in the published catalog
 * by the real composer, with no module mock, so what is held here is what a browser runs. Each field starts, loads,
 * resets and saves by its declared dialog, and a connection the browser cached before the move loads into the form and
 * saves back as it was cached. Every fabricated secret is generated at run time.
 */
import "../setup-dom";

import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act } from "@testing-library/react";
import { useConnectionForm } from "@/hooks/use-connection-form";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";

/** The hook over the published catalog, opened on `editConnection`, its save recorded. */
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
        onTestConnection: mock(async () => ({ success: true })),
      }),
    { initialProps: { isOpen: true, target: editConnection } },
  );
  return { ...view, saved };
}

/** Presses Save on `view`'s form and answers the record it saved, or undefined where the form refused it. */
async function save(view: ReturnType<typeof renderForm>): Promise<Record<string, unknown> | undefined> {
  await act(async () => {
    await view.result.current.handleConnect();
  });
  return view.saved.at(-1) as Record<string, unknown> | undefined;
}

/** A Kubernetes form for a new connection to a cluster on this machine, its token typed. */
function kubernetesForm() {
  const view = renderForm();
  act(() => view.result.current.setType("kubernetes"));
  act(() => view.result.current.setHost("127.0.0.1"));
  act(() => view.result.current.setPassword(randomUUID()));
  return view;
}

describe("Kubernetes' namespace list and TLS server name, text boxes its package declares", () => {
  test("a new form starts both as empty boxes, and a save writes each as typed", async () => {
    const view = kubernetesForm();
    expect(view.result.current.declaredValues).toEqual({ namespaces: "", tlsServerName: "" });
    act(() => view.result.current.setFieldValue("namespaces", "shop, web"));
    act(() => view.result.current.setFieldValue("tlsServerName", "api.internal"));
    expect(await save(view)).toMatchObject({ namespaces: "shop, web", tlsServerName: "api.internal" });
  });

  test("an empty box or a box of spaces writes no key, and another engine's save drops both", async () => {
    const blank = kubernetesForm();
    act(() => blank.result.current.setFieldValue("tlsServerName", "   "));
    const written = await save(blank);
    expect(written).not.toHaveProperty("namespaces");
    expect(written).not.toHaveProperty("tlsServerName");

    const switched = kubernetesForm();
    act(() => switched.result.current.setFieldValue("namespaces", "shop"));
    act(() => switched.result.current.setFieldValue("tlsServerName", "api.internal"));
    act(() => switched.result.current.setType("postgres"));
    act(() => switched.result.current.setHost("db.internal"));
    const other = await save(switched);
    expect(other).not.toHaveProperty("namespaces");
    expect(other).not.toHaveProperty("tlsServerName");
  });

  test("an edit loads the stored fields, a connection without them shows empty boxes, and closing resets them", () => {
    const stored = {
      id: `conn-${randomUUID()}`,
      name: "Cluster",
      type: "kubernetes",
      host: "127.0.0.1",
      port: 6443,
      password: randomUUID(),
      namespaces: "shop",
      tlsServerName: "api.internal",
      createdAt: new Date(),
    } as unknown as DatabaseConnection;
    const view = renderForm(stored);
    expect(view.result.current.declaredValues).toEqual({ namespaces: "shop", tlsServerName: "api.internal" });
    const { namespaces: _n, tlsServerName: _t, ...bare } = stored as unknown as Record<string, unknown>;
    view.rerender({ isOpen: true, target: { ...bare, id: `conn-${randomUUID()}` } as unknown as DatabaseConnection });
    expect(view.result.current.declaredValues).toEqual({ namespaces: "", tlsServerName: "" });
    view.rerender({ isOpen: false, target: null });
    view.rerender({ isOpen: true, target: null });
    expect(view.result.current.declaredValues).toEqual({});
  });
});

describe("a Kubernetes connection the browser cached before the two fields moved", () => {
  test("holding both fields, it loads into the form with them and saves back as it was cached", async () => {
    const cached = {
      id: `conn-${randomUUID()}`,
      name: "Cached kubernetes",
      type: "kubernetes",
      host: "127.0.0.1",
      port: 6443,
      password: randomUUID(),
      database: "shop",
      namespaces: "shop billing",
      apiPath: "/k8s/clusters/c-m-abc12",
      tlsServerName: "api.internal",
      // What the dialog wrote on every save before the move, beside the engine's fields.
      environment: "other",
      color: "#6b7280",
      createdAt: "2026-12-01T00:00:00.000Z",
    } as unknown as DatabaseConnection;
    const view = renderForm(cached);
    expect(view.result.current.declaredValues).toEqual({ namespaces: "shop billing", tlsServerName: "api.internal" });
    expect(await save(view)).toEqual(cached as unknown as Record<string, unknown>);
  });
});
