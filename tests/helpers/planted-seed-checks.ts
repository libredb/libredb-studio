/**
 * The seed checks of a planted package engine (`acmeseedcheck`, whose manifest names `acmeSeedCheck` at
 * `connection.connectionString.seedCheck`), as a package's function table would export them, and the edit that names
 * one. Each answers a list of refusals of the SDK's form, `{ field, sentence }`, or fails in one stated way.
 *
 * - `admitting` answers no refusal, so the entry loads.
 * - `refusing` answers the refusals it is given, in their order.
 * - `throwing` throws the value it is given, an `Error` or any other value.
 * - `writingInto` writes into one part of what it was handed, the record, its `fields` or a list inside them, so it
 *   throws there, each being Studio's frozen copy.
 *
 * `counting` (tests/helpers/planted-request-readers.ts) wraps a check so a case reads every call's `this` and arguments.
 */
import type { SeedCheckEntry, SeedRefusal } from "@libredb/provider-sdk/calls";
import type { EditableEngine } from "./package-catalog";

/** The name the planted engine's manifest states at its seed check slot. */
export const PLANTED_SEED_CHECK = "acmeSeedCheck";

/** Names `PLANTED_SEED_CHECK` as the engine's seed check. */
export function namingSeedCheck(engine: EditableEngine): void {
  engine.connection.connectionString = {
    ...(engine.connection.connectionString as Record<string, unknown> | undefined),
    seedCheck: PLANTED_SEED_CHECK,
  };
}

/** A check that admits every entry. */
export function admitting(): readonly SeedRefusal[] {
  return [];
}

/** A check that answers `refusals` for every entry. */
export function refusing(...refusals: SeedRefusal[]): () => readonly SeedRefusal[] {
  return () => refusals.map((refusal) => ({ ...refusal }));
}

/** A check that throws `value`. */
export function throwing(value: unknown): () => never {
  return () => {
    throw value;
  };
}

/** Where `writingInto` writes: the record it was handed, its `fields`, or the list at a field of them. */
export type HandedPart = "record" | "fields" | "list";

/**
 * A check that writes into `part` of what it was handed and then admits the entry: in a module, which runs in strict
 * mode, the write into a frozen object throws, so the check throws there and never answers.
 */
export function writingInto(part: HandedPart, field: string): (entry: SeedCheckEntry) => readonly SeedRefusal[] {
  return (entry) => {
    const fields = entry.fields as Record<string, unknown>;
    if (part === "record") (entry as unknown as Record<string, unknown>).extra = 1;
    else if (part === "fields") fields.extra = 1;
    else (fields[field] as unknown[]).push("written");
    return [];
  };
}
