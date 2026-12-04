/**
 * Every language pack's goal rules, one table keyed by verifier id (#1821), and the core's one entry to the rules
 * provider packages' curated readings state.
 *
 * `goal-verifier.ts` merges the table with the core's rules into the table `goalOf` reads. It imports only the
 * languages' `verifiers.ts`, so loading a module language's rule loads no adapter, admission module or cluster reading.
 * A language that adds a rule adds its record to the list here, and an id two owners both claim fails at load.
 *
 * `servedDeclaredGoalRule` (`./declared-verifiers.ts`) answers a rule a curated reading of the installed catalog states,
 * which `goal-verifier.ts` reads after its own table; it reads the installed catalog's statement language data, and
 * through it the admission of each served language, when it is first asked.
 */

import { mergeDisjoint } from "../disjoint-merge";
import { KUBECTL_GOAL_RULES } from "./kubectl/verifiers";
import { MONGO_GOAL_RULES } from "./mongo/verifiers";

export { servedDeclaredGoalRule } from "./declared-verifiers";

export const LANGUAGE_GOAL_RULES = mergeDisjoint([KUBECTL_GOAL_RULES, MONGO_GOAL_RULES], "LANGUAGE_GOAL_RULES");
