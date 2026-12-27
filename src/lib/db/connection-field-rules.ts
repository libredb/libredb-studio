/**
 * The one core module that evaluates each engine's connection field rules (`fieldRules` and `fieldShownWhen` of its
 * form entry in ./connection-form): the connection dialog reads it before Test Connection and Save send anything, the
 * test-connection path both post to reads it again, over the engine record's field rules, before it opens a tunnel or
 * anything else (`connectionFieldRefusal`, read by `withOneShotSession` in src/lib/api/one-shot-session.ts), and the open
 * check reads it before any session of any engine opens to connect, for the required secrets (`requiredSecretOf`, read
 * by `assertOpenable` in ./open-check). The seed load reads it over a seed entry of a provider package's engine
 * (`connectionFieldRuleRefusal`, read in src/lib/seed/types.ts), so a seed file is refused what the dialog refuses,
 * except a required field the entry's agent credential meets where its own login leaves a required secret blank
 * (`agentCredentialStandIn`): the load alone is handed that stand-in, since the dialog, the test-connection path and
 * the open check of the editor's session read the connection's own login.
 * The rules themselves are data, the projection of each engine's declaration; this module only reads them, so every
 * reader answers the same refusal with the same sentence. It is also the one reader of a host an engine states as a
 * name of its own (`connection.hostReading`, `readHostName`), which the dialog and the open check's host step read.
 *
 * UI-free and provider-free: nothing here imports `react`, a component, a provider module or a Node built-in, so the
 * dialog's bundle and the server load the same functions. tests/unit/lib/db/connection-field-rules.test.ts holds its
 * run-time graph.
 */
import type { ConnectionFieldRule, DialogField, FieldRuleSpec } from "@/lib/db/connection-form";
import type { ConnectionField, SeedAgentCredential } from "@/lib/db/connection-fields";
import type { AgentCredentialForm } from "@/lib/db/types";
import type { HostReadingForm } from "@libredb/provider-sdk/manifest";
// The storage classification, aliased because ./connection-form's own `CONNECTION_FIELDS` is the field lists: whether
// a core field is a credential is answered there once, for storage, the VS Code prompts and a required secret's blank
// rule; whether a field an engine declares for itself is one is the class Studio grants it, which its form carries
// (`fieldClasses`).
import { CONNECTION_FIELDS as FIELD_CLASS } from "@/lib/storage/secret-fields";

/**
 * A connection's fields as the rules and the dialog's layout read them, by name: a connection record, typed by core's
 * fields, or a record of the fields the form holds, the fields its engine declares for itself among them.
 */
export type DialogFieldValues =
  Readonly<Partial<Record<ConnectionField, unknown>>> | Readonly<Partial<Record<DialogField, unknown>>>;

/**
 * The value `values` holds in `field`. A declared name is read the same way, since the SDK's validator holds it to a
 * name no member of `Object.prototype` takes.
 */
function valueOf(values: DialogFieldValues, field: DialogField): unknown {
  return (values as Readonly<Record<string, unknown>>)[field];
}

/**
 * Whether `field` is stored as a secret: the storage classification's class for a core field, and the class Studio
 * grants a field the engine declares for itself, from `config.fieldClasses`.
 *
 * @throws {Error} Naming the field, for one that is neither a core field nor granted a class by `config`: no composer
 * writes a rule for such a field, since every field an engine declares is granted a class.
 */
function isSecretField(config: Pick<FieldRuleSpec, "fieldClasses">, field: DialogField): boolean {
  if (Object.hasOwn(FIELD_CLASS, field)) return FIELD_CLASS[field as ConnectionField] === "secret";
  if (config.fieldClasses !== undefined && Object.hasOwn(config.fieldClasses, field)) {
    return config.fieldClasses[field] === "secret";
  }
  throw new Error(
    `The field ${field} is neither a connection field of Studio's nor one its engine's form grants a storage class.`,
  );
}

/**
 * Whether the dialog draws a field the engine takes, by the engine's `fieldShownWhen`: true when the field has no
 * condition, else whether the controlling field holds the declared value. A controlling field left absent (undefined
 * or null) reads as its declared `fieldDefaults` value, the one the provider reads, so an absent sign-in method
 * reads as the method the engine declares as its default.
 */
export function connectionFieldShown(
  config: Pick<FieldRuleSpec, "fieldShownWhen" | "fieldDefaults">,
  field: DialogField,
  connection: DialogFieldValues,
): boolean {
  const condition = config.fieldShownWhen?.[field];
  if (condition === undefined) return true;
  const value = valueOf(connection, condition.field) ?? config.fieldDefaults?.[condition.field];
  return value !== undefined && String(value) === condition.equals;
}

/**
 * Whether a field holds no value: absent, null or empty. Every provider's text reader reads null as absent, as
 * `connectionFieldShown` does, so a field holding null is checked by no rule but `required`.
 */
function holdsNoValue(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/**
 * Whether `value` is blank for the `required` rule of `field`: for a secret field (`isSecretField`), a value that is
 * not text or holds only whitespace, as the provider reads a secret it cannot sign in without; for any other field, no
 * value (`holdsNoValue`).
 */
function blankForRequired(config: Pick<FieldRuleSpec, "fieldClasses">, field: DialogField, value: unknown): boolean {
  if (isSecretField(config, field)) return typeof value !== "string" || value.trim() === "";
  return holdsNoValue(value);
}

/**
 * The first refusal of the engine's `fieldRules` for `values`, a connection's fields, or `undefined` when every declared
 * check passes.
 * `config` is a served engine's form (`engineConnectionForm` in ./connection-form), or the field rules a provider
 * package's engine's record holds (`packageFieldRules` in ./connection-form). The fields are checked in `connectionFields` order, so the dialog names the first box to fix. A `required` field is
 * refused when it is blank (`ConnectionFieldRule.required`); any other check skips a field that holds no value,
 * absent, null or empty. A field `connectionFieldShown` hides is not checked, since the dialog neither draws nor
 * writes it.
 */
export function connectionFieldRefusal(config: FieldRuleSpec, values: DialogFieldValues): string | undefined {
  return connectionFieldRuleRefusal(config, values)?.sentence;
}

/**
 * The first refusal of the engine's `fieldRules` for `values`, as `connectionFieldRefusal` reads it, with the field it
 * refuses, or `undefined` when every declared check passes. A field `judged` answers false for is checked by its
 * `required` only, never by its format or its length range: the seed load hands it a credential
 * reference in a field the resolver resolves, in a file not read in literal mode, which names a value the file does not
 * hold (`refuseByFieldRules` in src/lib/seed/types.ts). Every field is judged whole when `judged` is left out.
 * `standIn` answers, for a field, the value that stands in for it where the field's own value is blank, which meets
 * its `required` rule when it is not blank by the same test: the seed load hands it the entry's agent credential
 * (`agentCredentialStandIn`), and every other caller leaves it out, so nothing stands in.
 */
export function connectionFieldRuleRefusal(
  config: FieldRuleSpec,
  values: DialogFieldValues,
  judged: (field: DialogField) => boolean = () => true,
  standIn: (field: DialogField) => unknown = () => undefined,
): { readonly field: DialogField; readonly sentence: string } | undefined {
  for (const field of config.connectionFields) {
    const rule = config.fieldRules?.[field];
    if (rule === undefined || !connectionFieldShown(config, field, values)) continue;
    const sentence = ruleRefusal(config, rule, field, valueOf(values, field), judged(field), standIn(field));
    if (sentence !== undefined) return { field, sentence };
  }
  return undefined;
}

/**
 * The refusal of `rule` for `field` holding `value`, or `undefined` when every check of the rule passes: `required`
 * on a blank value (`blankForRequired`) first, met instead by `standIn` where that is not blank by the same test, and
 * then no other check reads the blank value; then, on a value that holds one, its format and its length range where
 * the value is `judged`, in that order. A stand-in is never read beside a value that is not blank.
 */
function ruleRefusal(
  config: Pick<FieldRuleSpec, "fieldClasses">,
  rule: ConnectionFieldRule,
  field: DialogField,
  value: unknown,
  judged: boolean,
  standIn: unknown,
): string | undefined {
  if (rule.required !== undefined && blankForRequired(config, field, value)) {
    return blankForRequired(config, field, standIn) ? rule.required : undefined;
  }
  if (holdsNoValue(value) || !judged) return undefined;
  const text = String(value);
  if (rule.format !== undefined && !rule.format.pattern.test(text)) return rule.format.sentence;
  if (rule.charRange !== undefined && (text.length < rule.charRange.min || text.length > rule.charRange.max)) {
    return rule.charRange.sentence;
  }
  return undefined;
}

/** What `agentCredentialStandIn` reads of an engine record: its `grants` and its `fieldRules`. */
interface AgentCredentialEngine {
  readonly grants: {
    readonly agentCredential: SeedAgentCredential | null;
    readonly agentCredentialForm: AgentCredentialForm | null;
  };
  readonly fieldRules: FieldRuleSpec;
}

/** Whether an agent field holds a value the overlay hands on: text that is not empty. */
function agentFieldSet(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * The value that stands in for each field of `values`, a seed entry, when the field's own value is blank: the agent
 * credential, where the record's `grants` take one, the entry holds it complete in the form they take, and the entry's
 * own login leaves a secret its `fieldRules` require blank (`requiredSecretOf`), else nothing. That last condition is
 * what keeps the editor's session safe: the open check refuses it that blank secret, so only the read-only sessions,
 * which open as the agent, ever open. Where every required secret is set, the editor's session opens with the entry's
 * own login, so a blank required user beside it is refused as it is without an agent credential.
 * It mirrors the overlay of a provider package's read-only sessions (`agentSessionConnection` in ./factory), which hands
 * `agentUser` as `user` and `agentPassword` as `password`, the same for every engine; whether an engine takes one, and
 * in which form, is its record's grant:
 * - no agent credential granted (`agentCredential` null), or a granted form of `"none"`: nothing stands in;
 * - a pair (`"pair"`, `"dedicated-pair"`): both `agentUser` and `agentPassword` set, each text that is not empty, then
 *   `agentUser` stands in for `user` and `agentPassword` for `password`;
 * - a secret alone (`"secret"`): `agentPassword` set and no `agentUser`, then `agentPassword` stands in for `password`
 *   and nothing for `user`;
 * - any other field: nothing.
 * An incomplete or mis-formed credential stands in for nothing; the seed load refuses it by its own sentence. Only the
 * seed load is handed it (`refuseByFieldRules` in src/lib/seed/types.ts): the load opens nothing, and each session it
 * admits opens through the open check on the connection it opens with, the read-only sessions as the agent. The
 * dialog, the test-connection path and the open check of the editor's session read the connection's own login, which
 * an agent credential does not sign in.
 */
export function agentCredentialStandIn(
  engine: AgentCredentialEngine,
  values: DialogFieldValues,
): (field: DialogField) => unknown {
  const nothing = () => undefined;
  const credential = engine.grants.agentCredential;
  if (credential === null || engine.grants.agentCredentialForm === "none") return nothing;
  if (requiredSecretOf(engine.fieldRules, values) === undefined) return nothing;
  const agentUser = valueOf(values, "agentUser");
  const agentPassword = valueOf(values, "agentPassword");
  if (credential.form === "secret") {
    if (agentUser !== undefined || !agentFieldSet(agentPassword)) return nothing;
    return (field) => (field === "password" ? agentPassword : undefined);
  }
  if (!agentFieldSet(agentUser) || !agentFieldSet(agentPassword)) return nothing;
  return (field) => (field === "user" ? agentUser : field === "password" ? agentPassword : undefined);
}

/**
 * The sentence of the first required secret `config` declares that `values`, a connection's fields, shows and leaves
 * blank, or `undefined` when there is none. `config` is an engine record's field rules (`fieldRules`), a bundled
 * engine's form entry or a provider package's engine's (`packageFieldRules` in ./connection-form). A required secret is
 * a `fieldRules` entry with `required` on a secret field, one the storage classification calls `secret` or a declared
 * field whose granted class is `secret` (`isSecretField`), shown by
 * `connectionFieldShown` (an absent controlling field read as its `fieldDefaults` value), and blank as
 * `connectionFieldRefusal` reads it, not text or only whitespace. The fields are read in `connectionFields` order, and
 * only these: every other rule is the dialog's and the provider's. The one ordered open check reads it over every
 * engine's record before an open that may connect (`assertOpenable` in ./open-check).
 */
export function requiredSecretOf(config: FieldRuleSpec, values: DialogFieldValues): string | undefined {
  for (const field of config.connectionFields) {
    const required = config.fieldRules?.[field]?.required;
    if (required === undefined || !isSecretField(config, field)) continue;
    if (!connectionFieldShown(config, field, values)) continue;
    if (blankForRequired(config, field, valueOf(values, field))) return required;
  }
  return undefined;
}

/** A declared host reading (`connection.hostReading`) with each form's pattern compiled once. */
export interface HostReading {
  readonly forms: readonly { readonly pattern: RegExp; readonly host: string }[];
  /** The sentence a text no form reads is refused with. */
  readonly refusal: string;
}

/** `stated` with each pattern compiled, frozen; null where the declaration states none. */
export function compileHostReading(stated: HostReadingForm | null): HostReading | null {
  if (stated === null) return null;
  return Object.freeze({
    forms: Object.freeze(
      stated.forms.map(({ pattern, host }) =>
        Object.freeze({ pattern: new RegExp(pattern.source, pattern.flags), host }),
      ),
    ),
    refusal: stated.refusal,
  });
}

/**
 * The host `text` names under `reading`, an engine's declared reading of a host stated as a name of its own, such as an
 * account identifier or its URL: the text trimmed and lower-cased, read by the first form whose pattern matches it into
 * the form's template with the pattern's groups put in as `String.prototype.replace` writes them; null where no form
 * reads it. The host is the template written for the match alone, so a pattern that does not anchor both ends never
 * keeps the text around its match. The connection dialog reads it to refuse a text no form reads before anything is
 * sent, to draw the host under the Host field and to tell whether a paste names the host the box names
 * (src/hooks/use-connection-form.ts); the open check reads it to hold the host a form reads to the host rule, and
 * leaves a text no form reads to the package, whose own open refuses it (./open-check); the billed compute reading
 * reads the host it names (`recordResumesBilledCompute` in ./client-capabilities).
 */
export function readHostName(reading: HostReading, text: string): string | null {
  const lower = text.trim().toLowerCase();
  for (const { pattern, host } of reading.forms) {
    const match = pattern.exec(lower);
    if (match === null) continue;
    // The replace writes the template in place of the match; what it keeps before and after the match is cut off.
    const written = lower.replace(pattern, host);
    const after = lower.length - match.index - match[0].length;
    return written.slice(match.index, written.length - after);
  }
  return null;
}

/** The hint the dialog draws under the Host field for a text `reading` reads, or undefined where it reads none. */
export function hostReadingHint(reading: HostReading, text: string): string | undefined {
  const host = readHostName(reading, text);
  return host === null ? undefined : `Studio connects to ${host}.`;
}
