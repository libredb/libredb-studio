/**
 * The operation of a curated reading a statement language declares as data (`statementLanguageData.agent.readings`):
 * one generic descriptor per reading, built from the reading alone, whose id is `<language>.<reading id>.read`.
 *
 * Its facts are those of every declared reading: R1, a data read, since the model writes its input and the input
 * reaches the engine; the reading's own `cost`; no dry run, no approval, no capability required; and no model
 * statement, since the reading is the package's, which composes what it sends, so it is never a statement read
 * (`isStatementReadOperation`) and never an answer `present_answer` takes.
 *
 * Its input is composed from the reading's stated fields and its language's one admission (`declaredReadingInput`): a
 * strict object of the fields in their order, a required field required, a `dnsLabel` field held to the SDK's own
 * pattern (`AGENT_DNS_LABEL_PATTERN`), a `text` field to 1 to its `maxLength` code units and the SDK's rule of one value
 * (`fieldValueFault`), and a `request` field to the language's admission (`servedLanguageAdmission` in
 * ./served-language-data.ts), its declared request form and then the package's reader the form names, the admission
 * the language's statement read takes, so a request the language refuses is refused in the language's declared
 * sentence and the package's reading is never handed one. So it admits no more than the host core's request check
 * admits (`checkAgentReadingRequest`), and a model's call outside it is refused `INVALID_TOOL_INPUT` before the policy
 * pipeline or the package is reached. A refusal names the field and never the value written for it. The descriptor and
 * the reading's agent tool read one schema per reading object and admission.
 *
 * The verification marker is one engine-neutral constant, the same for every declared reading: the review of each
 * engine's boundary is its grant register row, which reviews the language data, readings included, by its digest.
 */
import { AGENT_DNS_LABEL_PATTERN, fieldValueFault } from "@libredb/provider-sdk/calls";
import type { AgentCuratedReading, AgentReadingField } from "@libredb/provider-sdk/manifest";
import { z } from "zod";
import type { DeclaredAdmission } from "./declared-language-read";
import type { RegistrableOperationDescriptor } from "./types";

/** A DNS label, read with the SDK's own pattern. */
const DNS_LABEL = new RegExp(AGENT_DNS_LABEL_PATTERN);

/**
 * The schema of one value of `field`, a field of `owner` (a phrase naming the reading or the card, read only by a
 * defect's message), its refusals naming the field and never the value: the one rule of a value the model writes for a
 * curated reading's input field and for a recommendation card's rationale (`declared-card.ts` in
 * src/lib/agent/languages).
 */
export function declaredFieldSchema(
  owner: string,
  field: Pick<AgentReadingField, "name" | "maxLength"> & { readonly kind: "text" | "dnsLabel" },
): z.ZodType<string> {
  const named = JSON.stringify(field.name);
  if (field.kind === "dnsLabel") {
    return z.string({ error: `${named} must be text.` }).regex(DNS_LABEL, {
      error: `${named} must be a DNS label: 1 to 63 lower-case letters, digits or hyphens, starting and ending with a letter or a digit.`,
    });
  }
  return z.string({ error: `${named} must be text.` }).superRefine((value, context) => {
    const fault = fieldValueFault(owner, field, value);
    if (fault === "not-value") {
      context.addIssue({
        code: "custom",
        message: `${named} must be 1 to ${String(field.maxLength)} characters that are not all blank.`,
      });
    } else if (fault === "character") {
      context.addIssue({
        code: "custom",
        message: `${named} must hold no control character, line or paragraph separator or bidi format character.`,
      });
    }
  });
}

/**
 * The schema of a value of `field`, a `request` field, read by `admission`, the language's one admission: the value
 * must be text, and a text the admission refuses is refused at the field's path in the refusal's declared sentence,
 * which quotes no byte of the request.
 */
function requestFieldSchema(field: Pick<AgentReadingField, "name">, admission: DeclaredAdmission): z.ZodType<string> {
  const named = JSON.stringify(field.name);
  return z.string({ error: `${named} must be text.` }).superRefine((value, context) => {
    const refusal = admission.admit(value);
    if (refusal !== null) context.addIssue({ code: "custom", message: refusal.message });
  });
}

/** Each composed input, by the reading object and then the admission it was composed from. */
const INPUTS = new WeakMap<
  AgentCuratedReading,
  WeakMap<DeclaredAdmission, z.ZodType<Readonly<Record<string, string>>>>
>();

/**
 * The input of `reading`, a curated reading of a language whose one admission is `admission`: a strict object of its
 * stated fields in their order, a required field required, each value held to its field's rule as the module's comment
 * says; composed once per reading object and admission.
 */
export function declaredReadingInput(
  reading: AgentCuratedReading,
  admission: DeclaredAdmission,
): z.ZodType<Readonly<Record<string, string>>> {
  let byAdmission = INPUTS.get(reading);
  if (byAdmission === undefined) {
    byAdmission = new WeakMap();
    INPUTS.set(reading, byAdmission);
  }
  let input = byAdmission.get(admission);
  if (input === undefined) {
    const owner = `the curated reading ${JSON.stringify(reading.id)}`;
    const shape = Object.fromEntries(
      reading.input.map((field) => {
        const schema =
          field.kind === "request"
            ? requestFieldSchema(field, admission)
            : declaredFieldSchema(owner, { name: field.name, kind: field.kind, maxLength: field.maxLength });
        return [field.name, field.required ? schema : schema.optional()];
      }),
    );
    input = z.strictObject(shape) as unknown as z.ZodType<Readonly<Record<string, string>>>;
    byAdmission.set(admission, input);
  }
  return input;
}

/** The verification marker of every declared reading. */
const DECLARED_READING_VERIFICATION = Object.freeze({
  reviewedBy: "Declared curated reading review (#3072)",
  boundary:
    "A curated reading a data-declared statement language states: the model writes only the values of its stated " +
    "fields, each checked before the package is called, and the package composes what it sends from them on the " +
    "engine's read-only statement session; the engine's grant register row reviewed the reading together with the " +
    "digest of the language data, and the reading's own row ceiling and the run's bytes bound its answer.",
  verifiedOn: "2026-12-06",
});

/**
 * The operation of `reading`, a curated reading the statement language `language` states, whose one admission is
 * `admission`.
 */
export function declaredReadingDescriptor(
  language: string,
  reading: AgentCuratedReading,
  admission: DeclaredAdmission,
): RegistrableOperationDescriptor {
  return {
    id: `${language}.${reading.id}.read`,
    riskClass: 1,
    accessLevel: "data-read",
    requiredCapabilities: [],
    resourceCost: reading.cost,
    supportsDryRun: false,
    requiresApproval: false,
    inputSchema: declaredReadingInput(reading, admission),
    verification: DECLARED_READING_VERIFICATION,
  };
}
