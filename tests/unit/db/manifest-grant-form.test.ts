/**
 * One form for a grant (docs/providers/CONTRACT.md, clause M-84): an engine's `grants` member in a provider manifest
 * (packages/provider-sdk/src/manifest/manifest.schema.json, `$defs.engineGrant`) holds `grants` and `reasons` in
 * exactly the form the grant register defines for a row (packages/grant-register/src/register.schema.json,
 * `$defs.grants` and `$defs.reasons`), so a first-party manifest's grant reads as its register row with nothing
 * translated.
 *
 * The manifest schema restates the register's form rather than referring to it, since the SDK reads no file of
 * Studio's; its renderer names every object with properties by a `$defs` entry, so the register's two inline objects
 * are `grantMaskingExemptColumns` and `grantAgentCredential` there, its `text` and `keyword` are `grantText` and
 * `grantKeyword`, and the agent reading, the keyword sequence and the redaction are named too
 * (`grantAgentReading`, `grantKeywordSequence`, `grantRedaction`), so each renders as the formatter writes it. This test resolves each schema's `#/$defs/...` references and holds the two forms deep-equal,
 * descriptions included, so a member, a bound or a word changed on one side fails here by its JSON Pointer.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import registerSchema from "@libredb/grant-register/register.schema.json";

const MANIFEST_SCHEMA = JSON.parse(
  readFileSync(
    path.resolve(import.meta.dir, "../../../packages/provider-sdk/src/manifest/manifest.schema.json"),
    "utf8",
  ),
) as Schema;

type Schema = { readonly $defs: Readonly<Record<string, unknown>> };

/**
 * `node` with every `$ref` of `root`'s `#/$defs/<name>` form replaced by the definition it names, resolved in turn; a
 * schema beside a `$ref` keeps its own keywords, and a keyword both state is an error, so no keyword is lost.
 */
function resolved(root: Schema, node: unknown, pointer: string): unknown {
  if (Array.isArray(node)) return node.map((item, index) => resolved(root, item, `${pointer}/${index}`));
  if (typeof node !== "object" || node === null) return node;
  const { $ref, ...rest } = node as Record<string, unknown>;
  const own = Object.fromEntries(
    Object.entries(rest).map(([key, value]) => [key, resolved(root, value, `${pointer}/${key}`)]),
  );
  if ($ref === undefined) return own;
  const name = /^#\/\$defs\/([A-Za-z][A-Za-z0-9]*)$/.exec(String($ref))?.[1];
  if (name === undefined || !Object.hasOwn(root.$defs, name)) throw new Error(`${pointer}: an unresolved $ref`);
  const target = resolved(root, root.$defs[name], `/$defs/${name}`) as Record<string, unknown>;
  const both = Object.keys(own).filter((key) => key in target);
  if (both.length > 0) throw new Error(`${pointer}: ${both.join(", ")} stated beside the $ref and in its definition`);
  return { ...target, ...own };
}

/** The JSON Pointer of every place `left` and `right` differ, in document order. */
function differences(left: unknown, right: unknown, pointer: string, found: string[] = []): string[] {
  const isObject = (value: unknown) => typeof value === "object" && value !== null;
  if (!isObject(left) || !isObject(right) || Array.isArray(left) !== Array.isArray(right)) {
    if (JSON.stringify(left) !== JSON.stringify(right)) found.push(pointer);
    return found;
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    differences(a[key], b[key], `${pointer}/${key}`, found);
  }
  return found;
}

/** The manifest's grant form and the register's, each resolved: `grants` and `reasons`. */
function forms(manifest: Schema, register: Schema) {
  const engineGrant = resolved(manifest, manifest.$defs.engineGrant, "/$defs/engineGrant") as {
    properties: { grants: unknown; reasons: unknown };
    required: unknown;
  };
  return {
    manifest: { grants: engineGrant.properties.grants, reasons: engineGrant.properties.reasons },
    register: {
      grants: resolved(register, register.$defs.grants, "/$defs/grants"),
      reasons: resolved(register, register.$defs.reasons, "/$defs/reasons"),
    },
    required: engineGrant.required,
  };
}

describe("the manifest's grant form", () => {
  test("the manifest's grant form is the grant register's row form, member for member", () => {
    const { manifest, register, required } = forms(MANIFEST_SCHEMA, registerSchema as Schema);
    const planted = structuredClone(MANIFEST_SCHEMA) as {
      $defs: Record<string, { properties: Record<string, { enum: unknown[] }> }>;
    };
    planted.$defs.grantClaims?.properties.writeReach?.enum.pop();
    const drifted = forms(planted as Schema, registerSchema as Schema);

    expect(Object.keys((manifest.grants as { properties: object }).properties).length).toBeGreaterThan(20);
    expect(differences(manifest, register, "")).toEqual([]);
    expect(required).toEqual(["grants"]);
    expect(differences(drifted.manifest, drifted.register, "")).toEqual(["/grants/properties/writeReach/enum/2"]);
  });
});
