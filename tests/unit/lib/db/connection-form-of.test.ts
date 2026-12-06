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
  connectionFieldLabel,
  connectionFieldStarts,
  connectionFormOf,
  declaredFieldStarts,
  sslPanelOffered,
} from "@/lib/db/connection-form";
import { initialFieldValues } from "@/lib/db/connection-fields";
import { BUNDLED_CONNECTION_FORMS } from "@/lib/db/engine-catalog/connection-form.generated";
import { typeIdRow } from "@/lib/db/type-id";
import type { LegacyRowOf } from "../../../helpers/legacy-rows";
import type { DatabaseType } from "@/lib/types";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";
import { censusOf } from "../../../helpers/engine-census";
import { withDialogFacts } from "../../../helpers/package-catalog";
import { legacyEngineIds } from "../../../helpers/shipped-engines";
import { plantedClientCatalog, publishedClientCatalog } from "../../../helpers/planted-client-catalog";
import {
  DECLARED_FIELD_NAMES,
  DECLARING_ENGINE,
  declaredFieldsCatalog,
  PHRASE_REQUIRED,
} from "../../../helpers/planted-declared-fields";

/**
 * `form` as JSON text: every function member left out (JSON drops a function) and every pattern as its text, for a deep
 * comparison of the data. A rule's check is said to be there or not.
 */
function dataOf(form: ConnectionFormSpec): unknown {
  return JSON.parse(
    JSON.stringify(form, (key, value: unknown) => {
      if (value instanceof RegExp) return String(value);
      if (key === "check") return typeof value === "function" ? "bound" : value;
      return value;
    }),
  );
}

/** Each function member of `form`, by where it sits. */
function functionsOf(form: ConnectionFormSpec): Record<string, unknown> {
  return {
    hostHint: form.hostHint,
    hostIdentity: form.hostIdentity,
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
      const bundled = typeIdRow(CONNECTION_FORM, engine.id) as LegacyRowOf<typeof CONNECTION_FORM>;
      const served = connectionFormOf(engine);
      // The static entry holds no descriptor and no class of a field the engine declares for itself, since it reaches
      // the browser with no grant; the served form carries both (the case below).
      const servedData = Object.fromEntries(
        Object.entries(dataOf(served) as Record<string, unknown>).filter(
          ([key]) => key !== "declaredFields" && key !== "fieldClasses" && key !== "operatorOnlyFields",
        ),
      );
      expect<unknown>({ id: engine.id, form: servedData }).toEqual({ id: engine.id, form: dataOf(bundled) });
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
        tlsModes: [
          ...(typeIdRow(BUNDLED_CONNECTION_FORMS, engine.id) as LegacyRowOf<typeof BUNDLED_CONNECTION_FORMS>).tls.modes,
        ],
      });
      expect(Object.isFrozen(served)).toBe(true);
    }
  });

  test("an engine's form is composed once per engine object", () => {
    // Two parses of the published catalog, every engine being a package's since LibreDB's move (#3182).
    const [first, second] = [publishedClientCatalog(), publishedClientCatalog()].map(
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
    const withRow: ConnectionFormFunctions = {
      checks: { ...CONNECTION_FORM_FUNCTIONS.checks, ["acmeform" as DatabaseType]: { hostCheck: check } },
      hostHints: { ...CONNECTION_FORM_FUNCTIONS.hostHints, ["acmeform" as DatabaseType]: { hostHint: hint } },
      hostIdentities: {
        ...CONNECTION_FORM_FUNCTIONS.hostIdentities,
        ["acmeform" as DatabaseType]: { hostIdentity: identity },
      },
      importers: CONNECTION_FORM_FUNCTIONS.importers,
    };
    const bound = composeServedForm(engine, withRow);
    expect(bound.hostHint).toBe(hint);
    expect(bound.hostIdentity).toBe(identity);
    expect(bound.fieldRules?.password?.check).toBe(check);
    // Studio holds no importer, so even beside rows of every other slot the import is read on the server.
    expect(bound.connectionImport).toEqual({ label: "Import Acme profile", runs: "server" });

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
    // A package engine's import holds no row of Studio's table, so it is read on the server by its package's importer.
    expect(unbound.connectionImport).toEqual({ label: "Import Acme profile", runs: "server" });
    expect(unbound.fieldRules?.password?.check?.(marker)).toBe(
      "This LibreDB Studio cannot run the check the provider package declares for the field password, so it does not send this connection.",
    );
  });

  test("the Host row's port label is an engine's own only where its form declares one, and the shared Port everywhere else", () => {
    const marker = randomUUID();
    const planted = plantedClientCatalog(["acmeport", "acmeform"], [], {
      acmeport: (engine) => {
        withDialogFacts(engine);
        const dialog = (engine.connection as { dialog: { labels: { field: string; text: string }[] } }).dialog;
        dialog.labels.push({ field: "port", text: `Admin port ${marker}` });
        // A paste claim is one package's: acmeform claims `acmeform://`, so this engine claims its own prefix.
        const paste = (engine.connection as { connectionString: { paste: { formats: string[]; claims: string[] } } })
          .connectionString.paste;
        paste.formats = ["acmeport://"];
        paste.claims = ["acmeport://"];
      },
      acmeform: withDialogFacts,
    }).client.engines.filter(({ id }) => id.startsWith("acme"));
    const published = publishedClientCatalog().engines;
    // The label each engine's catalog entry declares for `port`, read from the data rather than the composed form.
    const declared = (engine: ClientEngine) =>
      engine.client.connection.form.dialog.labels.find(({ field }) => field === "port")?.text;

    expect(planted.map((engine) => [engine.id, declared(engine)])).toEqual([
      ["acmeport", `Admin port ${marker}`],
      ["acmeform", undefined],
    ]);
    // Neither vacuous nor universal over the published catalog: some engines declare a port label, most do not.
    const labelled = published.filter((engine) => declared(engine) !== undefined);
    expect(labelled.length).toBeGreaterThan(0);
    expect(labelled.length).toBeLessThan(published.length / 2);
    for (const engine of [...published, ...planted]) {
      expect([engine.id, connectionFieldLabel(connectionFormOf(engine), "port", "Port")]).toEqual([
        engine.id,
        declared(engine) ?? "Port",
      ]);
    }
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

describe("a field an engine declares for itself", () => {
  /** The planted declaring engine, as the browser's copy of its catalog holds it. */
  function declaringEngine(): ClientEngine {
    const engine = declaredFieldsCatalog().engines.find(({ id }) => id === DECLARING_ENGINE);
    if (engine === undefined) throw new Error(`the planted catalog serves no ${DECLARING_ENGINE}`);
    return engine;
  }

  test("a package engine's declared field is composed with its declared control, save rule, label and icon, and masked exactly where its granted class is secret", () => {
    const form = connectionFormOf(declaringEngine());
    expect(form.connectionFields).toEqual(["host", "port", "user", "password", "database", ...DECLARED_FIELD_NAMES]);
    expect(Object.keys(form.declaredFields ?? {})).toEqual([...DECLARED_FIELD_NAMES]);
    expect(form.declaredFields).toEqual({
      tenantRegion: {
        slot: "body",
        save: "always",
        label: "Region",
        placeholder: "",
        icon: "globe",
        control: { kind: "select", offerNone: false },
      },
      // Secret, granted or not: a masked box whatever its declared typing.
      tenantPhrase: {
        slot: "body",
        save: "nonEmpty",
        label: "Tenant phrase",
        placeholder: "",
        icon: "key",
        control: { kind: "text", typing: "secret", monospace: true },
      },
      routeMap: {
        slot: "body",
        save: "nonEmpty",
        label: "Route map",
        placeholder: "",
        control: { kind: "textarea", rows: 7 },
      },
      // Granted public: drawn with its declared typing.
      viewNote: {
        slot: "body",
        save: "trimmed",
        label: "View note",
        placeholder: "",
        control: { kind: "text", typing: "free" },
      },
      // Declared identity, never granted: stored as secret, so masked.
      planNote: {
        slot: "body",
        save: "typed",
        label: "Plan note",
        placeholder: "",
        control: { kind: "text", typing: "secret" },
      },
    });
    expect(form.fieldClasses).toEqual({
      tenantRegion: "identity",
      tenantPhrase: "secret",
      routeMap: "public",
      viewNote: "public",
      planNote: "secret",
    });
    // The dialog entries naming a declared field are read as a core field's are.
    expect(form.fieldLabels).toMatchObject({ tenantRegion: "Region", routeMap: "Route map" });
    expect(form.fieldHints).toEqual({ routeMap: "One route per line." });
    expect(form.fieldPlaceholders).toEqual({ viewNote: "a note for this view" });
    expect(form.fieldOptions?.tenantRegion).toEqual([
      { value: "eu", label: "Europe" },
      { value: "us", label: "United States" },
    ]);
    expect(form.fieldShownWhen).toEqual({ routeMap: { field: "tenantRegion", equals: "eu" } });
    expect(form.fieldDefaults).toEqual({ tenantRegion: "eu" });
    expect(form.fieldRules?.tenantPhrase?.required).toBe(PHRASE_REQUIRED);
    expect(Object.isFrozen(form.declaredFields)).toBe(true);
    // A new form starts a select that offers no None at its declared absent value, every other declared field empty.
    expect(declaredFieldStarts(form)).toEqual({
      tenantRegion: "eu",
      tenantPhrase: "",
      routeMap: "",
      viewNote: "",
      planNote: "",
    });
  });

  test("a shipped engine's composed form declares exactly the fields its declaration declares, each at its granted class", () => {
    // Each legacy engine's census states the fields its declaration declares for itself; the form holds the ones the
    // dialog draws, each with its control and its granted class.
    const legacy = new Set<string>(legacyEngineIds());
    const own = (id: string) => {
      const drawn = legacy.has(id) ? censusOf(id).declaredFields.filter(({ control }) => control !== null) : [];
      if (drawn.length === 0) return undefined;
      return {
        classes: Object.fromEntries(drawn.map(({ field, class: fieldClass }) => [field, fieldClass])),
        controls: Object.fromEntries(drawn.map(({ field, control }) => [field, control])),
      };
    };
    for (const engine of bundledClientCatalog().engines) {
      const form = connectionFormOf(engine);
      const expected = own(engine.id);
      if (expected === undefined) {
        expect([engine.id, form.declaredFields, form.fieldClasses]).toEqual([engine.id, undefined, undefined]);
        continue;
      }
      expect<unknown>([engine.id, form.fieldClasses]).toEqual([engine.id, expected.classes]);
      const controls = Object.fromEntries(
        Object.entries(form.declaredFields ?? {}).map(([name, descriptor]) => [name, descriptor.control.kind]),
      );
      expect<unknown>([engine.id, controls]).toEqual([engine.id, expected.controls]);
    }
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
    expect(
      connectionFieldStarts({
        connectionFields: ["host", "authMethod"],
        fieldOptions: {
          authMethod: [
            { value: "keypair", label: "Key pair" },
            { value: "pat", label: "Access token" },
          ],
        },
        fieldDefaults: { authMethod: "keypair" },
      }),
    ).toEqual({ ...initialFieldValues(), authMethod: "keypair" });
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
