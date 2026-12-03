/**
 * What an Oxia command is to the confirmation gate (SB2-4.1): the legacy vocabulary row's `read`, `refuse` and its
 * empty set of destructive operations, which the package's confirmation reader (`confirmation.ts`) answers by.
 *
 * Pure: the confirmation gate reads a command with it, with the parser the console runs, so what asks and what runs
 * are one parse of one text. v1 only reads (O1), so nothing asks; what the parser refuses, the editor refuses before
 * anything is sent. The gate knows no connection, so it reads with an empty context: a -a or -n that names another
 * connection is accepted here and refused by the console's run (SB2-12 D7).
 */
import { type OxiaRefusal, parseOxiaCommand } from "./commands";

/** The operations the confirmation gate asks about: none, because v1 only reads (O1). */
export const OXIA_DESTRUCTIVE_OPERATIONS: ReadonlySet<string> = Object.freeze(new Set<string>());

/** The parser's refusal record with the gate's empty context, which the confirmation reader answers by; undefined to send. */
export function oxiaGateRefusal(text: string): OxiaRefusal | undefined {
  const parsed = parseOxiaCommand(text, {});
  return parsed.ok ? undefined : parsed.refusal;
}

/** The vocabulary row's `refuse`: the parser with the gate's empty context; undefined to send. */
export function oxiaRefusal(text: string): string | undefined {
  return oxiaGateRefusal(text)?.message;
}

/** The vocabulary row's `read`: [verb] for a text oxiaRefusal accepts ("get", "list" or "range-scan"); undefined otherwise. */
export function readOxiaOperations(text: string): readonly string[] | undefined {
  const parsed = parseOxiaCommand(text, {});
  return parsed.ok ? [parsed.parsed.command.kind] : undefined;
}
