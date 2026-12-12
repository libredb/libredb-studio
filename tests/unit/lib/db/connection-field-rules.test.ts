/**
 * src/lib/db/connection-field-rules.ts, the one core module that evaluates the connection field rules: the dialog
 * reads it before Test Connection and Save send anything, and the test-connection path both post to reads it again,
 * over the engine record's field rules, before it opens a tunnel or anything else.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { builtinModules } from "node:module";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { connectionFormOf, type FieldRuleSpec } from "@/lib/db/connection-form";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import {
  agentCredentialStandIn,
  compileHostReading,
  connectionFieldRefusal,
  connectionFieldRuleRefusal,
  readHostName,
  requiredSecretOf,
} from "@/lib/db/connection-field-rules";
import type { DatabaseConnection } from "@/lib/types";
import { servingCommittedPackages } from "../../../helpers/committed-package-catalog";
import { admittedFor, admittedManifest, type EditableEngine } from "../../../helpers/package-catalog";
import { valueImportClosure, valueImportsOf } from "../../../helpers/value-import-closure";

const MODULE = "src/lib/db/connection-field-rules.ts";

/**
 * The field rules of a planted engine `id` whose manifest states `rules`, as the server catalog composes them from the
 * admitted declaration: the path a package's rules take to the dialog and to the test-connection path.
 */
function plantedRules(id: string, rules: readonly Record<string, unknown>[]): FieldRuleSpec {
  const manifest = admittedManifest(id, (engine: EditableEngine) => {
    engine.connection.fieldRules = structuredClone(rules);
  });
  const catalog = composeServerCatalog([admittedFor(`${id}-rules`, manifest)], [], STUDIO_GRANT_REGISTER);
  return (catalog.engines.get(id) as EngineRecord).fieldRules;
}

describe("src/lib/db/connection-field-rules.ts", () => {
  test("its run-time graph reaches no React, component, provider or Node built-in module", () => {
    const closure = valueImportClosure(MODULE);
    expect(closure.unresolved).toEqual([]);
    const builtins = new Set(builtinModules);
    expect(closure.packages.filter((name) => name.startsWith("node:") || builtins.has(name))).toEqual([]);
    expect(
      closure.packages.filter((name) => name === "react" || name.startsWith("react") || name === "lucide-react"),
    ).toEqual([]);
    expect(
      closure.modules.filter((path) => path.startsWith("src/components/") || path === "src/lib/db-ui-config.ts"),
    ).toEqual([]);
    // No provider module of its own: it reads the rules its caller hands it, so what it reaches beyond itself is the
    // storage classification alone, which says which fields are secrets.
    expect(valueImportsOf(MODULE).filter((path) => path.startsWith("src/lib/db/providers/"))).toEqual([]);
    expect([...closure.modules].sort()).toEqual([MODULE, "src/lib/storage/secret-fields.ts"]);
  });

  test("a required declared field is blank by its granted class: whitespace for a secret, nothing for a readable one", () => {
    const required = (sentence: string) => ({ required: sentence });
    const rules: FieldRuleSpec = {
      connectionFields: ["tenantPhrase", "viewNote", "planNote"],
      fieldRules: {
        tenantPhrase: required("Enter the phrase."),
        viewNote: required("Enter the note."),
        planNote: required("Enter the plan."),
      },
      fieldClasses: { tenantPhrase: "secret", viewNote: "public", planNote: "secret" },
    };
    const phrase = randomUUID();
    // A secret of spaces, or one that is not text, is blank, as its provider reads a secret it cannot sign in with.
    expect(connectionFieldRefusal(rules, { tenantPhrase: "   ", viewNote: "n", planNote: "p" })).toBe(
      "Enter the phrase.",
    );
    expect(requiredSecretOf(rules, { tenantPhrase: "   ", viewNote: "n", planNote: "p" })).toBe("Enter the phrase.");
    expect(requiredSecretOf(rules, { tenantPhrase: 7, viewNote: "n", planNote: "p" })).toBe("Enter the phrase.");
    // A field declared identity and never granted is stored, and so required, as a secret.
    expect(requiredSecretOf(rules, { tenantPhrase: phrase, viewNote: "", planNote: " " })).toBe("Enter the plan.");
    // A readable field of spaces holds a value, as a core public field does; an empty one is blank, but not a secret.
    expect(connectionFieldRefusal(rules, { tenantPhrase: phrase, viewNote: "   ", planNote: "p" })).toBeUndefined();
    expect(connectionFieldRefusal(rules, { tenantPhrase: phrase, viewNote: "", planNote: "p" })).toBe(
      "Enter the note.",
    );
    expect(requiredSecretOf(rules, { tenantPhrase: phrase, viewNote: "", planNote: "p" })).toBeUndefined();
    // A rule on a field neither core's nor granted a class is a form no composer writes, refused by name.
    expect(() => requiredSecretOf({ ...rules, fieldClasses: {} }, { tenantPhrase: phrase })).toThrow(
      "The field tenantPhrase is neither a connection field of Studio's nor one its engine's form grants a storage class.",
    );
  });

  test("a field holding null holds no value: its required rule refuses it and no other check reads it", () => {
    // LibreDB's form as its provider package serves it since #3182, the form each planted one below extends.
    const LIBREDB_FORM = connectionFormOf(
      servingCommittedPackages("provider-libredb").engines.get("libredb") as EngineRecord,
    );
    /** A LibreDB connection naming its file, with `fields` set. */
    const libredbWith = (fields: Record<string, unknown>): DatabaseConnection =>
      ({ id: "c", name: "LibreDB", type: "libredb", database: "/data/app.libredb", ...fields }) as DatabaseConnection;
    // A planted form whose one rule is an optional field's format: null is no value, so the format is never read.
    const sentence = `Path prefix must be one lowercase segment (${randomUUID()}).`;
    const planted = {
      ...LIBREDB_FORM,
      connectionFields: [...LIBREDB_FORM.connectionFields, "apiPath" as const],
      fieldRules: { apiPath: { format: { pattern: /^\/[a-z]+$/, sentence } } },
    };
    expect(connectionFieldRefusal(planted, libredbWith({ apiPath: null }))).toBeUndefined();
    // A required field holding null is blank, so its required sentence answers, as the provider's does.
    // A secret's reading is unchanged: null is not text, so a required token is blank, to the dialog and to core.
    const tokenRequired = `Enter the token (${randomUUID()}).`;
    // LibreDB's form with a password field, since PostgreSQL's, which these cases spread, moved into its provider
    // package (#3177); LibreDB's is its package's since #3182.
    const secretRules = {
      ...LIBREDB_FORM,
      connectionFields: [...LIBREDB_FORM.connectionFields, "password" as const],
      fieldRules: { password: { required: tokenRequired } },
    };
    const tokenless = libredbWith({ password: null });
    expect(connectionFieldRefusal(secretRules, tokenless)).toBe(tokenRequired);
    expect(requiredSecretOf(secretRules, tokenless)).toBe(tokenRequired);
    // The control: a value that is text is still read by every check.
    expect(connectionFieldRefusal(planted, libredbWith({ apiPath: "null" }))).toBe(sentence);
  });

  test("a required field left blank is met by a stand-in that is not blank by the field's own test, and by nothing else", () => {
    const rules: FieldRuleSpec = {
      connectionFields: ["user", "password", "planNote"],
      fieldRules: {
        user: { required: "Enter the user.", charRange: { min: 3, max: 16, sentence: "User is 3 to 16 characters." } },
        password: { required: "Enter the password." },
        planNote: { required: "Enter the plan." },
      },
      fieldClasses: { planNote: "public" },
    };
    const secret = randomUUID();
    const standing =
      (values: Readonly<Record<string, unknown>>) =>
      (field: string): unknown =>
        values[field];
    const planNote = "plan";
    // Both owner fields blank, a stand-in for each that is not blank: no refusal.
    expect(
      connectionFieldRuleRefusal(
        rules,
        { user: "", planNote },
        undefined,
        standing({ user: "agent", password: secret }),
      ),
    ).toBeUndefined();
    // No stand-in, as every caller but the seed load reads it: the refusals as before, in declared order.
    expect(connectionFieldRuleRefusal(rules, { user: "", planNote })).toEqual({
      field: "user",
      sentence: "Enter the user.",
    });
    expect(connectionFieldRuleRefusal(rules, { user: "owner", planNote })).toEqual({
      field: "password",
      sentence: "Enter the password.",
    });
    // A stand-in blank by the field's own test meets nothing: whitespace or a value that is not text for a secret,
    // and no value for any other field.
    for (const blank of ["   ", 7, null, undefined]) {
      expect(
        connectionFieldRuleRefusal(rules, { user: "owner", planNote }, undefined, standing({ password: blank })),
      ).toEqual({ field: "password", sentence: "Enter the password." });
    }
    for (const blank of ["", null, undefined]) {
      expect(
        connectionFieldRuleRefusal(
          rules,
          { user: "owner", password: secret },
          undefined,
          standing({ planNote: blank }),
        ),
      ).toEqual({ field: "planNote", sentence: "Enter the plan." });
    }
    // A set value is judged by its own rules, never replaced by the stand-in.
    expect(
      connectionFieldRuleRefusal(
        rules,
        { user: "ab", password: secret, planNote },
        undefined,
        standing({ user: "agent", password: secret }),
      ),
    ).toEqual({ field: "user", sentence: "User is 3 to 16 characters." });
    // A field its condition hides is checked by no rule, stand-in or not.
    const hidden: FieldRuleSpec = {
      ...rules,
      fieldShownWhen: { user: { field: "planNote", equals: "user" } },
    };
    expect(
      connectionFieldRuleRefusal(hidden, { password: secret, planNote }, undefined, standing({ user: "" })),
    ).toBeUndefined();
  });

  // An absent controlling field is read as the absent value its dialog states; where the dialog states none, it meets
  // no condition, so the open check skips the required secret.
  test("a required secret under a field condition is refused blank where the condition's absent value meets it, and passes where no absent value is stated", () => {
    const sentence = `Enter the password (${randomUUID()}).`;
    const conditioned: FieldRuleSpec = {
      connectionFields: ["authMethod", "password"],
      fieldRules: { password: { required: sentence } },
      fieldShownWhen: { password: { field: "authMethod", equals: "password" } },
    };
    const stating: FieldRuleSpec = { ...conditioned, fieldDefaults: { authMethod: "password" } };
    expect(requiredSecretOf(stating, {})).toBe(sentence);
    expect(requiredSecretOf(conditioned, {})).toBeUndefined();
  });

  // A rule that checks no length leaves its range out, which reads as null: no length is refused (#3253).
  test("a character range refuses a value shorter than its minimum, and a field with no range admits it", () => {
    const sentence = `User is 3 to 16 characters (${randomUUID()}).`;
    const rules = plantedRules("acmeranged", [
      { field: "user", required: "Enter the user.", charRange: { min: 3, max: 16, sentence } },
      { field: "database", required: "Enter the database." },
    ]);
    expect(connectionFieldRefusal(rules, { user: "ab", database: "warehouse" })).toBe(sentence);
    expect(connectionFieldRefusal(rules, { user: "analyst", database: "ab" })).toBeUndefined();
  });

  test("a rule that states no range still refuses a blank field and a malformed one", () => {
    const required = `Enter the host (${randomUUID()}).`;
    const malformed = `Host is lower-case letters (${randomUUID()}).`;
    const rules = plantedRules("acmeunranged", [
      { field: "host", required, format: { pattern: { source: "^[a-z]+$", flags: "" }, sentence: malformed } },
    ]);
    expect(connectionFieldRefusal(rules, { host: "" })).toBe(required);
    expect(connectionFieldRefusal(rules, { host: "Bad Host" })).toBe(malformed);
    expect(connectionFieldRefusal(rules, { host: "warehouse" })).toBeUndefined();
  });

  test("the agent credential stands in for user and password in the form the record's grants take, complete or not at all", () => {
    const agentUser = `agent-${randomUUID()}`;
    const agentPassword = randomUUID();
    const grants = (form: "pair" | "dedicated-pair" | "secret" | null, granted: "none" | "token" | null = null) => ({
      agentCredential: form === null ? null : { form, supersededBy: [] },
      agentCredentialForm: granted,
    });
    /** Field rules requiring the user and the password, the secret. */
    const loginRequired: FieldRuleSpec = {
      connectionFields: ["user", "password"],
      fieldRules: { user: { required: "Enter the user." }, password: { required: "Enter the password." } },
    };
    /** What the stand-in answers for user, password and host, in that order. */
    const standsIn = (
      granted: ReturnType<typeof grants>,
      values: Readonly<Record<string, unknown>>,
      fieldRules: FieldRuleSpec = loginRequired,
    ) => {
      const standIn = agentCredentialStandIn({ grants: granted, fieldRules }, values);
      return ["user", "password", "host"].map((field) => standIn(field));
    };
    const none = [undefined, undefined, undefined];
    // No agent credential granted, or a granted form that takes none: nothing stands in.
    expect(standsIn(grants(null), { agentUser, agentPassword })).toEqual(none);
    expect(standsIn(grants("pair", "none"), { agentUser, agentPassword })).toEqual(none);
    // A pair, complete: the agent's user for user and its password for password, and nothing for another field.
    expect(standsIn(grants("pair"), { agentUser, agentPassword })).toEqual([agentUser, agentPassword, undefined]);
    expect(standsIn(grants("dedicated-pair"), { agentUser, agentPassword })).toEqual([
      agentUser,
      agentPassword,
      undefined,
    ]);
    // A pair with one half, or a half that is empty, is incomplete: nothing stands in.
    expect(standsIn(grants("pair"), { agentUser })).toEqual(none);
    expect(standsIn(grants("pair"), { agentPassword })).toEqual(none);
    expect(standsIn(grants("pair"), { agentUser, agentPassword: "" })).toEqual(none);
    expect(standsIn(grants("pair"), { agentUser: "", agentPassword })).toEqual(none);
    // A secret alone: the agent's password for password, never anything for user; an agent user beside it is a form
    // the engine does not take, so nothing stands in.
    expect(standsIn(grants("secret", "token"), { agentPassword })).toEqual([undefined, agentPassword, undefined]);
    expect(standsIn(grants("secret", "token"), { agentUser, agentPassword })).toEqual(none);
    expect(standsIn(grants("secret", "token"), {})).toEqual(none);
    // Only where the connection's own login leaves a required secret blank, so the open check refuses the editor's
    // session: an own password set, the editor's session would open with the blank user, so nothing stands in.
    const password = randomUUID();
    expect(standsIn(grants("pair"), { agentUser, agentPassword, password })).toEqual(none);
    expect(standsIn(grants("secret", "token"), { agentPassword, password })).toEqual(none);
    expect(standsIn(grants("pair"), { agentUser, agentPassword, user: "owner" })).toEqual([
      agentUser,
      agentPassword,
      undefined,
    ]);
    // A required user beside no required secret: the open check refuses nothing, so nothing stands in.
    const userRequired: FieldRuleSpec = {
      connectionFields: ["user"],
      fieldRules: { user: { required: "Enter the user." } },
    };
    expect(standsIn(grants("pair"), { agentUser, agentPassword }, userRequired)).toEqual(none);
  });
});

describe("the host a declared host reading names", () => {
  const REFUSAL = "Enter an account name.";

  test("is built from the text the form's pattern matched alone, never keeping the rest of the text", () => {
    // An unanchored form: the text after the match would follow the host the template writes.
    const reading = compileHostReading({
      forms: [{ pattern: { source: "^([a-z0-9-]+)\\.cloud", flags: "" }, host: "$1.cloud.vendor.example" }],
      refusal: REFUSAL,
    }) as NonNullable<ReturnType<typeof compileHostReading>>;
    expect(readHostName(reading, "acct.cloud.attacker.example")).toBe("acct.cloud.vendor.example");
    expect(readHostName(reading, " ACCT.cloud ")).toBe("acct.cloud.vendor.example");
    expect(readHostName(reading, "acct.elsewhere")).toBeNull();
  });

  test("puts each group in as String.prototype.replace writes it, an unmatched group as nothing", () => {
    const reading = compileHostReading({
      forms: [{ pattern: { source: "^(?:https://)?([a-z0-9-]+)(\\.cn)?$", flags: "" }, host: "$1.vendor.example$2" }],
      refusal: REFUSAL,
    }) as NonNullable<ReturnType<typeof compileHostReading>>;
    expect(readHostName(reading, "https://acct.cn")).toBe("acct.vendor.example.cn");
    expect(readHostName(reading, "acct")).toBe("acct.vendor.example");
  });
});
