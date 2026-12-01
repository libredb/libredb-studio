/**
 * Core's stored connection record and the SDK's names for it: every member core's storage classification names
 * (`CONNECTION_FIELDS` in src/lib/storage/secret-fields.ts, one per member of `DatabaseConnection`) is a connection
 * field of the contract's vocabulary, a seed-only field name or a member of a stored connection that is no field
 * (`connectionRecordMember`). The validator refuses a field an engine declares for itself under any of those names, so
 * this holds that the three enums cover every name core reads itself, and a member added to the record type without
 * its name in the SDK fails here.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CONNECTION_FIELDS } from "@/lib/storage/secret-fields";

const SCHEMA = JSON.parse(
  readFileSync(
    path.resolve(import.meta.dir, "../../../packages/provider-sdk/src/manifest/manifest.schema.json"),
    "utf8",
  ),
) as { readonly $defs: Readonly<Record<string, { readonly enum?: readonly string[] }>> };

const enumOf = (name: string): readonly string[] => SCHEMA.$defs[name]?.enum ?? [];

describe("the names of a stored connection", () => {
  test("every member of core's stored connection record is a field name, a seed-only name or a record member of the SDK schema", () => {
    const named = new Set([
      ...enumOf("fieldName"),
      ...enumOf("seedOnlyFieldName"),
      ...enumOf("connectionRecordMember"),
    ]);

    expect(Object.keys(CONNECTION_FIELDS).filter((member) => !named.has(member))).toEqual([]);
    // The record members are no field: a name in two of the enums would be both.
    const fields = new Set([...enumOf("fieldName"), ...enumOf("seedOnlyFieldName")]);
    expect(enumOf("connectionRecordMember").filter((member) => fields.has(member))).toEqual([]);
    // The managed payload's two members outside the record type are named too.
    expect(enumOf("connectionRecordMember")).toEqual(expect.arrayContaining(["roles", "mcp"]));
  });
});
