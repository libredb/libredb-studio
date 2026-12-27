/** What the two routes answer that a person chooses schemas or databases from. Shared by the server and the panel. */
import type { AgentLeftOutKind } from "./types";

/** One container of a list. */
export interface AgentListedContainer {
  readonly path: readonly string[];
  /** The session is in it. */
  readonly isDefault?: true;
}

/** What lies directly below `parent`, which is empty for the top level, or why that could not be listed. */
export type AgentContainerListing =
  | {
      readonly parent: readonly string[];
      readonly containers: readonly AgentListedContainer[];
      /** How many more there are than the answer had room to name. */
      readonly notNamed?: number;
    }
  | { readonly parent: readonly string[]; readonly failure: string };

/** How many relations of each kind a container holds, in the engine's order and words, or why it was not counted. */
export type AgentContainerCounts =
  | { readonly container: readonly string[]; readonly kinds: readonly AgentLeftOutKind[] }
  | { readonly container: readonly string[]; readonly failure: string };
