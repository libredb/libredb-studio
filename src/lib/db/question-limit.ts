/**
 * What a question to the agent can be limited to on an engine: read from the engine's record alone, by the route that
 * takes a choice and by whoever offers one. It imports no agent module, so the catalog the browser is served can state
 * it.
 *
 * A limit is offered only where Studio can hold a request to it, which it can where it can tell the tables a request
 * names: in SQL, which it reads itself, and in a language an engine declares as data whose package reads the names of a
 * request (its `inventoryCheck`). In any other language a request could read what the question was not to be about.
 */
import { composeObjectModel, type EngineDeclaration } from "@libredb/provider-sdk/manifest";
import { declaredLevels } from "@/lib/db/object-kinds";
import type { EngineRecord } from "@/lib/db/server-catalog";
import type { ContainerLevelSpec } from "@/lib/db/types";

/** What of an engine's record decides it. */
export interface QuestionLimitRecord extends Pick<EngineRecord, "statementLanguageData"> {
  readonly declaration: Pick<EngineDeclaration, "objects" | "editor">;
  readonly grants: Pick<EngineRecord["grants"], "statementLanguage">;
}

export type QuestionLimit =
  | {
      readonly kind: "levels";
      /** The levels a question can be limited to, outermost first. */
      readonly levels: readonly ContainerLevelSpec[];
      /** What a question without a limit reads: every container, or those of the session's own only. */
      readonly reads: "all" | "default";
    }
  | {
      readonly kind: "none";
      /** It has no levels, it lists nothing for the agent, or Studio cannot tell which tables its requests name. */
      readonly why: "no-levels" | "not-listed" | "names-not-read";
    };

/** What a question on `engine` can be limited to, or why it cannot be. */
export function questionLimitOf(engine: QuestionLimitRecord): QuestionLimit {
  const { objects } = engine.declaration;
  const model = objects === undefined ? undefined : composeObjectModel(objects);
  const levels = model === undefined ? [] : declaredLevels(model);
  if (levels.length === 0) return { kind: "none", why: "no-levels" };
  const scope = model?.agentWalkScope?.mode;
  if (scope === "none") return { kind: "none", why: "not-listed" };
  if (!readsNames(engine)) return { kind: "none", why: "names-not-read" };
  return { kind: "levels", levels, reads: scope === "session-default" ? "default" : "all" };
}

/** Whether Studio can tell the tables a request on `engine` names: a run's, and a statement a question only suggests. */
function readsNames({ declaration, grants, statementLanguageData: data }: QuestionLimitRecord): boolean {
  if (data !== null && grants.statementLanguage === data.name) {
    const request = data.agent?.request;
    return request?.kind === "text" && request.inventoryCheck !== undefined;
  }
  return declaration.editor.language.queryLanguage === "sql";
}
