/**
 * The census helpers the tests of what the browser reads of an engine share: its client facts
 * (tests/unit/db/client-engine-facts.test.ts) and the client catalog `GET /api/engines` serves
 * (tests/api/engines.test.ts). The committed declarations are read here, in the tests only, and a language's text is
 * read by one sentence rule, so both censuses hold the same texts absent.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { entriesOf } from "./shipped-engines";
import type { ClientDeclaration } from "@/lib/db/engine-catalog/projection";

const DECLARATIONS_DIR = path.resolve(import.meta.dir, "../../src/lib/db/engine-declarations");

/** Every committed declaration, read whole from its file. */
export function committedDeclarations(): ClientDeclaration[] {
  return entriesOf(DECLARATIONS_DIR)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(path.join(DECLARATIONS_DIR, file), "utf8")) as ClientDeclaration);
}

/** A marker generated at run time by `randomUUID`. */
export const MARKER = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/** Every string leaf of `value`. */
export function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap((inner) => stringsOf(inner));
}

/**
 * Every string leaf of `value` of at least four words: a sentence. A shorter leaf of a language's text is a noun phrase
 * or a fill fragment ("the broker", " rows and "), which a connection form may state in its own words.
 */
export function sentencesOf(value: unknown): string[] {
  return stringsOf(value).filter((text) => text.trim().split(/\s+/).length >= 4);
}
