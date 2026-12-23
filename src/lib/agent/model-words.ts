/**
 * The words the model gives a tool, as the ledger takes them (#3890): scrubbed of the connection's secrets once, where
 * they are recorded. The text of a turn is scrubbed while it is written (`AnswerTextWriter`).
 *
 * A statement stays as it is. The database was sent these very words, or the editor is offered them, and a short
 * password can be a part of a column's name.
 */
import { type ProviderTextScrub, scrubProviderText } from "@/lib/db/operations/provider-text";
import type { AgentRunNarrative } from "./run-service";
import type { AgentEvidenceReference, AgentReportClaim } from "./types";

/**
 * The members of a recommendation that are not its words: Studio's or a package's own word, what is applied, and the
 * citations, of which `cited` scrubs the model's part.
 */
const NO_WORDS: ReadonlySet<string> = new Set(["kind", "change", "statement", "evidence"]);

export function scrubModelWords(scrub: ProviderTextScrub, event: AgentRunNarrative): AgentRunNarrative {
  const words = (text: string): string => scrubProviderText(scrub, text);
  /** `value` with each text in it scrubbed, however deep: a declared card names its own fields and groups them. */
  const each = <Value>(value: Value): Value => {
    if (typeof value === "string") return words(value) as Value;
    if (Array.isArray(value)) return value.map(each) as Value;
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([name, member]) => [name, each(member)])) as Value;
  };
  /** The citations with the place in a result scrubbed, which is the model's own words. What is cited stays named. */
  const cited = (evidence: AgentReportClaim["evidence"]): AgentReportClaim["evidence"] => {
    const scrubbed = (reference: AgentEvidenceReference): AgentEvidenceReference =>
      reference.locator === undefined ? reference : { ...reference, locator: words(reference.locator) };
    const [first, ...rest] = evidence;
    return [scrubbed(first), ...rest.map(scrubbed)];
  };
  switch (event.kind) {
    case "report-composed":
      return {
        ...event,
        claims: event.claims.map(({ claim, evidence }) => ({ claim: words(claim), evidence: cited(evidence) })),
      };
    case "statement-drafted":
      return { ...event, rationale: words(event.rationale) };
    case "recommendation":
      return {
        ...(Object.fromEntries(
          Object.entries(event).map(([name, value]) => [name, NO_WORDS.has(name) ? value : each(value)]),
        ) as typeof event),
        evidence: cited(event.evidence),
      };
    case "declared-evidence":
      return { ...event, values: each(event.values) };
    case "call-declined":
      return event.detail === undefined ? event : { ...event, detail: words(event.detail) };
    case "answer-composed": {
      const { presentation } = event;
      if (presentation.kind === "table") return event;
      const spec = { ...presentation.spec, caption: words(presentation.spec.caption) };
      return { ...event, presentation: { ...presentation, spec } };
    }
    default:
      return event;
  }
}
