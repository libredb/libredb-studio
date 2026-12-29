/**
 * The schema block of a snapshot as a run is shown it, with everything the reading has to say about itself: the notes of
 * `schemaNotes` in the block of `schemaBlock`, at the window the agent is tested with.
 */
import { contextBudget } from "@/lib/agent/context/budget";
import { schemaBlock } from "@/lib/agent/context/schema-block";
import { AGENT_TESTED_WINDOW } from "@/lib/agent/context/window/ranges";
import { schemaNotes } from "@/lib/agent/context-snapshot";
import { type AgentInventoryNoun, TABLE_INVENTORY_NOUN } from "@/lib/agent/inventory-noun";
import type { AgentContextSnapshot } from "@/lib/agent/types";

export function schemaMessageOf(
  snapshot: AgentContextSnapshot,
  question: string,
  relayedBy: string,
  options: {
    readonly noun?: AgentInventoryNoun;
    readonly sampledFields?: boolean;
    readonly relations?: { readonly engineDeclares: boolean | undefined };
    readonly preface?: string;
    readonly window?: number;
  } = {},
): string {
  const noun = options.noun ?? TABLE_INVENTORY_NOUN;
  const { names, tables } = schemaBlock(
    snapshot,
    { text: question },
    {
      budget: contextBudget(options.window ?? AGENT_TESTED_WINDOW),
      relayedBy,
      noun,
      tools: true,
      ...(options.preface === undefined ? {} : { preface: options.preface }),
      notes: schemaNotes(snapshot, {
        noun,
        sampledFields: options.sampledFields === true,
        relations: options.relations ?? null,
      }),
    },
  );
  return tables === null ? names : `${names}\n${tables}`;
}
