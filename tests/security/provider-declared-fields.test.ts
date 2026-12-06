/**
 * No bundled engine's form declares a required secret (FND-2 slice 6, docs/SECURITY.md control 3.41): a `fieldRules`
 * entry with `required` on a field the storage classification calls secret. The open check's refusal of a blank one,
 * before anything is opened, is held on planted engine records in tests/unit/lib/db/open-check.test.ts, and a bundled
 * declarer would need its own cases here.
 *
 * The census that built every shipped type-id through the factory's `createDatabaseProvider` and walked each provider
 * for the fields its engine does not receive, and the refusal of a field the engine refuses before the build, went
 * with the legacy factory in M18a (#3204): a provider package's open is handed the fields its context states.
 */
import { describe, expect, test } from "bun:test";
import { type ConnectionField } from "@/lib/db/connection-fields";
import { CONNECTION_FORM } from "@/lib/db/connection-form";
import { CONNECTION_FIELDS as FIELD_CLASS } from "@/lib/storage/secret-fields";
import { legacyRows } from "../helpers/legacy-rows";

/** Every declared required secret of every bundled form entry, as `type.field`. */
const REQUIRED_SECRETS: readonly string[] = Object.entries(legacyRows(CONNECTION_FORM)).flatMap(([type, config]) =>
  config.connectionFields.flatMap((field) => {
    const sentence = config.fieldRules?.[field]?.required;
    // Every bundled engine's field is one of core's: no bundled declaration declares a field of its own.
    if (sentence === undefined || FIELD_CLASS[field as ConnectionField] !== "secret") return [];
    return [`${type}.${field}`];
  }),
);

describe("a connection whose declared required secret is blank is refused by name before the provider is built (FND-2 slice 6b)", () => {
  test("no bundled engine declares a required secret, so the refusal is held on planted engine records", () => {
    expect(REQUIRED_SECRETS).toEqual([]);
  });
});
