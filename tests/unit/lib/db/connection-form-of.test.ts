/**
 * The connection dialog's form composed from an engine's entry in the page's engine catalog (`connectionFormOf` in
 * src/lib/db/connection-form.ts): a package engine's form is its declared data, and a function it names binds nothing,
 * since no package function runs in a browser.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ClientEngine } from "@/lib/catalog/client-catalog";
import {
  composeServedForm,
  connectionFieldLabel,
  connectionFormOf,
  declaredFieldStarts,
  sslPanelOffered,
} from "@/lib/db/connection-form";
import { composeFormEntry } from "@/lib/db/connection-compose";
import { connectionFormLayout } from "@/lib/db/connection-field-layout";
import { connectionFieldRefusal } from "@/lib/db/connection-field-rules";
import { initialFieldValues } from "@/lib/db/connection-fields";
import { withDeclaredFields, withDialogFacts, withOperatorOnlyFields } from "../../../helpers/package-catalog";
import { plantedClientCatalog, publishedClientCatalog } from "../../../helpers/planted-client-catalog";
import { DATABASE_SERVER_LEVEL, SCHEMA_MODEL, SERVER_LEVEL_ROW } from "../../../helpers/server-level-package";
import {
  DECLARED_FIELD_NAMES,
  DECLARING_ENGINE,
  declaredFieldsCatalog,
  PHRASE_REQUIRED,
} from "../../../helpers/planted-declared-fields";

/** The planted engine of `withDialogFacts`, as the browser's copy of a catalog serving it holds it. */
function plantedEngine(): ClientEngine {
  const engine = plantedClientCatalog(["acmeform"], [], { acmeform: withDialogFacts }).client.engines.find(
    ({ id }) => id === "acmeform",
  );
  if (engine === undefined) throw new Error("the planted catalog serves no acmeform");
  return engine;
}

describe("connectionFormOf", () => {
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
    // The field it declares behind Advanced is composed as the accordion's compact box, masked, since no register row
    // grants it a class other than secret.
    expect(form.fieldClasses?.serviceName).toBe("secret");
    expect(form.declaredFields?.serviceName?.control).toEqual({ kind: "text", typing: "secret", compact: true });
    expect(form.showConnectionStringToggle).toBe(false);
  });

  test("an engine that leaves its defaults out fills in an empty default port and no default host", () => {
    const formOf = (edit: (connection: Record<string, unknown>) => void) => {
      const engine = plantedClientCatalog(["acmeform"], [], {
        acmeform: (planted) => {
          withDialogFacts(planted);
          edit(planted.connection as Record<string, unknown>);
        },
      }).client.engines.find(({ id }) => id === "acmeform");
      if (engine === undefined) throw new Error("the planted catalog serves no acmeform");
      return connectionFormOf(engine);
    };

    // An engine whose dialog fills in nothing leaves the record out (#3253).
    const left = formOf((connection) => delete connection.defaults);
    expect(left.defaultPort).toBe("");
    expect(Object.hasOwn(left, "defaultHost")).toBe(false);
    // The control: a port stated alone fills in the port and no host.
    const ported = formOf((connection) => (connection.defaults = { port: 7443 }));
    expect(ported.defaultPort).toBe("7443");
    expect(Object.hasOwn(ported, "defaultHost")).toBe(false);
  });

  test("a package engine's named import binds nothing in the browser: its form offers the import, read on the server", () => {
    const engine = plantedEngine();
    expect(engine.client.connection.form.import?.importer).toBe("importer");

    const unbound = composeServedForm(engine);
    expect(unbound.connectionImport).toEqual({ label: "Import Acme profile", runs: "server" });
  });

  test("an engine whose form states no field condition and no import draws every field and offers no import", () => {
    const drawn = (leaveOut: boolean) => {
      const engine = plantedClientCatalog(["acmeform"], [], {
        acmeform: (planted) => {
          withDialogFacts(planted);
          if (!leaveOut) return;
          // An engine whose dialog draws every field and offers no import leaves both members out (#3247); with no
          // condition nothing reads the select's absent value, so it goes too (#3252).
          delete (planted.connection.dialog as Record<string, unknown>).shownWhen;
          delete (planted.connection.dialog as Record<string, unknown>).absentValues;
          delete planted.connection.import;
        },
      }).client.engines.find(({ id }) => id === "acmeform");
      if (engine === undefined) throw new Error("the planted catalog serves no acmeform");
      const form = composeServedForm(engine);
      const fields = connectionFormLayout(form, {}).body.flatMap((slot): readonly string[] => {
        if (slot.kind === "field") return [slot.field];
        return slot.kind === "group" ? slot.fields : [];
      });
      return { form, fields };
    };

    const { form, fields } = drawn(true);
    expect([Object.hasOwn(form, "fieldShownWhen"), Object.hasOwn(form, "connectionImport")]).toEqual([false, false]);
    expect(fields).toContain("password");
    expect(fields).toContain("privateKey");
    // The control: the same engine stating its conditions hides the key file under the absent value's choice.
    const stated = drawn(false);
    expect(stated.form.connectionImport).toEqual({ label: "Import Acme profile", runs: "server" });
    expect(stated.fields).toContain("password");
    expect(stated.fields).not.toContain("privateKey");
  });

  test("a form whose dialog states no list draws Studio's own word, no hint, its own example, and takes a host alone", () => {
    const engine = plantedClientCatalog(["acmebare"], [], {
      acmebare: (planted) => {
        withDialogFacts(planted);
        // Fields that need neither a declaration nor choices, so each of the dialog's lists has nothing to state and the
        // dialog is left out whole (#3252), with the Host URI schemes and the engine's own fields.
        planted.connection.fields = ["host", "port", "user", "password", "database"];
        delete planted.connection.declaredFields;
        delete planted.connection.hostUriSchemes;
        delete planted.connection.dialog;
        delete planted.connection.fieldRules;
        delete planted.connection.credentialWarnings;
      },
    }).client.engines.find(({ id }) => id === "acmebare");
    if (engine === undefined) throw new Error("the planted catalog serves no acmebare");

    const form = connectionFormOf(engine);
    expect(
      ["fieldLabels", "fieldHints", "fieldPlaceholders", "declaredFields", "fieldOptions", "hostAcceptsUri"].filter(
        (member) => Object.hasOwn(form, member),
      ),
    ).toEqual([]);
    expect(connectionFieldLabel(form, "database", "Database")).toBe("Database");
    expect(form.connectionFields).toEqual(["host", "port", "user", "password", "database"]);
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
      composeFormEntry(engine.client.connection.form).dialog.labels.find(({ field }) => field === "port")?.text;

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
    expect(() => composeServedForm(drawn)).toThrow(
      "acmeform declares a connection form entry for agentReadRoots, which Studio's connection dialog does not draw.",
    );
  });

  test("Host and Port a condition hides leave the address row: the row and its Port box are drawn only while each is shown", () => {
    const engine = plantedClientCatalog(["acmeform"], [], {
      acmeform: (planted) => {
        withDialogFacts(planted);
        const dialog = planted.connection.dialog as { shownWhen: unknown[] };
        dialog.shownWhen = [
          ...dialog.shownWhen,
          { field: "host", when: { field: "saslMechanism", equals: "secret" } },
          { field: "port", when: { field: "saslMechanism", equals: "secret" } },
        ];
      },
    }).client.engines.find(({ id }) => id === "acmeform");
    if (engine === undefined) throw new Error("the planted catalog serves no acmeform");
    const form = composeServedForm(engine);
    const hidden = connectionFormLayout(form, { saslMechanism: "keyfile" });
    expect(hidden.body.some((slot) => slot.kind === "address")).toBe(false);
    expect(hidden.takesPort).toBe(false);
    const shown = connectionFormLayout(form, { saslMechanism: "secret" });
    expect(shown.body.filter((slot) => slot.kind === "address")).toHaveLength(1);
    expect(shown.takesPort).toBe(true);
    // The absent value reads as the condition's value, so a new form draws the address row.
    expect(connectionFormLayout(form, {}).body.some((slot) => slot.kind === "address")).toBe(true);
    // The control: the same engine with no condition on its address draws it under either mechanism.
    const unconditioned = composeServedForm(plantedEngine());
    expect(connectionFormLayout(unconditioned, { saslMechanism: "keyfile" }).body[0]).toEqual({ kind: "address" });
    expect(connectionFormLayout(unconditioned, { saslMechanism: "keyfile" }).takesPort).toBe(true);
  });

  test("a dialog that leaves its order out draws the fields in the engine's own order", () => {
    // The member left out is the dialog's only spelling of keeping the engine's own order (#3252).
    const drawnUnder = (order: readonly string[] | undefined) => {
      const engine = plantedClientCatalog(["acmeform"], [], {
        acmeform: (planted) => {
          withDialogFacts(planted);
          const dialog = planted.connection.dialog as { order?: readonly string[] };
          if (order === undefined) delete dialog.order;
          else dialog.order = order;
        },
      }).client.engines.find(({ id }) => id === "acmeform");
      if (engine === undefined) throw new Error("the planted catalog serves no acmeform");
      const form = composeServedForm(engine);
      return { form, body: connectionFormLayout(form, {}).body };
    };
    const ownOrder = drawnUnder(undefined);
    expect(Object.hasOwn(ownOrder.form, "dialogOrder")).toBe(false);
    // The fields in the order the engine lists them, which an order naming that list draws the same.
    expect(drawnUnder(ownOrder.form.connectionFields).body).toEqual(ownOrder.body);
    // The control: an order that names a field draws it first, so the order left out did not draw the same by chance.
    expect(drawnUnder(["saslMechanism"]).body).not.toEqual(ownOrder.body);
    const first = drawnUnder(["saslMechanism"]);
    const [head] = first.body;
    // Drawn alone, with the descriptor its form composed.
    expect(
      head?.kind === "field" && [head.field, head.descriptor === first.form.declaredFields?.saslMechanism],
    ).toEqual(["saslMechanism", true]);
  });

  test("a form that leaves its field rules and credential warnings out checks no field and warns about none, and a rule that leaves its required sentence or format out passes a blank field and any text", () => {
    // Each member left out, the declaration's only spelling of a dialog that checks nothing, warns about nothing, takes a
    // blank field or takes any text (#3252).
    const formUnder = (edit: (connection: Record<string, unknown>) => void) => {
      const engine = plantedClientCatalog(["acmeform"], [], {
        acmeform: (planted) => {
          withDialogFacts(planted);
          edit(planted.connection as unknown as Record<string, unknown>);
        },
      }).client.engines.find(({ id }) => id === "acmeform");
      if (engine === undefined) throw new Error("the planted catalog serves no acmeform");
      return composeServedForm(engine);
    };

    const unguarded = formUnder((connection) => {
      delete connection.fieldRules;
      delete connection.credentialWarnings;
    });
    expect([Object.hasOwn(unguarded, "fieldRules"), Object.hasOwn(unguarded, "credentialWarnings")]).toEqual([
      false,
      false,
    ]);
    expect(connectionFieldRefusal(unguarded, { host: "", user: "u" })).toBeUndefined();

    // A rule that states only a length range: no required sentence and no format, so a blank field and any text pass.
    const ranged = formUnder((connection) => {
      connection.fieldRules = [
        { field: "host", charRange: { min: 1, max: 253, sentence: "The host is at most 253 characters." } },
      ];
    });
    const rule = ranged.fieldRules?.host;
    expect([Object.hasOwn(rule ?? {}, "required"), Object.hasOwn(rule ?? {}, "format")]).toEqual([false, false]);
    expect(rule?.charRange).toEqual({ min: 1, max: 253, sentence: "The host is at most 253 characters." });
    expect(connectionFieldRefusal(ranged, { host: "" })).toBeUndefined();
    expect(connectionFieldRefusal(ranged, { host: "Not A Host Name!" })).toBeUndefined();

    // The control: the engine's own rules and warnings, stated, check its host and warn about its default login.
    const stated = formUnder(() => undefined);
    expect(stated.fieldRules?.host?.required).toBe("Enter the Acme host. Nothing was sent.");
    expect(stated.credentialWarnings).toHaveLength(1);
    expect(connectionFieldRefusal(stated, { host: "" })).toBe("Enter the Acme host. Nothing was sent.");
    expect(connectionFieldRefusal(stated, { host: "Not A Host Name!" })).toBe(
      "Host is letters, digits, dots and hyphens.",
    );
  });

  test("a form carries the field its package lets the server's list fill, and a form without one carries none", () => {
    const { engines } = publishedClientCatalog();
    for (const engine of engines) {
      expect(connectionFormOf(engine).containerField).toBe(engine.client.connection.form.dialog?.containerField);
    }
    expect(engines.some((engine) => connectionFormOf(engine).containerField !== undefined)).toBe(true);
  });

  test("a form carries where its package says a login is looked up, and a form without one carries nothing", () => {
    const { engines } = publishedClientCatalog();
    for (const engine of engines) {
      expect(connectionFormOf(engine).loginContainer).toEqual(engine.client.connection.form.dialog?.loginContainer);
    }
    expect(engines.some((engine) => connectionFormOf(engine).loginContainer !== undefined)).toBe(true);
  });

  test("a form says that its names are read without the field where its package states a server level on it", () => {
    const formUnder = (connection: Record<string, unknown>) => {
      const engine = plantedClientCatalog(
        ["acmelevel"],
        [],
        {
          acmelevel: (declared) => {
            declared.objects = structuredClone(SCHEMA_MODEL) as never;
            Object.assign(declared.connection, connection);
          },
        },
        {
          acmelevel: (manifest) => {
            (manifest.calls as Record<string, Record<string, unknown>>).objects.tree = "offered";
          },
        },
        { acmelevel: SERVER_LEVEL_ROW },
      ).client.engines.find(({ id }) => id === "acmelevel");
      if (engine === undefined) throw new Error("the planted catalog serves no acmelevel");
      return composeServedForm(engine);
    };
    const dialog = { containerField: "database" };
    const serverLevel = { ...DATABASE_SERVER_LEVEL };

    expect(formUnder({ dialog, serverLevel }).containerFieldLeftOut).toBe(true);
    // Left out whole, never false: with no server level, and with one on a field the dialog offers no list for.
    expect(Object.hasOwn(formUnder({ dialog }), "containerFieldLeftOut")).toBe(false);
    expect(Object.hasOwn(formUnder({ serverLevel }), "containerFieldLeftOut")).toBe(false);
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

  test("a field declared with no dialog is drawn by no box and given no class of the form, beside a drawn one", () => {
    const engine = plantedClientCatalog(["acmeformoperator"], [], {
      acmeformoperator: (planted) => {
        withDeclaredFields([{ name: "acmeDrawnNote", class: "identity", cacheKey: false }])(planted);
        const drawn = planted.connection.declaredFields as unknown[];
        withOperatorOnlyFields(["acmeHostNote", "acmeKeyPath"])(planted);
        planted.connection.declaredFields = [...drawn, ...(planted.connection.declaredFields as unknown[])];
      },
    }).client.engines.find(({ id }) => id === "acmeformoperator");
    if (engine === undefined) throw new Error("the planted catalog serves no acmeformoperator");
    expect(engine.grants.connectionFieldClasses.map(({ field }) => field)).toEqual([
      "acmeDrawnNote",
      "acmeHostNote",
      "acmeKeyPath",
    ]);
    const form = composeServedForm(engine);
    expect(Object.keys(form.declaredFields ?? {})).toEqual(["acmeDrawnNote"]);
    expect(form.fieldClasses).toEqual({ acmeDrawnNote: "secret" });
    expect(form.operatorOnlyFields).toEqual(["acmeHostNote", "acmeKeyPath"]);
  });

  test("a drawn field its grants give no class is drawn by no box: the form entries naming it are refused by name", () => {
    const engine = declaringEngine();
    const ungranted = {
      ...engine,
      grants: {
        ...engine.grants,
        connectionFieldClasses: engine.grants.connectionFieldClasses.filter(({ field }) => field !== "viewNote"),
      },
    };
    expect(() => composeServedForm(ungranted)).toThrow(
      `${DECLARING_ENGINE} declares a connection form entry for viewNote, which Studio's connection dialog does not draw.`,
    );
  });

  // The probe of `engines[].connection.declaredFields[].dialog.control.offerNone` in the stamped members of the contract ratchet
  // (libredb/libredb-studio-plugins#21 item 2): at its none, false, the dialog holds a choice before the user picks one.
  test("a select that offers no None choice starts at a value the user did not pick, and one that offers it starts empty", () => {
    const select = (offerNone: boolean) => ({
      slot: "body" as const,
      save: "always" as const,
      label: "Region",
      placeholder: "",
      control: { kind: "select" as const, offerNone },
    });
    const regions = [
      { value: "eu", label: "Europe" },
      { value: "us", label: "United States" },
    ];
    expect(
      declaredFieldStarts({
        declaredFields: { noNone: select(false), offersNone: select(true) },
        fieldOptions: { noNone: regions, offersNone: regions },
      }),
    ).toEqual({ noNone: "eu", offersNone: "" });
  });
});

describe("sslPanelOffered", () => {
  test("the panel is offered unless the form says showSslPanel: false", () => {
    expect(sslPanelOffered({})).toBe(true);
    expect(sslPanelOffered({ showSslPanel: false })).toBe(false);
  });
});

describe("declaredFieldStarts over a select's absent value", () => {
  // No core field is a select since Snowflake declared its sign-in method for itself (#3309), so the start a select
  // takes before its first choice is the declared field's alone.
  test("a select with no None choice starts at its declared absent value, before its first choice", () => {
    const select = {
      slot: "body" as const,
      save: "always" as const,
      label: "Sign-in",
      placeholder: "",
      control: { kind: "select" as const, offerNone: false },
    };
    expect(
      declaredFieldStarts({
        declaredFields: { signIn: select },
        fieldOptions: {
          signIn: [
            { value: "password", label: "Password" },
            { value: "token", label: "Token" },
          ],
        },
        fieldDefaults: { signIn: "token" },
      }),
    ).toEqual({ signIn: "token" });
  });

  test("every core field starts empty", () => {
    expect(Object.values(initialFieldValues()).every((value) => value === "")).toBe(true);
  });
});
