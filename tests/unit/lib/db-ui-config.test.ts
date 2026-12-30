import { describe, test, expect } from "bun:test";
import {
  connectionFieldHint,
  connectionFieldLabel,
  connectionFieldPlaceholder,
  connectionFieldRefusal,
  connectionFieldShown,
  engineConnectionForm,
  hostUriSchemes,
  isFileBased,
  offersSshTunnel,
  READ_ONLY_FIXED_HINT,
  READ_ONLY_TOGGLE_HINT,
  type ConnectionField,
} from "@/lib/db-ui-config";
import type { ConnectionFormSpec } from "@/lib/db/connection-form";
import { composeFormEntry } from "@/lib/db/connection-compose";
import { requiredSecretOf } from "@/lib/db/connection-field-rules";
import { servedEngine } from "@/lib/catalog/client-catalog";
import { UnknownProviderError } from "@/lib/db/errors";
import type { DatabaseConnection } from "@/lib/types";
import { CONNECTION_FIELDS as FIELD_CLASS } from "@/lib/storage/secret-fields";
import { SASL_MECHANISM_GRANTS, SASL_MECHANISMS, withSaslMechanismField } from "../../helpers/package-catalog";
import {
  plantedClientCatalog,
  publishedClientCatalog,
  publishedServerCatalog,
  withClientConnection,
  withGrants,
} from "../../helpers/planted-client-catalog";

/** The browser's copy of the published catalog, the one GET /api/engines answers for the distribution's packages. */
const CATALOG = publishedClientCatalog();

/** LibreDB's published connection form, the entry the synthetic entries below spread. */
const LIBREDB: ConnectionFormSpec = engineConnectionForm(CATALOG, "libredb");

describe("db-ui-config", () => {
  describe("engineConnectionForm", () => {
    test("exposes the expected labels and default ports", () => {
      // LibreDB's published form, an engine with no port.
      expect(LIBREDB.label).toBe("LibreDB");
      expect(LIBREDB.defaultPort).toBe("");
    });

    test("libredb is file-based, so the modal renders a path input and no host section", () => {
      // The exact triple `isFileBased` tests for. One extra connection field here and
      // the "Database File Path" input silently becomes a host/user/password form for
      // an engine that has no host at all.
      const config = LIBREDB;

      expect(config.connectionFields).toEqual(["database"]);
      expect(isFileBased(LIBREDB)).toBe(true);
      expect(config.defaultPort).toBe("");
    });

    test("libredb offers no connection-string paste, because a LibreDB connection is a path", () => {
      // A LibreDB store is a file and has no URI scheme, so the toggle would promise a paste
      // LibreDB's connection string row has no `paste` for.
      expect(LIBREDB.showConnectionStringToggle).toBe(false);
    });

    test("an engine that declares the SASL mechanism field draws it as a select of the three mechanisms under its declared label and hint", () => {
      // A field a planted package engine declares for itself, as Kafka's manifest does, its row granting it identity.
      const copy = { label: `SASL ${crypto.randomUUID()}`, hint: `Hint ${crypto.randomUUID()}` };
      const catalog = plantedClientCatalog(
        ["acmeuisasl"],
        [],
        { acmeuisasl: (engine) => withSaslMechanismField(engine, copy) },
        {},
        { acmeuisasl: SASL_MECHANISM_GRANTS },
      ).client;
      const config = engineConnectionForm(catalog, "acmeuisasl");
      expect(config.connectionFields).toEqual(["host", "port", "saslMechanism", "user", "password"]);
      expect(config.fieldOptions?.saslMechanism?.map((option) => option.value)).toEqual([...SASL_MECHANISMS]);
      // Each mechanism is offered under its own name, the word the broker's configuration uses.
      expect(config.fieldOptions?.saslMechanism?.map((option) => option.label)).toEqual([...SASL_MECHANISMS]);
      expect(connectionFieldLabel(config, "saslMechanism", "the dialog's own word")).toBe(copy.label);
      expect(connectionFieldHint(config, "saslMechanism")).toBe(copy.hint);
      // The control: every core field keeps the dialog's own word and draws no hint.
      for (const field of EVERY_FIELD) {
        expect(connectionFieldLabel(config, field, "the dialog's own word")).toBe("the dialog's own word");
        expect(connectionFieldHint(config, field)).toBeUndefined();
      }
    });

    test("offersSshTunnel answers the catalog entry's tunnel grant, never a table", () => {
      const planted = plantedClientCatalog(["acmestoreone"]).client;
      const refusal = planted.engines.find((engine) => engine.id === "acmestoreone")?.grants.sshTunnel;
      // A package engine with no register row reads the tunnel claim at its restrictive value: a refusal sentence.
      expect(typeof refusal).toBe("string");
      expect(offersSshTunnel(planted, "acmestoreone")).toBe(false);
      expect(offersSshTunnel(withGrants(planted, "acmestoreone", { sshTunnel: null }), "acmestoreone")).toBe(true);
      // A published engine reads its own entry: libredb refused a tunnel in the catalog is offered none.
      expect(offersSshTunnel(withGrants(CATALOG, "libredb", { sshTunnel: "No tunnel here." }), "libredb")).toBe(false);
      expect(offersSshTunnel(withGrants(CATALOG, "libredb", { sshTunnel: null }), "libredb")).toBe(true);
      // A value the catalog does not serve is refused by name.
      expect(() => offersSshTunnel(CATALOG, "acmestoreone")).toThrow(UnknownProviderError);
    });

    test("offersSshTunnel answers the core row for every engine, so the dialog offers a tunnel exactly where core takes one", () => {
      // One fact, two readers (FND-2 slice 5): core refuses a connection whose tunnel is on for an engine whose
      // record's tunnel grant names a reason, and the dialog offers the panel, and writes `sshTunnel`, exactly where
      // that grant is null, so a change to either reader fails here by name.
      const records = publishedServerCatalog().engines;
      for (const { id } of CATALOG.engines) {
        expect({ id, offered: offersSshTunnel(CATALOG, id) }).toEqual({
          id,
          offered: records.get(id)?.grants.sshTunnel === null,
        });
      }
      expect(offersSshTunnel(CATALOG, "libredb")).toBe(false);
    });
  });

  describe("isFileBased", () => {
    test("every published engine granted a local file is file-based, but the one whose file may have a password", () => {
      // No engine is bundled since LibreDB's move, so the census holds no engine; the published records state it.
      const files = [...publishedServerCatalog().engines.values()]
        .filter((record) => record.grants.opensLocalFile)
        .map(({ id }): string => id);
      expect(files).toContain("libredb");
      for (const type of files) {
        const form = engineConnectionForm(CATALOG, type);
        // A Microsoft Access file may be locked with a password, so its form asks for more than a path and is drawn as
        // the form of a server is.
        const fields = type === "msaccess" ? ["database", "password"] : ["database"];
        expect({ type, fields: form.connectionFields, fileBased: isFileBased(form) }).toEqual({
          type,
          fields,
          fileBased: type !== "msaccess",
        });
      }
    });

    // A network engine's entry is not file-based: no bundled network engine is left to read since PostgreSQL's move
    // into its provider package (#3177), and a package engine's form is its manifest's.
  });

  // Db2's label, port, fields and consent hint are its provider package's manifest's (@libredb/provider-db2).
});

// ============================================================================
// Declared connection-field copy (#1085)
// ============================================================================

/**
 * Every connection field, as a total record so a field added to `connectionFields` fails to
 * compile here until it is listed, and the walk below cannot miss it.
 */
const FIELD_CHECKLIST: Record<ConnectionField, true> = {
  host: true,
  port: true,
  user: true,
  password: true,
  database: true,
  schema: true,
  connectionString: true,
  allowInsecureAuth: true,
  warehouse: true,
  apiPath: true,
  privateKey: true,
  privateKeyPassphrase: true,
  role: true,
};
const EVERY_FIELD = Object.keys(FIELD_CHECKLIST) as ConnectionField[];

describe("declared connection-field copy (#1085)", () => {
  const plain = LIBREDB;
  /** A synthetic declaration, so the helpers' rule is tested apart from what any shipped entry declares. */
  const declaring: ConnectionFormSpec = {
    ...plain,
    fieldLabels: { password: "Password or token" },
    fieldHints: { password: "Leave User empty to send this as a bearer token." },
  };

  test("a declared label replaces the caller's fallback for its field", () => {
    expect(connectionFieldLabel(declaring, "password", "Password")).toBe("Password or token");
    // The control: a field the same declaration does not name keeps the caller's word.
    expect(connectionFieldLabel(declaring, "user", "Username")).toBe("Username");
  });

  test("with nothing declared, the caller's fallback is the label", () => {
    expect(connectionFieldLabel(plain, "password", "Password")).toBe("Password");
  });

  test("a declared hint is answered for its field and no other", () => {
    expect(connectionFieldHint(declaring, "password")).toBe("Leave User empty to send this as a bearer token.");
    expect(connectionFieldHint(declaring, "user")).toBeUndefined();
    expect(connectionFieldHint(plain, "password")).toBeUndefined();
  });

  test("an empty declaration declares nothing", () => {
    const empty: ConnectionFormSpec = { ...plain, fieldLabels: {}, fieldHints: {} };
    expect(connectionFieldLabel(empty, "password", "Password")).toBe("Password");
    expect(connectionFieldHint(empty, "password")).toBeUndefined();
  });

  // No legacy declaration states dialog labels or hints since Db2's move into its provider package, so no census of
  // field copy is held here (backlog PP397).
});

describe("a declared character range", () => {
  const FORMAT = "Name must be lower-case letters. Nothing was sent.";
  const RANGE = "Name holds 3 to 5 characters. Nothing was sent.";
  // LibreDB's published form with a networked engine's fields.
  const config: ConnectionFormSpec = {
    ...LIBREDB,
    connectionFields: ["host", "port", "user", "password", "database"],
    fieldRules: {
      user: { format: { pattern: /^[a-z]+$/, sentence: FORMAT }, charRange: { min: 3, max: 5, sentence: RANGE } },
    },
  };
  const named = (user: string | undefined): DatabaseConnection => ({
    id: "c1",
    name: "Synthetic",
    type: "postgres",
    host: "localhost",
    port: 5432,
    user,
    createdAt: new Date(),
  });

  test("connectionFieldRefusal checks charRange after format", () => {
    // Out of range and failing the format: the format sentence, as the provider's format row runs before its range row.
    expect(connectionFieldRefusal(config, named("AB"))).toBe(FORMAT);
    expect(connectionFieldRefusal(config, named("ABCDEFG"))).toBe(FORMAT);
    // Passing the format and outside the range: the range sentence, at either end.
    expect(connectionFieldRefusal(config, named("ab"))).toBe(RANGE);
    expect(connectionFieldRefusal(config, named("abcdef"))).toBe(RANGE);
    // Both ends are inside.
    expect(connectionFieldRefusal(config, named("abc"))).toBeUndefined();
    expect(connectionFieldRefusal(config, named("abcde"))).toBeUndefined();
  });

  test("a blank value never reaches the range, so a blank field still passes", () => {
    expect(connectionFieldRefusal(config, named(""))).toBeUndefined();
    expect(connectionFieldRefusal(config, named(undefined))).toBeUndefined();
  });

  test("a range declared without a format is checked on its own", () => {
    const rangeOnly: ConnectionFormSpec = {
      ...config,
      fieldRules: { user: { charRange: { min: 3, max: 5, sentence: RANGE } } },
    };
    expect(connectionFieldRefusal(rangeOnly, named("A B"))).toBeUndefined();
    expect(connectionFieldRefusal(rangeOnly, named("A"))).toBe(RANGE);
  });
});

describe("Host box addresses and credential warnings", () => {
  /** The first published engine other than postgres whose form declares no Host address scheme, read at run time. */
  const NO_SCHEME_TYPE: string = (() => {
    const engine = CATALOG.engines.find(
      ({ id, client }) => id !== "postgres" && composeFormEntry(client.connection.form).hostUriSchemes.length === 0,
    );
    if (engine === undefined)
      throw new Error("no published engine other than postgres declares no Host address scheme");
    return engine.id;
  })();

  test("hostUriSchemes reads a form's declaration, and only that form's", () => {
    const declared = withClientConnection(CATALOG, NO_SCHEME_TYPE, { form: { hostUriSchemes: ["http", "https"] } });
    expect(hostUriSchemes(engineConnectionForm(declared, NO_SCHEME_TYPE))).toEqual(["http", "https"]);
    // The control: the published form itself declares none.
    expect(hostUriSchemes(engineConnectionForm(CATALOG, NO_SCHEME_TYPE))).toEqual([]);
  });

  // "an entry's credentialWarnings is the shared record's array once a type declares one" left with LibreDB's move:
  // the shared record is keyed by bundled engines, and none is left (backlog PP398).
});

describe("control 3.41: an entry whose sign-in select shows one secret at a time", () => {
  /**
   * A synthetic entry, built over PostgreSQL's: an account in Host with no port, a Sign-in select whose declared absent
   * value is the key pair, each method showing its own secret, every field the provider needs required in a sentence
   * generated at run time and naming its label, and a Host check that refuses a URL with a scheme.
   */
  const words = (text: string) => `${text} (${crypto.randomUUID()}). Nothing was sent.`;
  const SENTENCES = {
    accountEmpty: words("Enter Account"),
    accountFormat: words("Account takes no scheme"),
    userEmpty: words("Enter the user"),
    roleEmpty: words("Enter the role"),
    keyEmpty: words("Paste the private key"),
    tokenEmpty: words("Enter the access token"),
  };
  const signin: ConnectionFormSpec = {
    ...LIBREDB,
    connectionFields: [
      "host",
      "user",
      "authMethod",
      "privateKey",
      "privateKeyPassphrase",
      "password",
      "warehouse",
      "database",
      "schema",
      "role",
    ],
    fieldLabels: { host: "Account", authMethod: "Sign-in", privateKey: "Private key", password: "Access token" },
    // The sign-in select is a field the engine declares for itself, as Snowflake's package does (#3309).
    declaredFields: {
      authMethod: {
        slot: "body",
        save: "always",
        label: "Sign-in",
        placeholder: "",
        icon: "key",
        control: { kind: "select", offerNone: false },
      },
    },
    fieldClasses: { authMethod: "public" },
    fieldOptions: {
      authMethod: [
        { value: "keypair", label: "Key pair" },
        { value: "pat", label: "Access token" },
      ],
    },
    fieldDefaults: { authMethod: "keypair" },
    fieldShownWhen: {
      privateKey: { field: "authMethod", equals: "keypair" },
      privateKeyPassphrase: { field: "authMethod", equals: "keypair" },
      password: { field: "authMethod", equals: "pat" },
    },
    fieldRules: {
      host: {
        required: SENTENCES.accountEmpty,
        format: { pattern: /^(?!.*:\/\/)/, sentence: SENTENCES.accountFormat },
      },
      user: { required: SENTENCES.userEmpty },
      privateKey: { required: SENTENCES.keyEmpty },
      password: { required: SENTENCES.tokenEmpty },
      role: { required: SENTENCES.roleEmpty },
    },
  };
  const connection = (fields: Record<string, unknown>): DatabaseConnection =>
    ({
      id: "signin",
      name: "Sign-in",
      type: "postgres",
      host: "myorg-myaccount",
      user: "studio_svc",
      role: "STUDIO_RO",
      privateKey: crypto.randomUUID(),
      createdAt: new Date(0),
      ...fields,
    }) as DatabaseConnection;

  test("checks the account with its format, and refuses each empty required field in the sentence of its own", () => {
    expect(connectionFieldRefusal(signin, connection({}))).toBeUndefined();
    expect(connectionFieldRefusal(signin, connection({ host: "jdbc:acme://myorg-myaccount" }))).toBe(
      SENTENCES.accountFormat,
    );
    for (const [fields, sentence] of [
      [{ host: "" }, SENTENCES.accountEmpty],
      [{ host: undefined }, SENTENCES.accountEmpty],
      [{ user: "" }, SENTENCES.userEmpty],
      [{ user: undefined }, SENTENCES.userEmpty],
      [{ role: "" }, SENTENCES.roleEmpty],
      [{ role: undefined }, SENTENCES.roleEmpty],
      [{ privateKey: "" }, SENTENCES.keyEmpty],
      [{ authMethod: "pat", privateKey: undefined }, SENTENCES.tokenEmpty],
    ] as const) {
      expect(connectionFieldRefusal(signin, connection(fields))).toBe(sentence);
    }
  });

  test("shows the key and the passphrase for a key pair and the token for an access token", () => {
    // A field with no condition is always shown.
    expect(connectionFieldShown(signin, "role", {})).toBe(true);
    expect(connectionFieldShown(signin, "privateKey", { authMethod: "keypair" })).toBe(true);
    expect(connectionFieldShown(signin, "privateKeyPassphrase", { authMethod: "keypair" })).toBe(true);
    expect(connectionFieldShown(signin, "password", { authMethod: "keypair" })).toBe(false);
    expect(connectionFieldShown(signin, "password", { authMethod: "pat" })).toBe(true);
    expect(connectionFieldShown(signin, "privateKey", { authMethod: "pat" })).toBe(false);
    expect(connectionFieldShown(signin, "privateKeyPassphrase", { authMethod: "pat" })).toBe(false);
    // An unset method reads as its declared default, the key pair.
    expect(connectionFieldShown(signin, "privateKey", {})).toBe(true);
    expect(connectionFieldShown(signin, "password", {})).toBe(false);
    expect(connectionFieldShown(signin, "password", { authMethod: undefined })).toBe(false);
  });

  test("reads a condition on a field with no options as unmet while that field is unset", () => {
    const config: ConnectionFormSpec = {
      ...LIBREDB,
      fieldShownWhen: { schema: { field: "database", equals: "app" } },
    };
    expect(connectionFieldShown(config, "schema", {})).toBe(false);
    expect(connectionFieldShown(config, "schema", { database: "app" })).toBe(true);
    expect(connectionFieldShown(config, "schema", { database: "other" })).toBe(false);
    expect(connectionFieldShown(config, "user", {})).toBe(true);
  });

  test("checks the key only under a key pair and the token only under an access token", () => {
    // The token's rule is skipped under a key pair, and the key's under an access token.
    expect(connectionFieldRefusal(signin, connection({ authMethod: "keypair", password: "" }))).toBeUndefined();
    expect(connectionFieldRefusal(signin, connection({ password: undefined }))).toBeUndefined();
    expect(
      connectionFieldRefusal(signin, connection({ authMethod: "pat", privateKey: "", password: crypto.randomUUID() })),
    ).toBeUndefined();
    expect(connectionFieldRefusal(signin, connection({ authMethod: "keypair", privateKey: "" }))).toBe(
      SENTENCES.keyEmpty,
    );
    expect(connectionFieldRefusal(signin, connection({ authMethod: "pat", password: "" }))).toBe(SENTENCES.tokenEmpty);
  });

  test("refuses a key or a token that is not text or holds only whitespace, as core does", () => {
    const blanks: readonly unknown[] = [undefined, "", "   ", "\n\t", null, 42];
    for (const sign of [{ authMethod: "keypair" }, { authMethod: undefined }, { authMethod: null }]) {
      for (const blank of blanks) {
        expect(connectionFieldRefusal(signin, connection({ ...sign, privateKey: blank }))).toBe(SENTENCES.keyEmpty);
      }
    }
    for (const blank of blanks) {
      expect(connectionFieldRefusal(signin, connection({ authMethod: "pat", password: blank }))).toBe(
        SENTENCES.tokenEmpty,
      );
    }
  });

  test("checks neither secret under a Sign-in that is neither method, which the provider refuses by its own sentence", () => {
    for (const authMethod of ["", "oauth"]) {
      expect(
        connectionFieldRefusal(signin, connection({ authMethod, privateKey: "   ", password: undefined })),
      ).toBeUndefined();
    }
    // Under a key pair the token is not read, and under a token the key is not read.
    expect(connectionFieldRefusal(signin, connection({ authMethod: "keypair", password: "  " }))).toBeUndefined();
    expect(
      connectionFieldRefusal(
        signin,
        connection({ authMethod: "pat", privateKey: null, password: crypto.randomUUID() }),
      ),
    ).toBeUndefined();
  });

  test("reads an absent or null Sign-in as its declared default, not as the select's first option", () => {
    // The options reversed: the default still reads as the key pair, so the order of the select decides nothing.
    const reversed: ConnectionFormSpec = {
      ...signin,
      fieldOptions: { authMethod: [...(signin.fieldOptions?.authMethod ?? [])].reverse() },
    };
    for (const sign of [{}, { authMethod: undefined }, { authMethod: null }]) {
      expect(connectionFieldShown(reversed, "privateKey", sign)).toBe(true);
      expect(connectionFieldShown(reversed, "password", sign)).toBe(false);
    }
    expect(connectionFieldShown(reversed, "password", { authMethod: "pat" })).toBe(true);
  });

  test("reads a whitespace value as before where the field is not a required secret", () => {
    // The dialog reads a padded user as filled; the provider trims it and refuses it.
    expect(connectionFieldRefusal(signin, connection({ user: "  " }))).toBeUndefined();
    // A secret without `required` still reaches its format rule with a whitespace value: a planted form whose one rule
    // is the password's format.
    const sentence = `Token takes no space at either end (${crypto.randomUUID()}).`;
    const planted = {
      ...LIBREDB,
      connectionFields: ["host", "password"],
      fieldRules: { password: { format: { pattern: /^\S(?:.*\S)?$/, sentence } } },
    } as ConnectionFormSpec;
    expect(
      connectionFieldRefusal(planted, {
        id: "pg",
        name: "PostgreSQL",
        type: "postgres",
        host: "localhost",
        password: " ",
        createdAt: new Date(0),
      } as DatabaseConnection),
    ).toBe(sentence);
  });

  test("a required secret's sentence names its field's label, and every controlling select has a default, on this entry", () => {
    const declared: string[] = [];
    for (const [type, config] of [["acmesignin", signin]] as const) {
      for (const field of config.connectionFields) {
        const required = config.fieldRules?.[field]?.required;
        if (required === undefined || FIELD_CLASS[field as ConnectionField] !== "secret") continue;
        declared.push(`${type}.${field}`);
        expect(required.toLowerCase()).toContain(connectionFieldLabel(config, field, field).toLowerCase());
      }
      for (const condition of Object.values(config.fieldShownWhen ?? {})) {
        if (condition === undefined) continue;
        const options = config.fieldOptions?.[condition.field];
        if (options === undefined) continue;
        expect(options.map((option) => option.value)).toContain(config.fieldDefaults?.[condition.field] as string);
      }
      for (const field of Object.keys(config.fieldDefaults ?? {})) {
        expect(config.connectionFields).toContain(field as ConnectionField);
      }
    }
    expect(declared).toEqual(["acmesignin.privateKey", "acmesignin.password"]);
  });

  test("the dialog refuses exactly what core refuses of a required secret", () => {
    const signIns: readonly unknown[] = [undefined, null, "keypair", "pat", "", "oauth"];
    const secrets: readonly unknown[] = [undefined, "", " \n\t", null, 42, crypto.randomUUID()];
    for (const authMethod of signIns) {
      for (const secret of secrets) {
        const record = connection({ authMethod, privateKey: secret, password: secret });
        expect(connectionFieldRefusal(signin, record)).toBe(requiredSecretOf(signin, record));
      }
    }
    expect(requiredSecretOf(signin, connection({ privateKey: "  " }))).toBe(SENTENCES.keyEmpty);
    expect(requiredSecretOf(signin, connection({ authMethod: "pat", password: null }))).toBe(SENTENCES.tokenEmpty);
    // Core reads only the required secrets: a blank user or role is the provider's to refuse at connect.
    expect(requiredSecretOf(signin, connection({ user: "", role: undefined }))).toBeUndefined();
  });
});

describe("the read-only control's two sentences", () => {
  test("the toggle's sentence says the mode can be turned off, and the fixed label's says no setting keeps it", () => {
    expect(READ_ONLY_TOGGLE_HINT).toBe(
      "Writes, value edits and maintenance are refused on this connection. You can turn this off here, so on your own connection it is a safety rail, not a permission.",
    );
    expect(READ_ONLY_FIXED_HINT).toBe(
      "Studio has no write path on this engine, so every connection to it is read-only.",
    );
  });
});

// FND-1: a stored connection may carry any value in `type`, so every lookup reads its entry through one accessor that
// refuses an id outside the union by name, instead of a TypeError, `undefined`, or the prototype's own member.
describe("the db-ui-config lookups and an id outside the union", () => {
  const LOOKUPS: ReadonlyArray<readonly [string, (type: string) => unknown]> = [
    ["offersSshTunnel", (type) => offersSshTunnel(CATALOG, type)],
    ["engineConnectionForm", (type) => engineConnectionForm(CATALOG, type)],
  ];
  const OUTSIDE: readonly unknown[] = ["acmefoo", undefined, "constructor", "__proto__"];

  test("every lookup refuses an id outside the union by name", () => {
    for (const [name, lookup] of LOOKUPS) {
      for (const value of OUTSIDE) {
        let thrown: unknown;
        try {
          lookup(value as string);
        } catch (error) {
          thrown = error;
        }
        expect({ name, value, refused: thrown instanceof UnknownProviderError }).toEqual({
          name,
          value,
          refused: true,
        });
      }
    }
  });

  test("engineConnectionForm refuses a value the catalog does not serve as servedEngine refuses it", () => {
    const planted = plantedClientCatalog([], ["acmegone"]).client;
    for (const value of [undefined, "", "acmefoo", "acmegone"]) {
      let served: unknown;
      let form: unknown;
      try {
        servedEngine(planted, value);
      } catch (error) {
        served = error;
      }
      try {
        engineConnectionForm(planted, value as string);
      } catch (error) {
        form = error;
      }
      expect(served).toBeInstanceOf(Error);
      expect({ value, name: (form as Error).name, message: (form as Error).message }).toEqual({
        value,
        name: (served as Error).name,
        message: (served as Error).message,
      });
    }
  });
});
