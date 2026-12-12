/**
 * One form for a grant: an engine's `grants` member in a provider manifest
 * (libredb-studio-plugins/sdk/src/manifest/manifest.schema.json, `$defs.engineGrant`) holds `grants` and `reasons` in the
 * form the grant register defines for a row (packages/grant-register/src/register.schema.json, `$defs.grants` and
 * `$defs.reasons`), but for the sixteen members a grant may leave out where it grants nothing for them (#3253): each is
 * optional in the manifest and refuses its none by its shape, and the SDK's composer (`composeEngineGrant`) writes it
 * at its absent reading before the register reads the row, so a first-party manifest's grant reads as the register row
 * that states every member.
 *
 * The manifest schema restates the register's form rather than referring to it, since the SDK reads no file of
 * Studio's; its renderer names every object with properties by a `$defs` entry, so the register's two inline objects
 * are `grantMaskingExemptColumns` and `grantAgentCredential` there, its `text` and `keyword` are `grantText` and
 * `grantKeyword`, and the agent reading, the keyword sequence and the redaction are named too
 * (`grantAgentReading`, `grantKeywordSequence`, `grantRedaction`), so each renders as the formatter writes it. This test
 * resolves each schema's `#/$defs/...` references and holds the two forms deep-equal, descriptions included, but for
 * the keywords that make the sixteen optional, so a member, a bound or a word changed on one side fails here by its JSON
 * Pointer.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseGrantRegister } from "@libredb/grant-register";
import registerSchema from "@libredb/grant-register/register.schema.json";
import { type AbsentReadingMember, absentReading } from "@libredb/provider-sdk/absent-readings";
import { manifestEngineGrants, manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { admittedFor, admittedManifest, packageRow } from "../../helpers/package-catalog";
import { sdkSchemaFile } from "../../helpers/sdk-files";

/** The repository root. */
const ROOT = path.resolve(import.meta.dir, "../../..");

/**
 * The members of a grant a manifest may leave out where it grants nothing for them, each read at its absent reading
 * (#3253). The list is closed: a member added here is one a reviewer chose to read at its none.
 */
const LEFT_OUT = [
  "singleWriterFile",
  "maskingExemptColumns",
  "exposable",
  "statementRead",
  "hostPathFields",
  "agentCredential",
  "statementLanguage",
  "agentReadings",
  "catalogReadCommandShaped",
  "servesOneSession",
  "agentExecution",
  "confirmExemptForms",
  "decidesAlone",
  "languageSha256",
  "connectionFieldClasses",
  "metadataEndpoint",
] as const;

/**
 * The members a manifest's grant states, each with a none that loosens what the row grants, or no restrictive value,
 * in the register's order.
 */
const KEPT = [
  "writeReach",
  "readsFileAccessPosture",
  "deniedFileAccessRefusal",
  "readRootsRequired",
  "agentCredentialForm",
  "metadataReadChangesState",
  "agentCredentialRequired",
  "opensLocalFile",
  "serverLevelWithoutDatabase",
  "sshTunnel",
  "ownWords",
  "redaction",
  "readsSqlText",
  "grammarSha256",
] as const;

/** The absent reading of grant member `member`. */
const readingOf = (member: string): unknown =>
  absentReading(`engines[].grants.grants.${member}` as AbsentReadingMember);

const MANIFEST_SCHEMA = JSON.parse(readFileSync(sdkSchemaFile(), "utf8")) as Schema;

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

/** A grant form's claims as `forms` resolves them. */
type ResolvedClaims = { properties: Record<string, Record<string, unknown>>; required: string[]; description: string };

/**
 * `form`'s claims with what makes the sixteen optional set aside: each one's `const`, `minItems`, `type` and
 * `description`, the `required` list and the description of the claims.
 */
function beyondTheOptional(form: { grants: unknown; reasons: unknown }) {
  const grants = structuredClone(form.grants) as Partial<ResolvedClaims>;
  for (const member of LEFT_OUT) {
    const property = grants.properties?.[member];
    if (property === undefined) continue;
    for (const keyword of ["const", "minItems", "type", "description"]) delete property[keyword];
  }
  delete grants.required;
  delete grants.description;
  return { grants, reasons: form.reasons };
}

/** Whether the resolved property `property` refuses `none` by its shape: `const` true, `minItems` 1, or no null type. */
function refusesByShape(property: Record<string, unknown>, none: unknown): boolean {
  if (none === false) return property.type === "boolean" && property.const === true;
  if (Array.isArray(none)) return property.type === "array" && property.minItems === 1;
  if (none === null) return typeof property.type === "string" && property.type !== "null";
  return false;
}

describe("the manifest's grant form", () => {
  test("the manifest's grant form is the register's row form but for the sixteen members a grant may leave out: each is outside the manifest's required list and refuses its none by shape, and nothing else differs", () => {
    const { manifest, register, required } = forms(MANIFEST_SCHEMA, registerSchema as Schema);
    const manifestClaims = manifest.grants as ResolvedClaims;
    const registerClaims = register.grants as ResolvedClaims;
    const planted = structuredClone(MANIFEST_SCHEMA) as {
      $defs: Record<string, { properties: Record<string, { enum: unknown[] }> }>;
    };
    planted.$defs.grantClaims?.properties.writeReach?.enum.pop();
    const drifted = forms(planted as Schema, registerSchema as Schema);

    expect(Object.keys(manifestClaims.properties).length).toBe(LEFT_OUT.length + KEPT.length);
    expect(manifestClaims.required).toEqual([...KEPT]);
    expect(manifestClaims.required).toEqual(
      registerClaims.required.filter((member) => !(LEFT_OUT as readonly string[]).includes(member)),
    );
    expect(registerClaims.required).toEqual(Object.keys(registerClaims.properties));
    expect(
      LEFT_OUT.filter((member) => !refusesByShape(manifestClaims.properties[member] ?? {}, readingOf(member))),
    ).toEqual([]);
    expect(differences(beyondTheOptional(manifest), beyondTheOptional(register), "")).toEqual([]);
    expect(required).toEqual(["grants"]);
    expect(differences(beyondTheOptional(drifted.manifest), beyondTheOptional(drifted.register), "")).toEqual([
      "/grants/properties/writeReach/enum/2",
    ]);
  });

  test("a manifest grant of the fewest members becomes the register row that states every member, the sixteen at their absent readings, in the register's order, and the register's reader admits it", () => {
    const full = packageRow({ name: "acme-fewest", version: "1.0.0", digest: "sha256:0" }, "acmefewest").grants;
    const fewest = Object.fromEntries(KEPT.map((member) => [member, full[member]]));
    const manifest = admittedManifest("acmefewest", (engine) => {
      (engine as Record<string, unknown>).grants = { grants: fewest };
    });
    const pkg = admittedFor("acme-fewest", manifest);
    const rows = manifestGrantRows(pkg, manifest);
    const [row] = rows;
    if (row === undefined) throw new Error("the planted manifest of acmefewest answers no row");
    const registerOrder = Object.keys(
      (registerSchema as { $defs: { grants: { properties: object } } }).$defs.grants.properties,
    );

    expect(rows).toHaveLength(1);
    expect(Object.keys(row.grants)).toEqual(registerOrder);
    expect(LEFT_OUT.map((member): unknown[] => [member, row.grants[member]])).toEqual(
      LEFT_OUT.map((member) => [member, readingOf(member)]),
    );
    expect(row).toEqual(packageRow(pkg, "acmefewest"));
    const reviewed = parseGrantRegister([row], []).rowFor({ package: row.package, engine: "acmefewest" });
    expect(reviewed?.grants).toEqual(row.grants);
  });

  test("each engine's grant composed, its reasons kept, in the manifest's order, and an engine that states none left out", () => {
    const full = packageRow({ name: "acme-composed", version: "1.0.0", digest: "sha256:0" }, "acmecomposed").grants;
    const fewest = Object.fromEntries(KEPT.map((member) => [member, full[member]]));
    const reasons = { writeReach: "Read-only by structure: the planted package writes nothing." };
    const manifest = admittedManifest("acmecomposed", (engine) => {
      (engine as Record<string, unknown>).grants = { grants: fewest, reasons };
    });
    const [granted] = manifest.engines;
    if (granted === undefined) throw new Error("the planted manifest of acmecomposed states no engine");
    const ungranted: Record<string, unknown> = { ...granted, id: "acmeungranted" };
    delete ungranted.grants;
    const both = {
      ...manifest,
      engines: [ungranted as unknown as typeof granted, granted, { ...granted, id: "acmesecond" }],
    };
    const registerOrder = Object.keys(
      (registerSchema as { $defs: { grants: { properties: object } } }).$defs.grants.properties,
    );

    const answered = manifestEngineGrants(both);
    expect(answered.map(({ engine }) => engine)).toEqual(["acmecomposed", "acmesecond"]);
    for (const { grants, reasons: kept } of answered) {
      expect(Object.keys(grants)).toEqual(registerOrder);
      expect(LEFT_OUT.map((member): unknown[] => [member, grants[member]])).toEqual(
        LEFT_OUT.map((member) => [member, readingOf(member)]),
      );
      expect(KEPT.map((member): unknown[] => [member, grants[member]])).toEqual(
        KEPT.map((member) => [member, full[member]]),
      );
      expect(kept).toEqual(reasons);
    }
    // A grant that states no reasons answers none.
    const plain = admittedManifest("acmeplain", (engine) => {
      (engine as Record<string, unknown>).grants = { grants: fewest };
    });
    expect(manifestEngineGrants(plain).map((answer) => "reasons" in answer)).toEqual([false]);
    // The register rows are the same answers, each keyed by the package.
    const key = { name: "acme-composed", version: "1.0.0", digest: "sha256:0" };
    expect(manifestGrantRows(key, both)).toEqual([
      { package: key, engine: "acmecomposed", grants: answered[0]?.grants, reasons },
      { package: key, engine: "acmesecond", grants: answered[1]?.grants, reasons },
    ]);
  });

  test("the manifest's grant is read by one function", () => {
    // A second reader of an authored grant would read a left-out member as undefined: core reads a manifest's grant
    // through manifestGrantRows alone, which composes it, and the packed library's load check reads one kept member.
    const tracked = execFileSync("git", ["ls-files", "src", "scripts", "bin", "vscode-extension/src"], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\n")
      .filter((file) => /\.(?:[cm]?[jt]sx?)$/.test(file));
    const reading = /\bgrants\??\.grants\b|\bcomposeEngineGrant\(/;
    const readers = tracked.filter((file) => reading.test(readFileSync(path.join(ROOT, file), "utf8")));
    const loadCheck = readFileSync(path.join(ROOT, "scripts/check-lib-load.mjs"), "utf8");
    const membersRead = [...loadCheck.matchAll(/\bgrants\??\.grants\??\.([A-Za-z]+)/g)].map(([, member]) => member);

    expect(readers).toEqual(["scripts/check-lib-load.mjs", "src/lib/provider-host/manifest-grants.ts"]);
    expect([...new Set(membersRead)]).toEqual(["opensLocalFile"]);
  });
});
