/**
 * The connection form hook over a provider package's engine, with no module mock: the form is composed from the
 * engine's entry in the page's engine catalog by the real composer (src/lib/db/connection-form.ts), so what is held
 * here is what a browser runs. The planted engine (`withDialogFacts` in tests/helpers/package-catalog.ts) names, by the
 * very names Studio's form table binds for its own engines, a check, a Host hint, a Host identity, an import and a
 * paste reader, and Studio binds none of them for it (docs/providers/CONTRACT.md, clause M-32).
 */
import "../setup-dom";

import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act } from "@testing-library/react";
import { useConnectionForm } from "@/hooks/use-connection-form";
import { engineConnectionForm } from "@/lib/db-ui-config";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { type EditableEngine, withDialogFacts } from "../helpers/package-catalog";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";

const PACKAGE_ENGINE = "acmeform";
const CATALOG = plantedClientCatalog([PACKAGE_ENGINE], [], { [PACKAGE_ENGINE]: withDialogFacts }).client;
const UNBOUND_PASSWORD_CHECK =
  "This LibreDB Studio cannot run the check the provider package declares for the field password, so it does not send this connection.";

/** The two lists of the planted engine's dialog these tests add an entry to. */
type PlantedDialog = Record<string, unknown> & { options: unknown[]; shownWhen: unknown[] };

/**
 * The planted engine with a select of its own choices on `authMethod`, whose descriptor offers no None choice, and no
 * absent value, since no condition reads it.
 */
function withSignInChoices(engine: EditableEngine): void {
  withDialogFacts(engine);
  const { connection } = engine;
  const dialog = connection.dialog as PlantedDialog;
  connection.fields = [...(connection.fields as string[]), "authMethod"];
  connection.dialog = {
    ...dialog,
    options: [
      ...dialog.options,
      {
        field: "authMethod",
        choices: [
          { value: "password", label: "Password" },
          { value: "token", label: "Token" },
        ],
      },
    ],
  };
}
const SIGN_IN_CATALOG = plantedClientCatalog([PACKAGE_ENGINE], [], { [PACKAGE_ENGINE]: withSignInChoices }).client;

/** `withSignInChoices` with the Sign-in select drawn only while the SASL mechanism is the key file. */
function withConditionedSignIn(engine: EditableEngine): void {
  withSignInChoices(engine);
  const dialog = engine.connection.dialog as PlantedDialog;
  engine.connection.dialog = {
    ...dialog,
    shownWhen: [...dialog.shownWhen, { field: "authMethod", when: { field: "saslMechanism", equals: "keyfile" } }],
  };
}

/** The hook over the planted catalog, its probe and its save recorded. */
function renderForm(catalog = CATALOG) {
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
    { catalog },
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

  test("an https address raises SSL mode only to a mode the engine declares, and Test sends that mode", async () => {
    const { result, sent } = renderForm();
    act(() => result.current.setType(PACKAGE_ENGINE));
    expect(result.current.sslMode).toBe("disable");
    act(() => result.current.setHost("https://vault.acme.example:9443"));
    await act(async () => {
      await result.current.handleTestConnection();
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ host: "vault.acme.example", port: 9443, ssl: { mode: "verify-full" } });
    expect(engineConnectionForm(CATALOG, PACKAGE_ENGINE).tlsModes.some((mode) => mode === sent[0].ssl?.mode)).toBe(
      true,
    );

    act(() => result.current.settleHost());
    expect(result.current.sslMode).toBe("verify-full");
  });

  test("a select with no None choice starts at the engine's first declared choice, and Test sends that choice", async () => {
    const { result, sent } = renderForm(SIGN_IN_CATALOG);
    act(() => result.current.setType(PACKAGE_ENGINE));
    expect(result.current.fieldValues.authMethod).toBe("password");
    await act(async () => {
      await result.current.handleTestConnection();
    });
    expect(sent).toHaveLength(1);
    // The connection type names only Snowflake's sign-in values, so the sent record is read as data.
    const sentRecord: Record<string, unknown> = { ...sent[0] };
    expect(sentRecord.authMethod).toBe("password");
  });

  test("a select with no None choice hidden by its condition goes back to its start, not to an empty box", () => {
    const catalog = plantedClientCatalog([PACKAGE_ENGINE], [], { [PACKAGE_ENGINE]: withConditionedSignIn }).client;
    const { result } = renderForm(catalog);
    act(() => result.current.setType(PACKAGE_ENGINE));
    act(() => result.current.setFieldValue("saslMechanism", "keyfile"));
    act(() => result.current.setFieldValue("authMethod", "token"));
    expect(result.current.fieldValues.authMethod).toBe("token");
    act(() => result.current.setFieldValue("saslMechanism", "secret"));
    expect(result.current.fieldValues.authMethod).toBe("password");
  });

  test("a package engine's paste that names a reader is never read and its formats never named", () => {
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
