/**
 * The texts the kubectl editor grammar is measured over (tests/unit/grammar.test.ts), each once, in this order:
 * - the seeds of the lines the package's readers are checked over (tests/helpers/reader-corpus.ts): the statements of
 *   the legacy admission, parse, lexer, paging and refusals tests;
 * - the legacy generators' texts, the tree click, Generate Command and the row actions over their paths
 *   (tests/fixtures/legacy-generators.json);
 * - the statement examples the language's written-in sentence gives (`KUBECTL_STATEMENT_EXAMPLES`);
 * - the lexer test's lines (tests/unit/console/lexer.test.ts), texts across lines, and every value-taking global flag
 *   before the command, in each form it is written in: alone with its value next, with `=` and attached to its value,
 *   each as a text's first word, after the prompt and after `kubectl`, then quoted, and at the end of a line continued
 *   on the next.
 */
import { KUBECTL_STATEMENT_EXAMPLES } from "../../src/language";
import { KUBECTL_VALUE_GLOBAL_FLAGS } from "../../src/lexer";
import generators from "../fixtures/legacy-generators.json" with { type: "json" };
import { READER_CORPUS } from "./reader-corpus";

/** The lexer test's lines and the edge texts the grammar's states are entered by. */
const EDGE_TEXTS: readonly string[] = [
  "$ kubectl get pods -n shop -l 'app=web' # note",
  "$ kubectl get pods -l 'app=web' $x # note",
  "kubectl -n shop get pods",
  "kubectl -A get pods",
  'kubectl "-n" shop get pods',
  "kubectl '--namespace' shop get pods",
  "kubectl -n=shop get pods",
  "kubectl -- get pods",
  "kubectl -- -x get pods",
  "get pods | head",
  "get pods\nget nodes",
  "kubectl \\\nget pods",
  "kubectl 'get",
  "get pods -l 'a\nb'",
  'get pods -l "a\nb"',
  "'kubectl' get",
  "kube\\ctl get",
  "kubectl'x' get pods",
  "% get pods",
  "%get pods",
  "$ $ get pods",
  "$get pods",
  "get$",
  "kubectl kubectl get pods",
  "kubectl -n -x get pods",
  "kubectl -n shop -x get pods",
  "- get pods",
  "get pods -n shop # a comment\n# another",
  "kubectl get pods \\\n  -n shop \\\n  -l app=web",
  "kubectl -n \\\nshop get pods",
  "get pods -o json\r\n# note",
  "get pods\r# note",
  'get "pods" -n "$ shop"',
  'get pods -l "a=$"',
  'get pods -l "a`b"',
  "get pods ; get nodes",
  "kubectl --as-group=dev get pods",
  "kubectl --as-groupx get pods",
  "kubectl --as-foo get pods",
  "kubectl --usernamex get pods",
  "kubectl -nshop get pods",
  "kubectl -v=3 get pods",
  "$get pods",
  "$x get pods",
  "kubectl $x get pods",
  "-n $x get pods",
  "| get pods",
  "kubectl ; get pods",
  "get`x pods",
  "kubectl a`b get pods",
  "-n a`b get pods",
  "kubectl - get pods",
];

/** Each value-taking global flag before the command, in each form it is written in. */
function valueFlagTexts(): string[] {
  const texts: string[] = [];
  for (const flag of KUBECTL_VALUE_GLOBAL_FLAGS) {
    // In each state before the command: a text's first word, after the prompt, and after `kubectl`.
    for (const lead of ["kubectl ", "", "$ "])
      texts.push(`${lead}${flag} value get pods`, `${lead}${flag}=value get pods`, `${lead}${flag}value get pods`);
    texts.push(`kubectl '${flag}' value get pods`, `kubectl ${flag} \\\nvalue get pods`, `kubectl ${flag}`);
  }
  return texts;
}

/** The legacy generators' texts, each path's tree click, Generate Command and row actions. */
function generatorTexts(): string[] {
  const texts: string[] = [];
  for (const row of generators.rows) texts.push(row.table, row.select, ...Object.values(row.rowActions));
  return texts;
}

/** The grammar's corpus: every text once, at its first place. */
export const GRAMMAR_CORPUS: readonly string[] = Object.freeze([
  ...new Set([
    ...READER_CORPUS.seeds,
    ...generatorTexts(),
    ...KUBECTL_STATEMENT_EXAMPLES,
    ...EDGE_TEXTS,
    ...valueFlagTexts(),
  ]),
]);
