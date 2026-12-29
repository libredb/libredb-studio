/**
 * The queries of a turn that nobody ran (#3891): a plan's, a recommended change, and those in the answer's own text.
 *
 * What a query does to the data is read from what the server's classifier recorded, never decided again here: the
 * browser's own gate asks whether to confirm a query, which is another question.
 */
import type { AgentRunEvent, AgentSuggestedQuery } from "@/lib/agent/types";
import type { AgentTimelineItem } from "./timeline";
import type { AgentQueryEffect, AgentTurnFact, AgentTurnQuery } from "./turn-types";

type EventOf<K extends AgentRunEvent["kind"]> = Extract<AgentRunEvent, { kind: K }>;

/** One text for a query that differs only in its last semicolon and the space around it. */
export const sameQuery = (left: string, right: string): boolean => bare(left) === bare(right);
const bare = (statement: string): string => statement.trim().replace(/[\s;]+$/, "");

/** A card headed "Not run." needs no second line that says it. */
const notRun = (effect: AgentQueryEffect): readonly AgentTurnFact[] => (effect === "read" ? [{ kind: "not-run" }] : []);

function plannedEffect({ readOnly, guardApplicable, guardViolation }: EventOf<"plan-statement-drafted">) {
  if (readOnly) return "read";
  // Absent on a plan recorded before the field, when the guard read every plan.
  if (guardApplicable === false) return "unknown";
  return guardViolation === "NON_READ_STATEMENT" || guardViolation === "SIDE_EFFECT_KEYWORD" ? "change" : "unknown";
}

function plannedFacts(
  { identifiers, requestCheck }: EventOf<"plan-statement-drafted">,
  effect: AgentQueryEffect,
  schemaInPart: boolean,
): readonly AgentTurnFact[] {
  switch (identifiers.kind) {
    case "checked":
      return [
        { kind: "names-compared" },
        ...(identifiers.outside === undefined ? [] : [{ kind: "outside-names", names: identifiers.outside } as const]),
        ...(identifiers.unknownTables.length === 0
          ? []
          : [
              {
                kind: "unknown-names",
                names: identifiers.unknownTables,
                ...(schemaInPart ? { inPart: true as const } : {}),
              } as const,
            ]),
      ];
    case "no-inventory":
      return notRun(effect);
    case "not-applicable":
      return requestCheck === undefined ? [{ kind: "not-checked" }] : notRun(effect);
  }
}

/** `schemaInPart` is whether the schema its names were compared with left names out. */
export function plannedQuery(event: EventOf<"plan-statement-drafted">, schemaInPart: boolean): AgentTurnQuery {
  const effect = plannedEffect(event);
  return {
    statement: event.sql,
    effect,
    reason: null,
    refusal: event.requestCheck?.verdict === "refused" ? event.requestCheck.sentence : null,
    opens: true,
    facts: plannedFacts(event, effect, schemaInPart),
  };
}

export function suggestedQuery({ sql, effect }: AgentSuggestedQuery): AgentTurnQuery {
  return { statement: sql, effect, reason: null, refusal: null, opens: true, facts: notRun(effect) };
}

/**
 * A recommended change, or null where no installed package describes the card it was recorded under. `item` holds the
 * words of a package's own card, and `tried` the statements a reading of the same question already carried: a rewrite
 * among them was let through as a read, and of any other nobody recorded what it does.
 */
export function recommendedQuery(
  event: EventOf<"recommendation">,
  item: AgentTimelineItem,
  tried: readonly string[],
): AgentTurnQuery | null {
  if (item.quoted === undefined) return null;
  if (item.applySql === undefined) {
    const reason = `${item.headline}. ${item.detail}`;
    return { statement: item.quoted, effect: "change", reason, refusal: null, opens: false, facts: [] };
  }
  const statement = item.applySql;
  const read = event.change === "rewrite" && tried.some((other) => sameQuery(other, statement));
  const effect = event.change === "index" ? "change" : read ? "read" : "unknown";
  return { statement, effect, reason: event.rationale, refusal: null, opens: true, facts: notRun(effect) };
}
