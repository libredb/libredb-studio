/**
 * The filler of a declared agent text and the reader of a stored declared recommendation card: engine-neutral rules
 * over words a server composed, holding no language's agent, MCP or request-form data, so the browser's timeline
 * (src/components/agent/timeline.ts) loads them without reaching a composer of a declared language
 * (tests/unit/lib/client-import-graph.test.ts holds that). The composers (`declared-client.ts`, `declared-server.ts`,
 * `declared-mcp.ts`, `declared-readings.ts`, `declared-execution.ts`, `declared-card.ts`) fill their texts here too, so
 * a declared text is written by one rule wherever it is read.
 *
 * Client-safe: it imports the SDK's types and its reader of a card's values (`readAgentCardValues`), never its
 * validator.
 */
import { type AgentCardValues, readAgentCardValues } from "@libredb/provider-sdk/calls";
import type { AgentCardField, AgentRecommendationCard, AgentText } from "@libredb/provider-sdk/manifest";
import { type AgentDeclaredRecommendation, type AgentRunEvent, isStudioRecommendation } from "../types";

/**
 * `text` written out: a string as it stands, and parts joined with nothing between them, each fill replaced by its
 * value in `values`.
 *
 * @throws {Error} Naming the fill, where a part names a value `values` does not hold. Validated data never does, since
 * the manifest validator refuses a fill its text does not take, so this is a host defect and never an empty string.
 */
export function fillAgentText(text: AgentText, values: Readonly<Record<string, string>>): string {
  if (typeof text === "string") return text;
  return text
    .map((part) => {
      if (typeof part === "string") return part;
      if (!Object.hasOwn(values, part.fill)) {
        throw new Error(
          `The agent text names the fill ${JSON.stringify(part.fill)}, which Studio was not handed for it.`,
        );
      }
      return values[part.fill] as string;
    })
    .join("");
}

/**
 * The values a recommendation card's texts are filled with, by path, from `values`, what the SDK's reader of a card's
 * values read for `fields`, the card's fields: each leaf written, by its path, its value; and each group whose fields
 * are all leaves, by its path, written by Studio's one rule: each leaf in its stated order as its name, a space and its
 * value, a leaf not written as its name and `unset`, joined by a comma and a space, or `unset` alone where no leaf is
 * written. A leaf not written fills no text, which the manifest validator holds of every text a card states
 * (`AGENT_CARD_TEXT_FILLS`). The one filler of a card's values: the server's recorded and prior progress texts and the
 * browser's quoted line read it.
 */
export function declaredCardFills(
  fields: AgentRecommendationCard["fields"],
  values: AgentCardValues,
): Readonly<Record<string, string>> {
  const fills: Record<string, string> = {};
  const walk = (level: readonly AgentCardField[], held: AgentCardValues, prefix: string): void => {
    for (const field of level) {
      const path = `${prefix}${field.name}`;
      const value = Object.hasOwn(held, field.name) ? held[field.name] : undefined;
      if (field.kind !== "group") {
        if (typeof value === "string") fills[path] = value;
        continue;
      }
      const group = (value ?? {}) as AgentCardValues;
      const leaves = field.fields as readonly AgentCardField[];
      walk(leaves, group, `${path}.`);
      if (leaves.every((leaf) => leaf.kind !== "group")) {
        const written = leaves.map((leaf) => [
          leaf.name,
          Object.hasOwn(group, leaf.name) ? group[leaf.name] : undefined,
        ]);
        fills[path] = written.every(([, leafValue]) => leafValue === undefined)
          ? "unset"
          : written
              .map(([name, leafValue]) => `${name} ${typeof leafValue === "string" ? leafValue : "unset"}`)
              .join(", ");
      }
    }
  };
  walk(fields, values, "");
  return Object.freeze(fills);
}

/** How a declared card reads a stored recommendation of a word none of Studio's own cards records. */
type DeclaredCardEventReading =
  | { readonly kind: "declared"; readonly fills: Readonly<Record<string, string>> }
  | { readonly kind: "undeclared" };

/** The stored members of a declared card's event beside the card's own fields. */
const CARD_EVENT_MEMBERS: ReadonlySet<string> = new Set(["kind", "atMs", "change", "rationale", "evidence"]);

/**
 * How `card`, the card a run's language states or undefined where it states none, reads `event`, a stored
 * recommendation: null for one of Studio's own cards (`isStudioRecommendation`), which its own arm reads, and otherwise
 * as `readDeclaredCardWord` reads it. The provider SDK refuses Studio's words to a declared card
 * (`agent-card-change-studio`), so no card of a word of Studio's is ever read here. The one rule of a stored card's
 * reading: the server reads it with the card the installed catalog's language states (`declaredCardPriorProgress` in
 * `./declared-card.ts`), and the timeline with the run's engine's card words.
 */
export function readDeclaredCardEvent(
  card: Pick<AgentRecommendationCard, "change" | "fields"> | undefined,
  event: Extract<AgentRunEvent, { kind: "recommendation" }>,
): DeclaredCardEventReading | null {
  return isStudioRecommendation(event) ? null : readDeclaredCardWord(card, event);
}

/**
 * How `card` reads `event`, a stored recommendation of a word none of Studio's own cards records: `declared`, with the
 * fills of its values (`declaredCardFills`), where the card's word is the event's and the card reads the event's other
 * members (`readAgentCardValues`), and `undeclared` where it does not.
 */
export function readDeclaredCardWord(
  card: Pick<AgentRecommendationCard, "change" | "fields"> | undefined,
  event: AgentDeclaredRecommendation,
): DeclaredCardEventReading {
  if (card !== undefined && event.change === card.change) {
    const candidate = Object.fromEntries(Object.entries(event).filter(([member]) => !CARD_EVENT_MEMBERS.has(member)));
    const read = readAgentCardValues(card, candidate);
    return read.kind === "read"
      ? { kind: "declared", fills: declaredCardFills(card.fields, read.values) }
      : { kind: "undeclared" };
  }
  return { kind: "undeclared" };
}
