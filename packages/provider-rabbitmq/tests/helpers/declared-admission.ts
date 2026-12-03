/**
 * What Studio answers an agent or MCP request in rabbitread with, as the SDK's declared admission and the package's
 * reader decide it: the manifest's request form first (`admitDeclaredRequest`), then the reader the form names, through
 * the entry's function table, and the sentence the language data declares for the code either answers. The boundary
 * captures were recorded through Studio's legacy admission, so their tests hold this answer to the capture's.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { type AgentRequestForm, admitDeclaredRequest, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";

const manifest = manifestJson as unknown as ProviderManifest;
const form = manifest.engines[0]?.statementLanguageData?.agent?.request as Extract<
  AgentRequestForm,
  { kind: "json-object" }
>;

/** The declared answer of `request`: admitted with its identity, or refused with a declared code and sentence. */
export function declaredAdmission(
  request: string,
):
  | Extract<RequestReading, { admitted: true }>
  | { readonly admitted: false; readonly code: string; readonly sentence: string } {
  const refused = admitDeclaredRequest(form, request);
  if (refused !== null) return { admitted: false, code: refused.code, sentence: refused.message };
  const { reader, readerRefusals } = form;
  if (reader === undefined || readerRefusals === undefined) throw new Error("The request form names no reader.");
  const read = record.functions?.rabbitmq?.[reader] as (text: string) => RequestReading;
  const reading = read(request);
  if (reading.admitted) return reading;
  const declared = readerRefusals.answered.find(({ code }) => code === reading.refusal);
  if (declared === undefined) throw new Error(`The reader answered the undeclared code ${reading.refusal}.`);
  return { admitted: false, code: declared.code, sentence: declared.sentence };
}

/** The sentence the language data declares for a request that writes a key the form does not read (answer change A1). */
export const DECLARED_UNKNOWN_KEY: string = form.refusals.unknownKey.sentence;
