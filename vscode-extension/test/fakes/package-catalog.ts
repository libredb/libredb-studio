// A served engine catalog holding one admitted provider package's engine, built in memory for the tests of engines/list
// and the channel's enabled set: the SDK's minimal manifest, read by path and never copied, with its engine id, display
// name and form changed, admitted by the host's validator, frozen as admission freezes it, and composed by the server
// catalog's composer as boot composes one. No file is written and no package is imported.
// The repository's own helper (tests/helpers/package-catalog.ts) reads import.meta.dir, which only Bun defines, so the
// unit leg, which runs under Node, has this one.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RegisterConnectionFieldClass, RegisterGrants } from "@/lib/grant-register";
import type { ProviderFunction, ProviderImpl } from "@libredb/provider-sdk/calls";
import {
  STUDIO_GRANT_REGISTER,
  UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
  UNGRANTED_SSH_TUNNEL_SENTENCE,
} from "@/lib/db/claim-grants";
import type { ServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { hostManifestValidator } from "@/lib/provider-host/admission";
import { manifestGrantRows } from "@/lib/provider-host/manifest-grants";
import { withManifestGrants } from "@/lib/provider-host/manifest-grants";
import { BUNDLED_LIST, bundledPackage, bundledPackages } from "../../../scripts/bundled-set.mjs";
import { sdkFixtureFile, sdkSchemaFile } from "./sdk-files";

const REPOSITORY_ROOT = join(__dirname, "..", "..", "..");
const SCHEMA_FILE = sdkSchemaFile();
const MINIMAL_MANIFEST_FILE = sdkFixtureFile("minimal-manifest.json");

/** The planted package engine's id: a fixture id, never one the bundled catalog serves. */
export const PACKAGE_ENGINE = "acmeform";

/** What the planted engine declares of its form, which engines/list must carry as declared. */
export const PACKAGE_FORM = Object.freeze({
  displayName: "Acme Form",
  hostLabel: "Server",
  hostHint: "The name or address of the Acme Form server.",
  hostPlaceholder: "acme.example",
  port: 7000,
});

/** `value` frozen with every object and array it holds, as admission freezes an admitted manifest. */
function deepFrozen<T>(value: T): T {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next !== "object" || next === null || Object.isFrozen(next)) continue;
    Object.freeze(next);
    pending.push(...Object.values(next));
  }
  return value;
}

/**
 * Every member of a register row's grants at its claim's restrictive value, and no declared connection field granted a
 * class looser than secret: the row `plantedPackageCatalog` adds where a case grants field classes. The repository's
 * own helper (tests/helpers/package-catalog.ts, `packageRow`) holds the same row and reads import.meta.dir, which only
 * Bun defines.
 */
const RESTRICTIVE_GRANTS: RegisterGrants = Object.freeze({
  writeReach: "open",
  readsFileAccessPosture: true,
  deniedFileAccessRefusal: UNGRANTED_DENIED_FILE_ACCESS_SENTENCE,
  singleWriterFile: false,
  readRootsRequired: true,
  agentCredentialForm: "none",
  maskingExemptColumns: null,
  exposable: false,
  statementRead: false,
  metadataReadChangesState: true,
  agentCredentialRequired: true,
  opensLocalFile: true,
  hostPathFields: Object.freeze([]),
  serverLevelWithoutDatabase: false,
  sshTunnel: UNGRANTED_SSH_TUNNEL_SENTENCE,
  agentCredential: null,
  statementLanguage: null,
  agentReadings: Object.freeze([]),
  catalogReadCommandShaped: false,
  servesOneSession: null,
  agentExecution: false,
  ownWords: "code-only",
  redaction: Object.freeze({ kind: "none" }),
  readsSqlText: true,
  confirmExemptForms: Object.freeze([]),
  decidesAlone: false,
  grammarSha256: null,
  languageSha256: null,
  connectionFieldClasses: Object.freeze([]),
  metadataEndpoint: false,
});

/**
 * The fields the planted engine declares for itself under `declaresFields`, one of each control and class, as the web
 * dialog's planted engine declares them (tests/helpers/planted-declared-fields.ts):
 *
 * - `tenantRegion`: a select, identity, granted identity by `DECLARED_FIELD_GRANTS`;
 * - `tenantPhrase`: a text box, secret;
 * - `routeMap`: a text area, public, granted public, with a hint;
 * - `viewNote`: a text box, public, granted public, with a placeholder;
 * - `planNote`: a text box, identity, not granted, so Studio stores it as secret.
 */
export const DECLARED_FIELDS = Object.freeze({
  names: Object.freeze(["tenantRegion", "tenantPhrase", "routeMap", "viewNote", "planNote"]),
  labels: Object.freeze({
    tenantRegion: "Region",
    tenantPhrase: "Tenant phrase",
    routeMap: "Route map",
    viewNote: "View note",
    planNote: "Plan note",
  }),
  routeMapHint: "One route per line.",
  viewNotePlaceholder: "a note for this view",
});

/** The register row's grants of `declaresFields`' engine: three of its fields granted the class they ask for. */
export const DECLARED_FIELD_GRANTS: readonly RegisterConnectionFieldClass[] = Object.freeze([
  { field: "tenantRegion", class: "identity" },
  { field: "routeMap", class: "public" },
  { field: "viewNote", class: "public" },
]);

/** A text box's dialog, as a declared field states it. */
const TEXT_BOX = Object.freeze({
  control: { kind: "text", typing: "free" },
  save: "typed",
});

/** An edit of the planted engine that declares `DECLARED_FIELDS` after its five core fields. */
export function declaresFields(engine: Editable): void {
  const classes = { tenantRegion: "identity", tenantPhrase: "secret", routeMap: "public", viewNote: "public" };
  const dialogs: Record<string, unknown> = {
    tenantRegion: { control: { kind: "select", offerNone: false }, save: "always", icon: "globe" },
    routeMap: { control: { kind: "textarea", rows: 7 }, save: "nonEmpty" },
  };
  const { names, labels } = DECLARED_FIELDS;
  engine.connection.fields = [...(engine.connection.fields as string[]), ...names];
  engine.connection.declaredFields = names.map((name) => {
    const declared = Object.hasOwn(classes, name) ? classes[name as keyof typeof classes] : "identity";
    return {
      name,
      class: declared,
      cacheKey: declared === "secret",
      fingerprint: false,
      agentIdentity: false,
      dialog: Object.hasOwn(dialogs, name) ? dialogs[name] : TEXT_BOX,
    };
  });
  const { dialog } = engine.connection;
  dialog.labels = [
    ...(dialog.labels as unknown[]),
    ...names.map((name) => ({ field: name, text: labels[name as keyof typeof labels] })),
  ];
  dialog.hints = [...(dialog.hints as unknown[]), { field: "routeMap", text: DECLARED_FIELDS.routeMapHint }];
  dialog.placeholders = [
    ...(dialog.placeholders as unknown[]),
    { field: "viewNote", text: DECLARED_FIELDS.viewNotePlaceholder },
  ];
  dialog.options = [
    {
      field: "tenantRegion",
      choices: [
        { value: "eu", label: "Europe" },
        { value: "us", label: "United States" },
      ],
    },
  ];
}

/** The planted engine's declaration as an edit changes it, before validation. */
export type Editable = Record<string, unknown> & {
  connection: Record<string, unknown> & { dialog: Record<string, unknown> };
};

/**
 * The served catalog of the legacy records and one admitted package serving `PACKAGE_ENGINE`: the minimal manifest
 * with `PACKAGE_FORM`'s display name, a declared label, hint and placeholder for `host`, default port 7000 and no TLS
 * mode, then changed by `edit`, which a case hands to state more of the engine before it is validated. With `granted`,
 * Studio's register gains a row for the package's engine granting those connection field classes, every other member at
 * its restrictive value (`RESTRICTIVE_GRANTS`); without it the register holds no row, so every field the engine declares
 * for itself is granted `secret`. `functions` is the planted engine's function table, as admission copies one: none
 * unless a case names them.
 *
 * @throws {Error} Naming the first refusal, for a manifest the validator refuses.
 */
export function plantedPackageCatalog(
  edit: (engine: Editable) => void = () => undefined,
  granted: readonly RegisterConnectionFieldClass[] | null = null,
  functions: Readonly<Record<string, ProviderFunction>> = {},
): ServerCatalog {
  const raw = JSON.parse(readFileSync(MINIMAL_MANIFEST_FILE, "utf8")) as Record<string, unknown> & {
    engines: Editable[];
    compatibility: Record<string, unknown>[];
  };
  const engine = raw.engines[0] as Editable;
  engine.id = PACKAGE_ENGINE;
  engine.displayName = PACKAGE_FORM.displayName;
  (raw.compatibility[0] as Record<string, unknown>).engine = PACKAGE_ENGINE;
  engine.connection.defaults = { port: PACKAGE_FORM.port };
  engine.connection.tls = { modes: [] };
  // The minimal manifest's engine leaves its dialog out, so the planted engine states one of its own.
  engine.connection.dialog = {
    labels: [{ field: "host", text: PACKAGE_FORM.hostLabel }],
    hints: [{ field: "host", text: PACKAGE_FORM.hostHint }],
    placeholders: [{ field: "host", text: PACKAGE_FORM.hostPlaceholder }],
  };
  edit(engine);
  const verdict = hostManifestValidator(readFileSync(SCHEMA_FILE)).validate(raw);
  if (!verdict.admitted) {
    throw new Error(`the planted manifest is refused: ${JSON.stringify(verdict.refusals.slice(0, 3))}`);
  }
  const manifest = deepFrozen(verdict.manifest);
  const key = {
    name: "acme-form",
    version: "1.0.0",
    digest: `sha256:${createHash("sha256").update(randomUUID()).digest("hex")}`,
  };
  const register =
    granted === null
      ? STUDIO_GRANT_REGISTER
      : STUDIO_GRANT_REGISTER.withPackageRows([
          {
            package: key,
            engine: PACKAGE_ENGINE,
            grants: { ...RESTRICTIVE_GRANTS, connectionFieldClasses: granted },
          },
        ]);
  return composeServerCatalog(
    [
      {
        ...key,
        directory: join(REPOSITORY_ROOT, "never-read", "acme-form"),
        bundled: false,
        manifest,
        record: {
          contract: "0.1",
          manifest,
          impl: {} as ProviderImpl<unknown>,
          // Studio's copy of the table: a null-prototype record per engine, as admission builds one.
          functions: Object.freeze(
            Object.fromEntries(
              manifest.engines.map((declared) => [
                declared.id,
                Object.freeze(Object.assign(Object.create(null), declared.id === PACKAGE_ENGINE ? functions : {})),
              ]),
            ),
          ),
        },
      },
    ],
    [],
    register,
  );
}

/**
 * The served catalog of the legacy records and the bundled provider packages of each key named, in order, the key being
 * the last segment of the package's name in the bundled set (scripts/bundled-set.mjs), such as `provider-postgres`:
 * each package's committed manifest, admitted by the host's
 * validator, frozen as admission freezes it, with the grants it states as its register rows, composed as boot composes
 * the bundled packages. No package code is imported, so its record exports no function: a case reads only the engine's
 * record, its form and its catalog facts. The repository's own helper (tests/helpers/committed-package-catalog.ts) reads
 * import.meta.dir, which only Bun defines.
 *
 * @throws {Error} Naming the package, for a manifest the validator refuses.
 */
export function committedPackageCatalog(...keys: readonly string[]): ServerCatalog {
  return committedPackageCatalogWith({}, ...keys);
}

/**
 * {@link committedPackageCatalog} with `functions`, a stand-in function table by engine id, as admission copies one: a
 * case whose host call reaches a package function, such as a paste reader, hands it the function it plants, since no
 * package code is imported here.
 *
 * @throws {Error} Naming the package, for a manifest the validator refuses.
 */
export function committedPackageCatalogWith(
  functions: Readonly<Record<string, Readonly<Record<string, ProviderFunction>>>>,
  ...keys: readonly string[]
): ServerCatalog {
  const validator = hostManifestValidator(readFileSync(SCHEMA_FILE));
  let register = STUDIO_GRANT_REGISTER;
  const admitted = keys.map((packageKey) => {
    const { name, manifestFile } = bundledPackage(REPOSITORY_ROOT, packageKey);
    const verdict = validator.validate(JSON.parse(readFileSync(manifestFile, "utf8")));
    if (!verdict.admitted) throw new Error(`the ${name} provider package's manifest is refused`);
    const manifest = deepFrozen(verdict.manifest);
    const key = {
      name,
      version: "1.0.0",
      digest: `sha256:${createHash("sha256").update(randomUUID()).digest("hex")}`,
    };
    register = withManifestGrants(register, key, manifest);
    return {
      ...key,
      directory: join(REPOSITORY_ROOT, "never-read", packageKey),
      bundled: true,
      manifest,
      record: {
        contract: "0.1" as const,
        manifest,
        impl: {} as ProviderImpl<unknown>,
        // Studio's copy of the table: the planted functions of each engine, else an empty record, as admission builds one.
        functions: Object.freeze(
          Object.fromEntries(
            manifest.engines.map((declared) => [
              declared.id,
              Object.freeze(Object.assign(Object.create(null), functions[declared.id] ?? {})),
            ]),
          ),
        ),
      },
    };
  });
  return composeServerCatalog(admitted, [], register);
}

/**
 * The key of every package the repository at `root` bundles (`bundledPackages`, scripts/bundled-set.mjs), in the
 * list's order.
 *
 * @throws {Error} With the bundled set's refusal, or naming the list, where it lists no package, so a case that loops
 *   over the published catalog never passes over an empty one.
 */
export function publishedPackageKeys(root: string): string[] {
  const keys = bundledPackages(root).map(({ key }) => key);
  if (keys.length === 0) throw new Error(`${join(root, ...BUNDLED_LIST.split("/"))} lists no package`);
  return keys;
}

/** The catalog {@link publishedPackageCatalog} built, for the process: composing every package takes about a second. */
let published: ServerCatalog | undefined;

/**
 * The published catalog: {@link committedPackageCatalog} over every bundled package ({@link publishedPackageKeys}), in
 * the list's order, the packages every channel bundles. Every engine is served by a provider package, so this is the
 * served engine set a case reads in place of a bundled list. It is built once for the process and shared, since a
 * catalog is read-only.
 *
 * @throws {Error} With the bundled set's refusal, naming the list, where it lists no package, or naming the package,
 *   for a manifest the validator refuses.
 */
export function publishedPackageCatalog(): ServerCatalog {
  published ??= committedPackageCatalog(...publishedPackageKeys(REPOSITORY_ROOT));
  return published;
}

/**
 * An edit of the planted engine into one that opens a local file, named by `database` or by a connection string it
 * accepts, as the file admission reads the name: its one field is the database, it states no default, and its record
 * refuses a tunnel.
 */
export function opensFile(engine: Editable): void {
  engine.connection.fields = ["database"];
  delete engine.connection.defaults;
  engine.connection.opensLocalFile = true;
  engine.connection.connectionString = {
    ...(engine.connection.connectionString as Record<string, unknown> | undefined),
    accepted: true,
  };
  engine.connection.sshTunnel = {
    offered: false,
    refusal: "This engine opens a file, so there is no address to forward.",
  };
  // The engine takes no field the planted dialog labels, hints or exemplifies, so it leaves the three lists out, and
  // with them the dialog, which states nothing else.
  delete (engine.connection as Record<string, unknown>).dialog;
}
