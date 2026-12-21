/**
 * The read operation of a statement language an engine declares as data: one generic descriptor, built from the
 * language's data alone, whose id is `<language>.query.read`, the id a language's read has always had, so the audit
 * action, the policy and the MCP answers keep naming it as they did.
 *
 * Its facts are those of every model-written statement read: R1, a data read, heavy, a statement the model writes, no
 * dry run, no approval and no capability required. Its input is one statement, admitted by the language's one
 * admission (`composeDeclaredAdmission`), whose refusal is the declared sentence at the path `statement`; the object is
 * strict, so a stray `sql` key is refused.
 *
 * The one admission of a declared language answers its declared request form first, the SDK's
 * (`admitDeclaredRequest` in `@libredb/provider-sdk/manifest`), and then, where the form names its package's reader,
 * the reader's answer for a request the form admitted (`readPackageRequest` in src/lib/provider-host/package-functions.ts,
 * bound by `servedLanguageAdmission` in ./served-language-data.ts only for a language its engine's grant reviewed). The
 * descriptor and the agent's server pack (src/lib/agent/languages/declared-server.ts) are composed from the same
 * admission, so agent mode, MCP's statement fence and the run's input schema answer every request alike.
 *
 * The verification marker is one engine-neutral constant, the same for every declared language: no code reads a
 * descriptor's boundary text, and the review of each engine's boundary is its grant register row, which reviews the
 * language data by its digest.
 */
import {
  admitDeclaredRequest,
  type ComposedAgentRequestForm,
  type ComposedStatementLanguageData,
  type DeclaredRequestRefusal,
  declaredRequestIdentity,
} from "@libredb/provider-sdk/manifest";
import { z } from "zod";
import type { PackageRequestReading } from "@/lib/provider-host/package-functions";
import type { RegistrableOperationDescriptor } from "./types";

/** The one admission of a declared language: a request's refusal, and an admitted request's repair identity. */
export interface DeclaredAdmission {
  /** The refusal `text` meets, or null where it is admitted. */
  admit(text: string): DeclaredRequestRefusal | null;
  /** The repair identity of an admitted `text`, or null where it is refused. */
  identity(text: string): string | null;
}

/**
 * The one admission of a language whose request form is `form`, read by `reader` where the form names a package's
 * reader: a request's refusal is the form's, and, for a request the form admits, the reader's declared refusal where
 * it refuses it; an admitted request's identity is the reader's, or, with no reader, the form's
 * (`declaredRequestIdentity`). The reader is never handed a request the form refuses.
 *
 * @throws {Error} A host defect: a form that names a reader handed none, or a reader handed with a form that names none.
 */
export function composeDeclaredAdmission(
  form: ComposedAgentRequestForm,
  reader: ((text: string) => PackageRequestReading) | null,
): DeclaredAdmission {
  if (reader === null) {
    // A text form always names its reader.
    if (form.kind === "text" || form.reader !== undefined) {
      throw new Error(
        "composeDeclaredAdmission: the request form names a package reader, and no reader was handed for it.",
      );
    }
    return Object.freeze({
      admit: (text: string) => admitDeclaredRequest(form, text),
      identity: (text: string) => declaredRequestIdentity(form, text),
    });
  }
  if (form.reader === undefined) {
    throw new Error("composeDeclaredAdmission: a reader was handed for a request form that names no package reader.");
  }
  return Object.freeze({
    admit(text: string): DeclaredRequestRefusal | null {
      const refusal = admitDeclaredRequest(form, text);
      if (refusal !== null) return refusal;
      const reading = reader(text);
      return reading.admitted ? null : { code: reading.refusal.code, message: reading.refusal.sentence };
    },
    identity(text: string): string | null {
      if (admitDeclaredRequest(form, text) !== null) return null;
      const reading = reader(text);
      return reading.admitted ? reading.identity : null;
    },
  });
}

/** The verification marker of every data-declared language's read. */
const DECLARED_LANGUAGE_VERIFICATION = Object.freeze({
  reviewedBy: "Declared statement language admission review (#2585)",
  boundary:
    "A data-declared statement language: the provider reads every request with its own reader before it sends " +
    "anything, and the engine's structural boundary bounds what it sends; the engine's grant register row reviewed " +
    "that boundary together with the digest of the language data. The declared request form is the agent's " +
    "admission, which tells the model why a request was refused before anything is sent, not the boundary.",
  verifiedOn: "2026-11-27",
});

/**
 * The read operation of the statement language `data` states, its statement admitted by `admission`.
 *
 * @throws {Error} Naming the language, for data with no agent part, since agent mode sends such a language nothing.
 */
export function declaredLanguageReadDescriptor(
  data: ComposedStatementLanguageData,
  admission: DeclaredAdmission,
): RegistrableOperationDescriptor {
  const { agent } = data;
  if (agent === null) {
    throw new Error(
      `The statement language ${data.name} states no agent part, so agent mode sends it no statement to read.`,
    );
  }
  const form = agent.request;
  return {
    id: `${data.name}.query.read`,
    riskClass: 1,
    accessLevel: "data-read",
    requiredCapabilities: [],
    resourceCost: "heavy",
    supportsDryRun: false,
    requiresApproval: false,
    modelStatement: true,
    inputSchema: z
      .strictObject({ statement: z.string().min(1).max(form.maxCharacters) })
      .superRefine((value, context) => {
        const refusal = admission.admit(value.statement);
        if (refusal !== null) context.addIssue({ code: "custom", path: ["statement"], message: refusal.message });
      }),
    verification: DECLARED_LANGUAGE_VERIFICATION,
  };
}
