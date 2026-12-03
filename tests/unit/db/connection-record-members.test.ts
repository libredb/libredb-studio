/**
 * Core's stored connection record and the SDK's names for it: every member core's storage classification names
 * (`CONNECTION_FIELDS` in src/lib/storage/secret-fields.ts, one per member of `DatabaseConnection`) is a connection
 * field of the contract's vocabulary or a member of a stored connection that is no field (`connectionRecordMember`),
 * the read roots among them. The validator refuses a field an engine declares for itself under any of those names, so
 * this holds that the two enums cover every name core reads itself, and a member added to the record type without
 * its name in the SDK fails here. It holds the same for the members a listed connection carries beyond the record, the
 * server markers core sets in code and reads back (`literal`, `kubernetesSecret` and the rest): an engine's field under
 * one of those names would be read as the marker.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { GovernedConnection } from "@/lib/governance/visible";
import { CONNECTION_FIELDS } from "@/lib/storage/secret-fields";
import type { DatabaseConnection } from "@/lib/types";

const SCHEMA = JSON.parse(
  readFileSync(
    path.resolve(import.meta.dir, "../../../packages/provider-sdk/src/manifest/manifest.schema.json"),
    "utf8",
  ),
) as { readonly $defs: Readonly<Record<string, { readonly enum?: readonly string[] }>> };

const enumOf = (name: string): readonly string[] => SCHEMA.$defs[name]?.enum ?? [];

/**
 * Every member a listed connection carries beyond `DatabaseConnection`: the managed payload's own members and the server
 * markers core sets in code and reads back off the connection (`ManagedConnection` in src/lib/seed/types.ts,
 * `GovernedConnection` in src/lib/governance/visible.ts). Typed over the string keys of `GovernedConnection`, so a
 * member added to either type fails `bun run typecheck` here until it is listed; the symbol-keyed literal-file marker
 * is no name a field can take.
 */
const LISTED_CONNECTION_MEMBERS: Record<
  Exclude<Extract<keyof GovernedConnection, string>, keyof DatabaseConnection>,
  true
> = {
  roles: true,
  mcp: true,
  literal: true,
  kubernetesSecret: true,
  sharedWithNonAdminRoles: true,
  access: true,
  grantLevel: true,
};

describe("the names of a stored connection", () => {
  test("every member of core's stored connection record is a field name or a record member of the SDK schema", () => {
    const named = new Set([...enumOf("fieldName"), ...enumOf("connectionRecordMember")]);

    expect(Object.keys(CONNECTION_FIELDS).filter((member) => !named.has(member))).toEqual([]);
    // The record members are no field: a name in both enums would be both.
    const fields = new Set(enumOf("fieldName"));
    expect(enumOf("connectionRecordMember").filter((member) => fields.has(member))).toEqual([]);
    // Read roots are a member core reads itself, as the agent credential is, and no field.
    expect(enumOf("connectionRecordMember")).toEqual(expect.arrayContaining(["agentUser", "agentReadRoots"]));
    // The managed payload's two members outside the record type are named too.
    expect(enumOf("connectionRecordMember")).toEqual(expect.arrayContaining(["roles", "mcp"]));
  });

  test("every member a listed connection carries beyond the record, a server marker included, is a record member of the SDK schema", () => {
    const members = new Set(enumOf("connectionRecordMember"));

    expect(Object.keys(LISTED_CONNECTION_MEMBERS).filter((member) => !members.has(member))).toEqual([]);
  });
});
