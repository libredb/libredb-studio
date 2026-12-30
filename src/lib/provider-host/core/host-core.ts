/**
 * The host core instance, part of the provider host core.
 *
 * `createHostCore` answers what a composition root installs once per process (src/lib/provider-host/instance.ts): the
 * core's console calls, its tree, source, key scan, edit, content and upload calls, its maintenance calls, its monitoring
 * calls, its health call, its Test Connection check call and its agent reading call in a frozen object, and nothing else.
 * `executeCall` is bound to a page budget of `LARGE_PAGE_SLOTS` slots the core creates for itself
 * (src/lib/provider-host/core/page-budget.ts), so the process holds one page budget as it holds one core, and
 * `descriptions` is its one description budget (src/lib/provider-host/core/description-budget.ts), of as many objects
 * as this process's heap has room for, which the reader of a bulk description takes room of; `cancelCall`,
 * `endScopeCall` and `transactionCall` pump nothing and are the console's own functions, `treeCall`, `sourceCall`,
 * `keyScanCall`, `editCall`, `contentCall` and `uploadCall` are the object facets' own (src/lib/provider-host/core/objects.ts), `maintenanceRunCall`
 * and `maintenancePreviewCall` are the maintenance facets' own (src/lib/provider-host/core/maintenance.ts), and
 * `panelCall` and `poolStatsCall` are the monitoring facets' own and `healthCall` the mandatory health call's
 * (src/lib/provider-host/core/monitoring.ts), and `testConnectionCheckCall` is the Test Connection check's
 * (src/lib/provider-host/core/test-connection.ts), and `agentReadingCall` is the agent reading's
 * (src/lib/provider-host/core/curated-reading.ts). The page budget is not exposed: it is reached only through the core's
 * execute. `answerBudget` is the budget of the answers held as text (src/lib/provider-host/core/answer-budget.ts), which
 * their own takers take room from, so the process holds one of it too, whichever route's bundle answers.
 *
 * Next.js bundles instrumentation apart from every route handler, and each bundle holds its own copy of Studio's error
 * classes. The core answers records and constructs no class, so the
 * functions installed by the instrumentation bundle serve a route bundle as well as its own copy would. What a caller
 * tests with `instanceof`, the error classes and the ports that read them (`HostCallPorts`), stays the caller's and is
 * built by the caller per call, so the instance holds no port and no logger. The open tables and the teardown stay the
 * factory's, per bundle, since the factory is part of the npm package and needs no core.
 */
import { getHeapStatistics } from "node:v8";
import { type AnswerBudget, ANSWERS_MAX_BYTES, createAnswerBudget } from "./answer-budget";
import { type AgentCalls, agentReadingCall } from "./curated-reading";
import { type ConsoleCalls, consoleCalls } from "./console";
import { createDescriptionBudget, type DescriptionBudget, objectsAtOnce } from "./description-budget";
import { type MaintenanceCalls, maintenancePreviewCall, maintenanceRunCall } from "./maintenance";
import { healthCall, type MonitoringCalls, panelCall, poolStatsCall } from "./monitoring";
import { contentCall, editCall, keyScanCall, type ObjectsCalls, sourceCall, treeCall, uploadCall } from "./objects";
import { createPageBudget, LARGE_PAGE_SLOTS } from "./page-budget";
import { createRowBudget, type RowBudget } from "./row-budget";
import { type TestConnectionCalls, testConnectionCheckCall } from "./test-connection";

/**
 * The host core one process holds: the core's console calls, on its page budget, its tree, source, key scan, edit,
 * content and upload calls, its maintenance calls, its monitoring calls, its health call, its Test Connection check call and its agent
 * reading call, its description budget, the budget of the answers held as text, and that of the large rows on their way
 * into one.
 */
export type HostCore = ConsoleCalls &
  ObjectsCalls &
  MaintenanceCalls &
  MonitoringCalls &
  TestConnectionCalls &
  AgentCalls & {
    readonly answerBudget: AnswerBudget;
    readonly rowBudget: RowBudget;
    readonly descriptions: DescriptionBudget;
  };

/**
 * A new host core instance, with a page, an answer, a row and a description budget of its own, frozen, for a
 * composition root to install.
 */
export function createHostCore(): HostCore {
  return Object.freeze({
    ...consoleCalls(createPageBudget(LARGE_PAGE_SLOTS)),
    treeCall,
    sourceCall,
    keyScanCall,
    editCall,
    contentCall,
    uploadCall,
    maintenanceRunCall,
    maintenancePreviewCall,
    panelCall,
    poolStatsCall,
    healthCall,
    testConnectionCheckCall,
    agentReadingCall,
    answerBudget: createAnswerBudget(ANSWERS_MAX_BYTES),
    rowBudget: createRowBudget(),
    descriptions: createDescriptionBudget(objectsAtOnce(getHeapStatistics().heap_size_limit)),
  });
}
