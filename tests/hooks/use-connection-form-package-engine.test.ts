/**
 * The connection form hook over a provider package's engine, with no module mock: the form is composed from the
 * engine's entry in the page's engine catalog by the real composer (src/lib/db/connection-form.ts), so what is held
 * here is what a browser runs. The planted engine (`withDialogFacts` in tests/helpers/package-catalog.ts) names, by the
 * very names Studio's form table binds for its own engines, a check, a Host hint, a Host identity, an import and a
 * paste, and Studio binds none of them for it (docs/providers/CONTRACT.md, clause M-32).
 */
import "../setup-dom";

import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act } from "@testing-library/react";
import { useConnectionForm } from "@/hooks/use-connection-form";
import { engineConnectionForm } from "@/lib/db-ui-config";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { withDialogFacts } from "../helpers/package-catalog";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";

const PACKAGE_ENGINE = "acmeform";
const CATALOG = plantedClientCatalog([PACKAGE_ENGINE], [], { [PACKAGE_ENGINE]: withDialogFacts }).client;
const UNBOUND_PASSWORD_CHECK =
  "This LibreDB Studio cannot run the check the provider package declares for the field password, so it does not send this connection.";

/** The hook over the planted catalog, its probe and its save recorded. */
function renderForm() {
  const sent: DatabaseConnection[] = [];
  const saved: DatabaseConnection[] = [];
  const onTestConnection = mock(async (connection: DatabaseConnection) => {
    sent.push(connection);
    return { success: true };
  });
  const view = renderHook(
    () =>
      useConnectionForm({
        isOpen: true,
        onClose: () => {},
        onConnect: (connection: DatabaseConnection) => {
          saved.push(connection);
        },
        editConnection: null,
        onTestConnection,
      }),
    { catalog: CATALOG },
  );
  return { ...view, sent, saved, onTestConnection };
}

describe("a provider package's engine in the connection form hook", () => {
  test("a package engine's dialog binds no named function", () => {
    const form = engineConnectionForm(CATALOG, PACKAGE_ENGINE);
    expect(form.hostHint).toBeUndefined();
    expect(form.hostIdentity).toBeUndefined();
    expect(form.connectionImport).toBeUndefined();
    const check = form.fieldRules?.password?.check;
    expect(check?.(randomUUID())).toBe(UNBOUND_PASSWORD_CHECK);
    expect(check?.("")).toBe(UNBOUND_PASSWORD_CHECK);
  });

  test("Test and Save refuse a value in a field whose rule names a check, with core's sentence naming the field, and send nothing", async () => {
    const { result, sent, saved, onTestConnection } = renderForm();
    act(() => result.current.setType(PACKAGE_ENGINE));
    expect(result.current.host).toBe("acme.example");
    expect(result.current.port).toBe("7443");
    const secret = randomUUID();
    act(() => result.current.setFieldValue("password", secret));
    await act(async () => {
      await result.current.handleTestConnection();
    });
    expect(result.current.testResult).toEqual({ tone: "error", message: UNBOUND_PASSWORD_CHECK });
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(result.current.testResult).toEqual({ tone: "error", message: UNBOUND_PASSWORD_CHECK });
    expect(onTestConnection).not.toHaveBeenCalled();
    expect(saved).toEqual([]);

    act(() => result.current.setFieldValue("password", ""));
    await act(async () => {
      await result.current.handleTestConnection();
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: PACKAGE_ENGINE, host: "acme.example", port: 7443 });
    expect(JSON.stringify(sent[0])).not.toContain(secret);
  });

  test("a package engine's declared paste is never read and its formats never named", () => {
    const { result } = renderForm();
    act(() => result.current.setPasteInput("acmeform://acme.example:7443/main"));
    act(() => result.current.handlePasteConnectionString());
    expect(result.current.type).toBeNull();
    expect(result.current.testResult?.tone).toBe("error");
    expect(result.current.testResult?.message).toStartWith("Could not parse connection string. Supported formats: ");
    expect(result.current.testResult?.message).not.toContain("acmeform");
    expect(result.current.pasteFormats).not.toContain("acmeform");
  });
});
