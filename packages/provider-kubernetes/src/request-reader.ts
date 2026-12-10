/**
 * The reader of kubectl's text request form, at the function table's slot
 * `/statementLanguageData/agent/request/reader`: Studio calls it on its server, synchronously, for every agent request
 * the form admits (no longer than its 4,096 characters, not blank), before anything is sent.
 *
 * It is the legacy agent admission less the length the form holds: the console's own reader (`readKubectlRun`), so
 * the agent and the editor refuse the same lines, plus the agent's own refusal of Studio's paging line, since a paged
 * read lets a model walk past the row cap one page at a time; it narrows instead. A paging line under a statement that
 * cannot page is refused in the agent's words too, never the console's, which point at the list form of a get.
 *
 * An admitted line answers its identity: the parsed statement (command, flags by name with their values as written,
 * positional arguments in order) and its page, null, as JSON with every object's keys in code-unit order, so
 * `-n shop -l app=a` and `-l app=a --namespace=shop` are one read and `-n shop` and `-n web` are two. Studio's repair
 * fingerprint is the SHA-256 of `kubectl:` and that identity, which is byte for byte the legacy fingerprint's text. A
 * line the parser refuses in one of its constant sentences answers that sentence's code (`KUBECTL_SENTENCE_CODES`),
 * declared with legacy's sentence byte for byte; any other refused line answers the code of the rule it broke, the
 * legacy admission's codes, declared with one sentence naming the rule. Every code is a refusal the language data
 * declares with its sentence (`readerRefusals.answered` in the manifest), which quotes no part of the line. A throw
 * stays a throw: it is a defect, which Studio answers with the declared `failed` refusal and logs.
 *
 * Not the boundary. The boundary is the request policy on the final method and path, and RBAC; this is what lets the
 * model read the reason it was refused.
 */
import type { RequestReading } from "@libredb/provider-sdk/calls";
import { readKubectlRun } from "./paging";
import type { KubectlSentenceKey } from "./parse";

/**
 * The code the reader answers for each of the parser's constant sentences: the key's words joined by hyphens. Each is
 * declared in the manifest with its sentence byte for byte, so a refusal in one reads exactly the rule legacy named,
 * with no word of the line in it. Four of them (empty, no-command, follow, one-type) are also a rule's own code, as
 * that sentence was the only one legacy wrote for its rule. A stored code is never renamed.
 */
export const KUBECTL_SENTENCE_CODES: Readonly<Record<KubectlSentenceKey, string>> = Object.freeze({
  empty: "empty",
  noCommand: "no-command",
  follow: "follow",
  oneType: "one-type",
  typeSpelling: "type-spelling",
  outputFormat: "output-format",
  watchListOnly: "watch-list-only",
  watchOutput: "watch-output",
  labelColumnsOutput: "label-columns-output",
  namesAcrossNamespaces: "names-across-namespaces",
  namesWithSelector: "names-with-selector",
  getNeedsType: "get-needs-type",
  typeNameForm: "type-name-form",
  typeNameMixed: "type-name-mixed",
  describeOne: "describe-one",
  logsTarget: "logs-target",
  logsSelectorAndName: "logs-selector-and-name",
  logsContainerArgument: "logs-container-argument",
  logsContainerAndAll: "logs-container-and-all",
  sinceBoth: "since-both",
  tail: "tail",
  limitBytes: "limit-bytes",
  since: "since",
  sinceTime: "since-time",
  container: "container",
  namespace: "namespace",
  requestTimeout: "request-timeout",
  watchWindow: "watch-window",
  labelColumns: "label-columns",
  labelColumnsCount: "label-columns-count",
  selector: "selector",
  topArguments: "top-arguments",
  topSortBy: "top-sort-by",
  eventsArguments: "events-arguments",
  eventsFor: "events-for",
  eventsTypes: "events-types",
  noArguments: "no-arguments",
  apiGroup: "api-group",
  verbs: "verbs",
  apiResourcesOutput: "api-resources-output",
  explainTarget: "explain-target",
  apiVersion: "api-version",
  canIArguments: "can-i-arguments",
  canIList: "can-i-list",
  canIVerb: "can-i-verb",
  nonResourceUrl: "non-resource-url",
  subresource: "subresource",
});

/**
 * JSON with every object's keys in code-unit order, so the text does not depend on the order in which the parser
 * built the object's keys; arrays keep their order, since positional arguments and list flags are ordered.
 */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : entry,
  );
}

/** One line read to its identity, or to the code of the rule that refuses it. */
export function readKubectlAgentRequest(text: string): RequestReading {
  const run = readKubectlRun(text);
  if (!run.ok) {
    if (run.sentence !== undefined) return { admitted: false, refusal: KUBECTL_SENTENCE_CODES[run.sentence] };
    return { admitted: false, refusal: run.code === "paging-clause" ? "agent-paging" : run.code };
  }
  if (run.page !== undefined) return { admitted: false, refusal: "agent-paging" };
  return { admitted: true, identity: stableJson({ statement: run.statement, page: null }) };
}
