/**
 * The connection form hook over the three engines that declare for themselves a field core's vocabulary once named
 * (#3309): Snowflake's sign-in method, BigQuery's location and S3's region, each read from its bundled package's entry
 * in the published catalog by the real composer, with no module mock, so what is held here is what a browser runs. Each
 * field starts, loads, conditions the fields it shows, resets and saves by its engine's declared dialog, and a connection
 * the browser cached before the move loads into the form and saves back as it was cached. Every fabricated secret is
 * generated at run time.
 */
import "../setup-dom";

import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act } from "@testing-library/react";
import { useConnectionForm } from "@/hooks/use-connection-form";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { pemArmour } from "../helpers/pem-armour";

/** The hook over the published catalog, opened on `editConnection`, its probe and its save recorded. */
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
    { initialProps: { isOpen: true, target: editConnection } },
  );
  return { ...view, sent, saved };
}

/** Presses Save on `result`'s form and answers the record it saved, or undefined where the form refused it. */
async function save(view: ReturnType<typeof renderForm>): Promise<Record<string, unknown> | undefined> {
  await act(async () => {
    await view.result.current.handleConnect();
  });
  return view.saved.at(-1) as Record<string, unknown> | undefined;
}

/** A pasted PEM key's contents, its body generated, as the Private key box holds it. */
const pem = () => `${pemArmour("BEGIN")}\n${randomUUID()}\n${pemArmour("END")}\n`;

/** A Snowflake form for a new connection, filled but for its credential. */
function snowflakeForm() {
  const view = renderForm();
  act(() => view.result.current.setType("snowflake"));
  act(() => view.result.current.setHost("myorg-myaccount"));
  act(() => view.result.current.setUser("studio_svc"));
  act(() => view.result.current.setRole("STUDIO_RO"));
  return view;
}

describe("Snowflake's sign-in method, a select its package declares", () => {
  test("a new form starts at the key pair, its declared absent value, and a save writes it beside the key, the passphrase and the role byte for byte, and no token", async () => {
    const view = snowflakeForm();
    expect(view.result.current.declaredValues).toEqual({ authMethod: "keypair" });
    const key = pem();
    const passphrase = randomUUID();
    act(() => view.result.current.setPrivateKey(key));
    act(() => view.result.current.setPrivateKeyPassphrase(passphrase));
    // A value typed into the token box, which the key pair hides, is never saved with a key pair.
    act(() => view.result.current.setPassword(randomUUID()));
    const saved = await save(view);
    expect(saved).toMatchObject({
      authMethod: "keypair",
      privateKey: key,
      privateKeyPassphrase: passphrase,
      role: "STUDIO_RO",
    });
    expect(saved).not.toHaveProperty("password");
  });

  test("choosing the access token clears the key and the passphrase, and choosing the key pair again clears the token", async () => {
    const view = snowflakeForm();
    act(() => view.result.current.setPrivateKey(pem()));
    act(() => view.result.current.setPrivateKeyPassphrase(randomUUID()));
    act(() => view.result.current.setFieldValue("authMethod", "pat"));
    expect(view.result.current.privateKey).toBe("");
    expect(view.result.current.privateKeyPassphrase).toBe("");
    act(() => view.result.current.setPassword(randomUUID()));

    act(() => view.result.current.setFieldValue("authMethod", "keypair"));
    expect(view.result.current.password).toBe("");
    expect(view.result.current.declaredValues.authMethod).toBe("keypair");

    act(() => view.result.current.setFieldValue("authMethod", "pat"));
    const token = randomUUID();
    act(() => view.result.current.setPassword(token));
    const saved = await save(view);
    expect(saved).toMatchObject({ authMethod: "pat", password: token });
    expect(saved).not.toHaveProperty("privateKey");
    expect(saved).not.toHaveProperty("privateKeyPassphrase");
  });

  test("an edit loads the stored method, a connection without one shows the key pair, and another engine's save drops it", async () => {
    const token = randomUUID();
    const stored = {
      id: `conn-${randomUUID()}`,
      name: "Account",
      type: "snowflake",
      host: "myorg-myaccount",
      user: "studio_svc",
      authMethod: "pat",
      password: token,
      role: "STUDIO_RO",
      createdAt: new Date(),
    } as unknown as DatabaseConnection;
    const view = renderForm(stored);
    expect(view.result.current.declaredValues).toEqual({ authMethod: "pat" });
    expect(view.result.current.password).toBe(token);
    const { authMethod: _, ...bare } = stored as unknown as Record<string, unknown>;
    view.rerender({ isOpen: true, target: { ...bare, id: `conn-${randomUUID()}` } as unknown as DatabaseConnection });
    expect(view.result.current.declaredValues).toEqual({ authMethod: "keypair" });

    const switched = snowflakeForm();
    act(() => switched.result.current.setFieldValue("authMethod", "pat"));
    act(() => switched.result.current.setType("postgres"));
    act(() => switched.result.current.setHost("db.internal"));
    expect(await save(switched)).not.toHaveProperty("authMethod");
  });

  test("closing the dialog resets the method, and choosing Snowflake again starts it at the key pair", () => {
    const view = snowflakeForm();
    act(() => view.result.current.setFieldValue("authMethod", "pat"));
    view.rerender({ isOpen: false, target: null });
    view.rerender({ isOpen: true, target: null });
    expect(view.result.current.declaredValues).toEqual({});
    act(() => view.result.current.setType("snowflake"));
    expect(view.result.current.declaredValues).toEqual({ authMethod: "keypair" });
  });
});

describe("BigQuery's location and S3's region, text boxes their packages declare", () => {
  test("BigQuery's location is saved trimmed, and a box of spaces writes no key", async () => {
    const view = renderForm();
    act(() => view.result.current.setType("bigquery"));
    act(() => view.result.current.setDatabase("my-gcp-project"));
    act(() => view.result.current.setFieldValue("location", "  europe-west3 "));
    expect(await save(view)).toMatchObject({ location: "europe-west3" });

    const blank = renderForm();
    act(() => blank.result.current.setType("bigquery"));
    act(() => blank.result.current.setDatabase("my-gcp-project"));
    act(() => blank.result.current.setFieldValue("location", "   "));
    expect(await save(blank)).not.toHaveProperty("location");
  });

  /** An S3 form for a new connection with `region` typed into its Region box. */
  function s3Form(region: string) {
    const view = renderForm();
    act(() => view.result.current.setType("s3"));
    act(() => view.result.current.setHost("objects.internal"));
    act(() => view.result.current.setFieldValue("region", region));
    return view;
  }

  test.each([
    ["three spaces", "   "],
    ["a leading space", " eu-central-1"],
    ["a trailing newline from a paste", "eu-central-1\n"],
  ])("a Region of %s is refused by S3's format rule naming Region, and nothing is sent", async (_case, region) => {
    // A Region is saved unless it is empty, so its stray white space reaches the rule rather than the connection
    // signing for the provider's default region with no word.
    const view = s3Form(region);
    await act(async () => {
      await view.result.current.handleTestConnection();
    });
    expect(view.result.current.testResult).toEqual({
      tone: "error",
      message: "Region must be 1 to 64 letters, digits, hyphens or underscores, such as us-east-1. Nothing was sent.",
    });
    expect(await save(view)).toBeUndefined();
    expect(view.sent).toEqual([]);
  });

  test.each([
    ["a region name", "eu-central-1", { region: "eu-central-1" }],
    ["an empty Region, which writes no key", "", {}],
  ])("%s passes to the probe and the save", async (_case, region, written) => {
    const view = s3Form(region);
    const saved = await save(view);
    expect(view.sent).toHaveLength(1);
    expect(saved === undefined ? undefined : Object.hasOwn(saved, "region")).toBe(Object.hasOwn(written, "region"));
    expect(saved).toMatchObject(written);
  });
});

describe("a connection the browser cached before the three fields moved", () => {
  test.each([
    [
      "snowflake",
      {
        host: "myorg-myaccount",
        user: "studio_svc",
        authMethod: "pat",
        password: randomUUID(),
        warehouse: "STUDIO_WH",
        database: "SALES",
        schema: "PUBLIC",
        role: "STUDIO_RO",
      },
    ],
    ["bigquery", { database: "my-gcp-project", schema: "analytics", password: randomUUID(), location: "EU" }],
    [
      "s3",
      {
        host: "objects.internal",
        port: 9000,
        user: "AKIACORPUS",
        password: randomUUID(),
        database: "corpus",
        region: "eu-central-1",
      },
    ],
  ])(
    "a %s connection holding its field loads into the form with it and saves back as it was cached, a choice its engine declared since at its default",
    async (type, fields) => {
      const cached = {
        id: `conn-${randomUUID()}`,
        name: `Cached ${type}`,
        type,
        ...fields,
        // What the dialog wrote on every save before the move, beside the engine's fields.
        environment: "other",
        color: "#6b7280",
        createdAt: "2026-12-01T00:00:00.000Z",
      } as unknown as DatabaseConnection;
      const view = renderForm(cached);
      const [field] = ({ snowflake: ["authMethod"], bigquery: ["location"], s3: ["region"] } as const)[
        type as "snowflake" | "bigquery" | "s3"
      ];
      expect(view.result.current.declaredValues[field]).toBe((fields as unknown as Record<string, string>)[field]);
      const saved = await save(view);
      // Fields the S3 package gained later: the form writes the default it shows, which is what their absence means.
      const since = type === "s3" ? { sharingLinks: "refuse", writes: "refuse" } : {};
      expect(saved).toEqual({ ...(cached as unknown as Record<string, unknown>), ...since });
    },
  );
});
