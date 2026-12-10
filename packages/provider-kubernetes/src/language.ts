/**
 * The words kubectl is written in, as the manifest's language data states them (`agent.text.writtenIn`): the sentence
 * agent mode states after "Write every statement in" and a statement plan after "Write it in", the one fact about how a
 * statement is written that its prompt carries for this engine.
 *
 * Pure. It is built from the console's own command table, so it names every command and flag the parser takes;
 * language.test.ts holds the manifest's text equal to what this writes, so the data and the table cannot drift. Ported
 * from the legacy provider's labels, whose `statementLanguage` it was.
 */
import { KUBECTL_COMMAND_TABLE } from "./commands";

/** Two statements the sentence gives as examples: a list, and one object's description. */
export const KUBECTL_STATEMENT_EXAMPLES: readonly [string, string] = Object.freeze([
  "kubectl get pods -n shop",
  "kubectl describe deployment/web -n shop",
]) as readonly [string, string];

/** A command as a usage line writes it: its words, its arguments, then each flag of its column, in brackets. */
function usage(command: (typeof KUBECTL_COMMAND_TABLE)[number]): string {
  return [command.command, command.arguments, ...command.flags.map((flag) => `[${flag}]`)]
    .filter((part) => part !== "")
    .join(" ");
}

/** The written-in sentence, built from the command table, so every command and flag the parser takes is named. */
export function kubectlStatementLanguage(): string {
  const usages = KUBECTL_COMMAND_TABLE.map(usage).join(", ");
  return `the kubectl command this editor runs: exactly one read-only command per run, written as kubectl writes it, optionally after kubectl, with no pipe, no redirect, no second command and no connection flag such as --context, --kubeconfig or --token, because the connection decides the cluster and the identity; the commands are ${usages}; get reads one resource type per statement, never get all or TYPE,TYPE; -o takes wide, name, json or yaml, never jsonpath or custom-columns; logs reads the latest lines and never follows; every command that writes or runs code (apply, delete, edit, patch, scale, exec, port-forward and the rest) is refused; for example ${KUBECTL_STATEMENT_EXAMPLES[0]} or ${KUBECTL_STATEMENT_EXAMPLES[1]}`;
}
