/**
 * The words the model gives a tool, as the ledger takes them (#3890): scrubbed of the connection's secrets once, where
 * they are recorded. The text of a turn is scrubbed while it is written (`AnswerTextWriter`).
 *
 * A statement stays as it is. The database was sent these very words, or the editor is offered them, and a short
 * password can be a part of a column's name.
 */
import { type ProviderTextScrub, scrubProviderText } from "@/lib/db/operations/provider-text";
import type { AgentRunNarrative } from "./run-service";

/** The members of a recommendation that are not its words: Studio's or a package's own word, and what is applied. */
const NO_WORDS: ReadonlySet<string> = new Set(["kind", "change", "statement"]);

export function scrubModelWords(scrub: ProviderTextScrub, event: AgentRunNarrative): AgentRunNarrative {
  const words = (text: string): string => scrubProviderText(scrub, text);
  /** `from` with each text among its members scrubbed: a declared card names its own fields. */
  const each = <Members extends object>(from: Members): Members =>
    Object.fromEntries(
      Object.entries(from).map(([name, value]) => [
        name,
        typeof value === "string" && !NO_WORDS.has(name) ? words(value) : value,
      ]),
    ) as Members;
  switch (event.kind) {
    case "report-composed":
      return { ...event, claims: event.claims.map((claim) => ({ ...claim, claim: words(claim.claim) })) };
    case "statement-drafted":
      return { ...event, rationale: words(event.rationale) };
    case "recommendation":
      return each(event);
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
