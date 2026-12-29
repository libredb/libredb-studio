/**
 * The connection form hook over a provider package's engine, with no module mock: the form is composed from the
 * engine's entry in the page's engine catalog by the real composer (src/lib/db/connection-form.ts), so what is held
 * here is what a browser runs. The planted engine (`withDialogFacts` in tests/helpers/package-catalog.ts) names an
 * import and a paste reader, and Studio binds neither for it in the browser: its
 * import and its paste are read on Studio's server by the functions its package exports.
 */
import "../setup-dom";

import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act } from "@testing-library/react";
import { useConnectionForm } from "@/hooks/use-connection-form";
import { engineConnectionForm } from "@/lib/db-ui-config";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { type EditableEngine, plantedAgentCredential, withDialogFacts } from "../helpers/package-catalog";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";

const PACKAGE_ENGINE = "acmeform";
const CATALOG = plantedClientCatalog([PACKAGE_ENGINE], [], { [PACKAGE_ENGINE]: withDialogFacts }).client;

/** The two lists of the planted engine's dialog these tests add an entry to. */
type PlantedDialog = Record<string, unknown> & { options: unknown[]; shownWhen: unknown[] };

/**
 * The planted engine with a select it declares for itself, `authMethod`, which offers no None choice, and no absent
 * value, since no condition reads it.
 */
function withSignInChoices(engine: EditableEngine): void {
  withDialogFacts(engine);
  const { connection } = engine;
  const dialog = connection.dialog as PlantedDialog & { labels: unknown[] };
  connection.fields = [...(connection.fields as string[]), "authMethod"];
  connection.declaredFields = [
    ...(connection.declaredFields as unknown[]),
    {
      name: "authMethod",
      class: "public",
      cacheKey: true,
      fingerprint: false,
      agentIdentity: false,
      dialog: { control: { kind: "select", offerNone: false }, save: "always", icon: "key" },
    },
  ];
  connection.dialog = {
    ...dialog,
    labels: [...dialog.labels, { field: "authMethod", text: "Sign-in" }],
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
/**
 * The planted engine requiring Username and Password, its manifest declaring an agent credential pair and its register
 * row granting that pair, so the record grants the agent credential the seed load reads as a stand-in.
 */
const AGENT_PAIR = plantedAgentCredential("pair");
function withRequiredLogin(engine: EditableEngine): void {
  withDialogFacts(engine);
  AGENT_PAIR.edit(engine);
  engine.connection.fieldRules = ["user", "password"].map((field) => ({
    field,
    required: `Enter the ${field}. Nothing was sent.`,
  }));
}
const REQUIRED_LOGIN_CATALOG = plantedClientCatalog(
  [PACKAGE_ENGINE],
  [],
  { [PACKAGE_ENGINE]: withRequiredLogin },
  {},
  { [PACKAGE_ENGINE]: AGENT_PAIR.row },
).client;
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

/** The planted engine drawing Host and Port only while its SASL mechanism is the shared secret. */
function withConditionedAddress(engine: EditableEngine): void {
  withDialogFacts(engine);
  const dialog = engine.connection.dialog as PlantedDialog;
  engine.connection.dialog = {
    ...dialog,
    shownWhen: [
      ...dialog.shownWhen,
      { field: "host", when: { field: "saslMechanism", equals: "secret" } },
      { field: "port", when: { field: "saslMechanism", equals: "secret" } },
    ],
  };
  // The planted Host rule would refuse the blank host the hidden box leaves; a hidden field is checked by no rule.
  delete engine.connection.fieldRules;
}

/** The hook over the planted catalog, editing `editConnection` where one is given, its probe and its save recorded. */
function renderForm(catalog = CATALOG, editConnection: DatabaseConnection | null = null) {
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
        editConnection,
        onTestConnection,
      }),
    { catalog },
  );
  return { ...view, sent, saved, onTestConnection };
}

describe("a provider package's engine in the connection form hook", () => {
  test("a package engine's import is read on the server", () => {
    const form = engineConnectionForm(CATALOG, PACKAGE_ENGINE);
    expect(form.connectionImport).toEqual({ label: "Import Acme profile", runs: "server" });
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
    expect(result.current.declaredValues.authMethod).toBe("password");
    await act(async () => {
      await result.current.handleTestConnection();
    });
    expect(sent).toHaveLength(1);
    // A field the engine declares for itself is no member of the connection type, so the sent record is read as data.
    const sentRecord: Record<string, unknown> = { ...sent[0] };
    expect(sentRecord.authMethod).toBe("password");
  });

  test("a select with no None choice hidden by its condition goes back to its start, not to an empty box", () => {
    const catalog = plantedClientCatalog([PACKAGE_ENGINE], [], { [PACKAGE_ENGINE]: withConditionedSignIn }).client;
    const { result } = renderForm(catalog);
    act(() => result.current.setType(PACKAGE_ENGINE));
    act(() => result.current.setFieldValue("saslMechanism", "keyfile"));
    act(() => result.current.setFieldValue("authMethod", "token"));
    expect(result.current.declaredValues.authMethod).toBe("token");
    act(() => result.current.setFieldValue("saslMechanism", "secret"));
    expect(result.current.declaredValues.authMethod).toBe("password");
  });

  test("a stored Host and Port a condition now hides are neither sent nor saved after the controlling select switches", async () => {
    const catalog = plantedClientCatalog([PACKAGE_ENGINE], [], { [PACKAGE_ENGINE]: withConditionedAddress }).client;
    const editTarget = {
      id: `conn-${randomUUID()}`,
      name: "Acme",
      type: PACKAGE_ENGINE,
      host: "stored.acme.example",
      port: 7443,
      saslMechanism: "secret",
      createdAt: new Date(0),
    } as unknown as DatabaseConnection;
    const { result, sent, saved } = renderForm(catalog, editTarget);
    expect(result.current.type).toBe(PACKAGE_ENGINE);
    act(() => result.current.setFieldValue("saslMechanism", "keyfile"));
    await act(async () => {
      await result.current.handleTestConnection();
    });
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(sent).toHaveLength(2);
    expect(saved).toHaveLength(1);
    for (const record of [...sent, ...saved]) {
      const fields: Record<string, unknown> = { ...record };
      expect(fields.saslMechanism).toBe("keyfile");
      expect(Object.hasOwn(fields, "host")).toBe(false);
      expect(Object.hasOwn(fields, "port")).toBe(false);
    }
  });

  // A pin, green before and after the seed load's stand-in: the dialog's evaluator is handed no stand-in, since Save
  // needs Test Connection and both dial as the connection's own login, never as the agent.
  test("an agent credential the edit target carries does not meet a required field: Save and Test Connection test the connection's own login", async () => {
    const editTarget = {
      id: `conn-${randomUUID()}`,
      name: "Acme",
      type: PACKAGE_ENGINE,
      host: "acme.example",
      port: 7443,
      user: "",
      password: "",
      agentUser: `agent-${randomUUID()}`,
      agentPassword: randomUUID(),
      createdAt: new Date(0),
    } as unknown as DatabaseConnection;
    const { result, saved, onTestConnection } = renderForm(REQUIRED_LOGIN_CATALOG, editTarget);
    expect(result.current.type).toBe(PACKAGE_ENGINE);
    const refused = { tone: "error", message: "Enter the user. Nothing was sent." } as const;
    await act(async () => {
      await result.current.handleTestConnection();
    });
    expect(result.current.testResult).toEqual(refused);
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(result.current.testResult).toEqual(refused);
    expect(onTestConnection).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  test("a package engine's paste that names a reader is never read in the browser but sent to the server, and its formats are named", async () => {
    const asked: [string, string][] = [];
    const { result } = renderHook(
      () =>
        useConnectionForm({
          isOpen: true,
          onClose: () => {},
          onConnect: () => {},
          onReadConnectionPaste: async (type, text) => {
            asked.push([type, text]);
            return { outcome: "unclaimed" };
          },
        }),
      { catalog: CATALOG },
    );
    act(() => result.current.setPasteInput("acmeform://acme.example:7443/main"));
    await act(async () => {
      await result.current.handlePasteConnectionString();
    });
    expect(asked).toEqual([[PACKAGE_ENGINE, "acmeform://acme.example:7443/main"]]);
    // The reader answered that it does not read the text, and no other row claims it.
    expect(result.current.type).toBeNull();
    expect(result.current.testResult?.tone).toBe("error");
    expect(result.current.testResult?.message).toStartWith("Could not parse connection string. Supported formats: ");
    expect(result.current.pasteFormats.split(", ")).toContain("acmeform://");
  });
});

describe("a provider package's engine whose Host box takes an address", () => {
  /** The refusal of an address that carries a user before its host, which the Host box takes no credential in. */
  async function refusalOf(text: string): Promise<string> {
    const { result } = renderForm();
    act(() => result.current.setType(PACKAGE_ENGINE));
    act(() => result.current.setHost(text, "insertFromPaste"));
    const sentence = result.current.hostError;
    if (sentence === undefined) throw new Error(`the Host box took ${text}`);
    return sentence;
  }

  test("a pasted address replaces what the Host box holds and fills Host and Port, and a bare host is left to the box", () => {
    const { result } = renderForm();
    act(() => result.current.setType(PACKAGE_ENGINE));
    expect(result.current.host).toBe("acme.example");
    let taken = false;
    act(() => {
      taken = result.current.takeHostAddress("https://vault.acme.example:9443");
    });
    expect(taken).toBe(true);
    expect([result.current.host, result.current.port, result.current.sslMode]).toEqual([
      "vault.acme.example",
      "9443",
      "verify-full",
    ]);
    act(() => {
      taken = result.current.takeHostAddress("vault2.acme.example");
    });
    expect(taken).toBe(false);
    expect(result.current.host).toBe("vault.acme.example");
  });

  test("a pasted address the box refuses shows its refusal under the box and fills nothing", () => {
    const { result } = renderForm();
    act(() => result.current.setType(PACKAGE_ENGINE));
    act(() => result.current.setHost("https://reader@vault.acme.example:9443", "insertFromPaste"));
    expect(result.current.hostError).toBeString();
    expect(result.current.testResult).toEqual({ tone: "error", message: result.current.hostError as string });
    expect(result.current.port).toBe("7443");
  });

  test("Test Connection refuses a typed address the box refuses, in the same sentence, and sends nothing", async () => {
    const sentence = await refusalOf("https://reader@vault.acme.example:9443");
    const { result, sent } = renderForm();
    act(() => result.current.setType(PACKAGE_ENGINE));
    act(() => result.current.setHost("https://reader@vault.acme.example:9443"));
    expect(result.current.hostError).toBeUndefined();
    await act(async () => {
      await result.current.handleTestConnection();
    });
    expect(sent).toEqual([]);
    expect([result.current.hostError, result.current.testResult?.message]).toEqual([sentence, sentence]);
  });
});

describe("a provider package's engine whose paste is read on Studio's server", () => {
  /** The planted engine offering the connection string mode beside its fields, as MongoDB's package does. */
  const URI_MODE_CATALOG = plantedClientCatalog([PACKAGE_ENGINE], [], {
    [PACKAGE_ENGINE]: (engine) => {
      withDialogFacts(engine);
      (engine.connection.connectionString as Record<string, unknown>).dialogOffersUri = true;
    },
  }).client;

  /** The hook over `catalog`, its pasted text answered by `answer`, after `text` is pasted. */
  async function pasted(answer: () => Promise<unknown>, catalog = CATALOG) {
    const { result } = renderHook(
      () =>
        useConnectionForm({
          isOpen: true,
          onClose: () => {},
          onConnect: () => {},
          onReadConnectionPaste: answer as never,
        }),
      { catalog },
    );
    act(() => result.current.setPasteInput("acmeform://acme.example:7443/main"));
    await act(async () => {
      await result.current.handlePasteConnectionString();
    });
    return result;
  }

  test("a reading with a connection string, on an engine that offers that mode, switches the form to it", async () => {
    const connectionString = `acmeform://${randomUUID()}.acme.example:7443/main`;
    const result = await pasted(
      async () => ({ outcome: "read", fields: { host: "acme.example", connectionString }, notices: [], cautions: [] }),
      URI_MODE_CATALOG,
    );
    expect([result.current.connectionMode, result.current.connectionString]).toEqual([
      "connectionString",
      connectionString,
    ]);
    expect(result.current.testResult?.tone).toBe("success");
  });

  test("a reading with cautions fills its fields and shows the cautions and its notice as a warning", async () => {
    const caution = `The ${randomUUID()} option was not applied.`;
    const result = await pasted(async () => ({
      outcome: "read",
      fields: { host: "vault.acme.example" },
      notices: ["Review the vault."],
      cautions: [caution],
    }));
    expect(result.current.host).toBe("vault.acme.example");
    expect(result.current.testResult).toEqual({ tone: "warning", message: `${caution} Review the vault.` });
  });

  test("an answer of no shape the route answers reads as the reader's failure", async () => {
    for (const answer of [{ outcome: "read", fields: 7, notices: [], cautions: [] }, { outcome: "later" }, null]) {
      // oxlint-disable-next-line no-await-in-loop -- one form at a time, each on a fresh hook.
      const result = await pasted(async () => answer);
      expect({ answer, result: result.current.testResult }).toEqual({
        answer,
        result: { tone: "error", message: "The pasted connection string could not be read." },
      });
      expect(result.current.type).toBeNull();
    }
  });

  test("a server read that rejects shows the network error and fills nothing", async () => {
    const result = await pasted(() => Promise.reject(new Error("offline")));
    expect(result.current.testResult).toEqual({ tone: "error", message: "Network error - could not reach server" });
    expect(result.current.type).toBeNull();
  });
});
