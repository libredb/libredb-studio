/**
 * The etcdctl command language in plan mode's words (#1089, spec 6.3).
 *
 * Pure. `etcdStatementLanguage()` is what plan mode states verbatim after "Write it in", the one fact about how a
 * statement is written that its prompt carries per engine, so it carries the subset: one command per run, the reads
 * plan mode may draft with the flags the parser takes, read from the parser's own table so the two cannot drift, how a
 * prefix row is read, two examples, and that every write is the user's to type. The package's
 * tests/unit/labels.test.ts parses each example with `commands.ts` and classifies it with `guard.ts`. The provider's
 * other labels are the manifest's presentation.
 */
import { ETCD_COMMAND_TABLE, type EtcdCommandKind } from "./commands";

/**
 * The most rows a drafted read asks for: Studio's default row limit, which the legacy sentence read from Studio's
 * core and the package states since it imports nothing of Studio's.
 */
export const ETCD_DRAFTED_LIMIT = 500;

/**
 * The read commands of spec 5.1.3 that plan mode drafts, in the order of the parser's table. `txn` is left
 * out: it reads only while neither branch writes, so it is named with the writes as the user's to type, and
 * every draft stays one line.
 */
export const ETCD_DRAFTED_READS: readonly EtcdCommandKind[] = [
  "get",
  "watch",
  "lease-timetolive",
  "lease-list",
  "member-list",
  "endpoint-status",
  "endpoint-health",
  "alarm-list",
  "auth-status",
  "user-list",
  "user-get",
  "role-list",
  "role-get",
];

/** The two reads the sentence gives as examples: a prefix group's keys, and the members read without the leader. */
export const ETCD_STATEMENT_EXAMPLES: readonly [string, string] = [
  "get /app/config/ --prefix --limit=50",
  "member list --consistency=s",
];

/** A command as etcdctl's help writes it: its words, its arguments, then each flag the parser takes, in brackets. */
function usage(command: (typeof ETCD_COMMAND_TABLE)[number]): string {
  const parts = [...command.words];
  if (command.arguments !== "") parts.push(command.arguments);
  for (const flag of command.flags) parts.push(`[${flag}]`);
  return parts.join(" ");
}

/** Spec 6.3's sentence, built from the parser's table, so a command or a flag the parser takes is named here too. */
export function etcdStatementLanguage(): string {
  const usages = ETCD_COMMAND_TABLE.filter((command) => ETCD_DRAFTED_READS.includes(command.kind))
    .map(usage)
    .join(", ");
  return `the etcdctl command this editor runs: exactly one command per run, written as etcdctl writes it, with no pipe, no redirect, no second command and no connection flag such as --endpoints or --cacert, because the connection decides where a command runs and as whom; plan mode drafts only a read, one of ${usages}, with --limit at most ${ETCD_DRAFTED_LIMIT}; a key-prefix row such as /app/config/* is read with get /app/config/ --prefix, never with a * in the key; for example ${ETCD_STATEMENT_EXAMPLES[0]} or ${ETCD_STATEMENT_EXAMPLES[1]}; a txn and every write (put, del, lease grant, lease revoke, lease keep-alive) is typed by the user in the editor and never drafted`;
}
