/**
 * The connection dialog's form composed from an engine's entry in the page's engine catalog (`connectionFormOf` in
 * src/lib/db/connection-form.ts): for every bundled engine it is the form Studio composes from the engine's declaration
 * (`CONNECTION_FORM`), each bound function the very same function; and a named function is bound only from the row
 * Studio's form function table holds for the engine at that slot (docs/providers/CONTRACT.md, clause M-32).
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import {
  CONNECTION_FORM,
  CONNECTION_FORM_FUNCTIONS,
  type ConnectionFormFunctions,
  type ConnectionFormSpec,
  composeServedForm,
  connectionFieldStarts,
  connectionFormOf,
  sslPanelOffered,
} from "@/lib/db/connection-form";
import { initialFieldValues } from "@/lib/db/connection-fields";
import { BUNDLED_CONNECTION_FORMS } from "@/lib/db/engine-catalog/connection-form.generated";
import { typeIdRow } from "@/lib/db/type-id";
import type { DatabaseType } from "@/lib/types";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import { withDialogFacts } from "../../../helpers/package-catalog";
import { plantedClientCatalog } from "../../../helpers/planted-client-catalog";

/**
 * `form` as JSON text: every function member left out (JSON drops a function) and every pattern as its text, for a deep
 * comparison of the data. A rule's check and the import's loader are said to be there or not.
 */
function dataOf(form: ConnectionFormSpec): unknown {
  return JSON.parse(
    JSON.stringify(form, (key, value: unknown) => {
      if (value instanceof RegExp) return String(value);
      if (key === "check" || key === "load") return typeof value === "function" ? "bound" : value;
      return value;
    }),
  );
}

/** Each function member of `form`, by where it sits. */
function functionsOf(form: ConnectionFormSpec): Record<string, unknown> {
  return {
    hostHint: form.hostHint,
    hostIdentity: form.hostIdentity,
    load: form.connectionImport?.load,
    ...Object.fromEntries(
      Object.entries(form.fieldRules ?? {}).map(([field, rule]) => [`check:${field}`, rule?.check]),
    ),
  };
}

/** The planted engine of `withDialogFacts`, as the browser's copy of a catalog serving it holds it. */
function plantedEngine(): ClientEngine {
  const engine = plantedClientCatalog(["acmeform"], [], { acmeform: withDialogFacts }).client.engines.find(
    ({ id }) => id === "acmeform",
  );
  if (engine === undefined) throw new Error("the planted catalog serves no acmeform");
  return engine;
}

describe("connectionFormOf", () => {
  test("every bundled engine's form from its catalog entry is its CONNECTION_FORM entry, each bound function the same function", () => {
    const engines = bundledClientCatalog().engines;
    expect(engines.map(({ id }) => id).sort()).toEqual(Object.keys(CONNECTION_FORM).sort());
    for (const engine of engines) {
      const bundled = typeIdRow(CONNECTION_FORM, engine.id);
      const served = connectionFormOf(engine);
      expect({ id: engine.id, form: dataOf(served) }).toEqual({ id: engine.id, form: dataOf(bundled) });
      expect({ id: engine.id, functions: functionsOf(served) }).toEqual({
        id: engine.id,
        functions: functionsOf(bundled),
      });
      for (const [slot, bound] of Object.entries(functionsOf(served))) {
        expect({ id: engine.id, slot, same: bound === functionsOf(bundled)[slot] }).toEqual({
          id: engine.id,
          slot,
          same: true,
        });
      }
      expect({ id: engine.id, tlsModes: bundled.tlsModes }).toEqual({
        id: engine.id,
        tlsModes: [...typeIdRow(BUNDLED_CONNECTION_FORMS, engine.id).tls.modes],
      });
      expect(Object.isFrozen(served)).toBe(true);
    }
  });

  test("an engine's form is composed once per engine object", () => {
    const [first, second] = [bundledClientCatalog(), bundledClientCatalog()].map(
      (catalog) => catalog.engines[0] as ClientEngine,
    );
    expect(connectionFormOf(first)).toBe(connectionFormOf(first));
    expect(connectionFormOf(second)).not.toBe(connectionFormOf(first));
    expect(connectionFormOf(second)).toEqual(connectionFormOf(first));
  });

  test("a package engine's form is its declared data, credential warnings and TLS modes included", () => {
    const form = connectionFormOf(plantedEngine());
    expect(form.label).toBe("Acme Form");
    expect(form.defaultHost).toBe("acme.example");
    expect(form.defaultPort).toBe("7443");
    expect(form.tlsModes).toEqual(["disable", "verify-full"]);
    expect(sslPanelOffered(form)).toBe(true);
    expect(form.hostAcceptsUri).toEqual(["https"]);
    expect(form.credentialWarnings).toEqual([
      { kind: "pair", user: "acmeadmin", password: "", message: "This is the Acme server's published default login." },
    ]);
    expect(form.connectionFields).toEqual([
      "host",
      "port",
      "user",
      "password",
      "privateKey",
      "saslMechanism",
      "database",
      "serviceName",
    ]);
    expect(form.fieldPlacement).toEqual({ serviceName: "advanced" });
    expect(form.showConnectionStringToggle).toBe(false);
  });

  test("a slot binds only from the row Studio's table holds for the engine, and a row's missing name is refused by name", () => {
    const engine = plantedEngine();
    const marker = randomUUID();
    const hint = (host: string) => `${marker} ${host}`;
    const identity = (host: string) => `${marker}:${host}`;
    const check = (value: string) => (value === marker ? marker : undefined);
    const load = CONNECTION_FORM_FUNCTIONS.importers.kubernetes?.importer;
    if (load === undefined) throw new Error("Studio's table holds no kubernetes importer");
    const withRow: ConnectionFormFunctions = {
      checks: { ...CONNECTION_FORM_FUNCTIONS.checks, ["acmeform" as DatabaseType]: { hostCheck: check } },
      hostHints: { ...CONNECTION_FORM_FUNCTIONS.hostHints, ["acmeform" as DatabaseType]: { hostHint: hint } },
      hostIdentities: {
        ...CONNECTION_FORM_FUNCTIONS.hostIdentities,
        ["acmeform" as DatabaseType]: { hostIdentity: identity },
      },
      importers: { ...CONNECTION_FORM_FUNCTIONS.importers, ["acmeform" as DatabaseType]: { importer: load } },
    };
    const bound = composeServedForm(engine, withRow);
    expect(bound.hostHint).toBe(hint);
    expect(bound.hostIdentity).toBe(identity);
    expect(bound.fieldRules?.password?.check).toBe(check);
    expect(bound.connectionImport).toEqual({ label: "Import Acme profile", load });

    const lacking: ConnectionFormFunctions = {
      ...withRow,
      hostHints: { ...CONNECTION_FORM_FUNCTIONS.hostHints, ["acmeform" as DatabaseType]: { otherHint: hint } },
    };
    expect(() => composeServedForm(engine, lacking)).toThrow(
      'acmeform names the function "hostHint", which Studio holds no function for.',
    );

    const unbound = composeServedForm(engine, CONNECTION_FORM_FUNCTIONS);
    expect(unbound.hostHint).toBeUndefined();
    expect(unbound.hostIdentity).toBeUndefined();
    expect(unbound.connectionImport).toBeUndefined();
    expect(unbound.fieldRules?.password?.check?.(marker)).toBe(
      "This LibreDB Studio cannot run the check the provider package declares for the field password, so it does not send this connection.",
    );
  });

  test("a field Studio's dialog does not draw is refused by name", () => {
    const engine = plantedEngine();
    const drawn = { ...engine, client: { ...engine.client, connection: { ...engine.client.connection } } };
    drawn.client.connection = {
      ...drawn.client.connection,
      fields: [...drawn.client.connection.fields, "agentReadRoots"],
    };
    expect(() => composeServedForm(drawn, CONNECTION_FORM_FUNCTIONS)).toThrow(
      "acmeform declares a connection form entry for agentReadRoots, which Studio's connection dialog does not draw.",
    );
  });
});

describe("sslPanelOffered", () => {
  test("the panel is offered unless the form says showSslPanel: false", () => {
    expect(sslPanelOffered({})).toBe(true);
    expect(sslPanelOffered({ showSslPanel: false })).toBe(false);
  });
});

describe("connectionFieldStarts", () => {
  test("a select with no None choice starts at its declared absent value, before its first choice", () => {
    expect(connectionFieldStarts(CONNECTION_FORM.snowflake)).toEqual({
      ...initialFieldValues(),
      authMethod: "keypair",
    });
    expect(
      connectionFieldStarts({
        connectionFields: ["authMethod"],
        fieldOptions: {
          authMethod: [
            { value: "password", label: "Password" },
            { value: "token", label: "Token" },
          ],
        },
        fieldDefaults: { authMethod: "token" },
      }).authMethod,
    ).toBe("token");
  });

  test("with no absent value it starts at the first declared choice", () => {
    const starts = connectionFieldStarts({
      connectionFields: ["host", "authMethod"],
      fieldOptions: {
        authMethod: [
          { value: "password", label: "Password" },
          { value: "token", label: "Token" },
        ],
      },
    });
    expect(starts).toEqual({ ...initialFieldValues(), authMethod: "password" });
  });

  test("a select offering None, a select the engine does not take and every other field start empty", () => {
    expect(connectionFieldStarts(connectionFormOf(plantedEngine()))).toEqual(initialFieldValues());
    expect(
      connectionFieldStarts({
        connectionFields: ["host"],
        fieldOptions: { authMethod: [{ value: "password", label: "Password" }] },
      }),
    ).toEqual(initialFieldValues());
    expect(Object.values(initialFieldValues()).every((value) => value === "")).toBe(true);
  });
});
