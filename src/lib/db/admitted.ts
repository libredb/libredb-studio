/**
 * The one reader of a fact a provider package's admission guarantees.
 *
 * The manifest's generated type states each member alone, so where an admission rule ties two members together (an
 * offer and its shape, a reference and the list it names, one of three texts), Studio's compiler sees a value that may
 * be absent although no admitted package leaves it out. `admitted` reads such a value by naming the rule that
 * guarantees it: one of the SDK's manifest validator rules (`SchemaRefusalRule`) or of its definition check of a
 * package module (`DefinitionRefusalRule`), so a rule the SDK drops stops compiling. It is no general assertion: with
 * no admission rule to name it cannot be called.
 *
 * Client-safe: it imports only the SDK's types.
 */
import type { DefinitionRefusalRule } from "@libredb/provider-sdk/calls";
import type { SchemaRefusalRule } from "@libredb/provider-sdk/manifest";

/** An admission rule of the provider SDK: a manifest validator rule, or a rule of its check of a package module. */
export type AdmissionRule = SchemaRefusalRule | DefinitionRefusalRule;

/**
 * `value`, which the admission rule `rule` guarantees for `subject`, a phrase naming what it was read of (`the engine
 * "acme"`).
 *
 * @throws {Error} A host defect naming the rule and the subject, where `value` is absent: admission refuses a package
 * that leaves it out, so an absent one reaching here is Studio's defect.
 */
export function admitted<T>(value: T | null | undefined, rule: AdmissionRule, subject: string): T {
  if (value === null || value === undefined) {
    throw new Error(`${subject} reached Studio without what the admission rule ${rule} guarantees: a host defect.`);
  }
  return value;
}
