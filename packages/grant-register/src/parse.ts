/**
 * The grant register's reader (docs/providers/CONTRACT.md, clauses M-54 and M-84), without the committed register: the
 * package's root (`./index`) re-exports it and adds the read of `./register.json`, and a module that reads grants from
 * elsewhere, a providers lock's entries among them, imports this one as `@libredb/grant-register/parse` and carries no
 * row of the committed register.
 *
 * A row is keyed by the engine and exactly one of:
 * - `package`: a package's name, version and digest, in the forms of Studio's providers lock, so a new version or
 *   digest of a package has no row until LibreDB reviews it. The digest is the one the lock entry pins (clause C-93),
 *   over the package's files as the host walks them, which lists no file mode, so a package version has one digest on
 *   every platform. A row author prints a package's name, version and digest, and each engine's `grammarSha256` and
 *   `languageSha256`, with the repository's key command, `bun run providers:key -- --dir <artifact directory>`. A
 *   package row is never in the committed register; it comes from one place, decided by the directory the package is
 *   admitted from (clause M-84): for a package of Studio's bundled providers directory, each engine's `grants` member
 *   in its own manifest, which boot keys by the verified lock entry's name, version and digest and which
 *   tests/unit/db/register-package-row-census.test.ts holds to the digests of the manifest's own grammar and language
 *   data; for an operator's package, its providers lock entry's `grants`, which the lock command writes from an
 *   operator's grants file;
 * - `legacy`: the legacy key, `LEGACY_KEY`, `@libredb/studio`, the source name of Studio's legacy adapter, for an engine
 *   Studio still serves through that adapter. A legacy row describes Studio's own code, not a package, and is deleted as
 *   its engine moves into a package of its own.
 *
 * A row's `grants` holds one member per claim, each in its claim's vocabulary, and every member is required, so no
 * grant is left out by omission; its optional `reasons` holds LibreDB's review note for a member, by member name. The
 * rows are hand-reviewed data, written once and edited by review, never projected from a declaration. The SQL text
 * members, `redaction`, `readsSqlText`, `confirmExemptForms` and `decidesAlone`, are reviewed for one grammar, the one
 * whose digest the row's `grammarSha256` states (the SHA-256 of the grammar's canonical text, which the schema's
 * description of the member defines), and grant nothing under any other. A row's `languageSha256` states the digest of
 * the statement language data it reviewed the engine with, together with the console the engine states as data
 * where it states one, or null where it reviewed the engine as stating none, and
 * for an engine that states such data `statementLanguage`, `decidesAlone` and `readsSqlText: false` are granted only
 * under that digest. `statementLanguage` is a name of the engine id's form, not a list of Studio's languages, so a row
 * may grant a language Studio holds no module for.
 *
 * A row's `connectionFieldClasses` grants a class looser than secret to a connection field an engine declares for
 * itself, by the field's name: `public` or `identity`, each field at most once.
 *
 * The reader validates the register against its schema when it reads it (`./schema-subset`, which compiles no code,
 * so it runs in the browser and the VS Code webview as on the server), then refuses five code rules:
 * - `duplicate-key`: two rows with one key, two legacy rows of one engine, or two package rows of one name, version,
 *   digest and engine;
 * - `legacy-engine-not-served`: a legacy row of an engine the legacy adapter does not serve. The served set is the
 *   caller's, since this package imports nothing of Studio's;
 * - `package-command-redaction`: a package row granting a `command` redaction, whose reader Studio binds only for an
 *   engine its legacy adapter serves, through its own grammar function table, so a package row grants `sql` or `none`;
 * - `package-language-unreviewed`: a package row granting a statement language other than SQL, `readsSqlText: false`
 *   or `decidesAlone: true` with a null `languageSha256`, so a package engine that states no statement language data
 *   is never granted any of the three. A legacy row is not subject to it: a legacy engine's language is Studio's own
 *   module, reviewed with Studio's code;
 * - `connection-field-repeated`: a row granting one connection field a class twice, which would leave the field's
 *   class to the order a reader reads the list in.
 * `registerRefusals` answers every refusal of one read, each its rule, the JSON Pointer of the value and a sentence,
 * naming no value of the register beyond a key's name, and the key for `unknown-key` and `missing-key`;
 * `parseGrantRegister` reports them together in one error, one line each, `<rule> at <JSON Pointer>: <sentence>`. The
 * code rules are read only once the schema admits the register.
 *
 * A read answers each row deep-frozen for its key, or null where the register holds none; the value read is copied,
 * never frozen in the caller's hands. It also answers every package row, deep-frozen, in the register's order
 * (`packageRows`), for the lock command, which writes a grants file's rows into lock entries; no grant path reads it,
 * since a grant is found by its key. `withPackageRows(rows)` answers a new register of the register's rows and `rows`
 * after them, read again by the same schema and code rules with the same served legacy engines, so a handed row whose
 * key the register already holds is refused as `duplicate-key`; the register it is called on is unchanged.
 */
import schema from "./register.schema.json";
import { schemaRefusals, where } from "./schema-subset";

/**
 * The SQL family's statement language. An engine that speaks it states no statement language data (CONTRACT.md M-85,
 * the SDK's `statement-language-data-sql`), so a null `languageSha256` is the review of a package row granting it.
 */
const SQL_LANGUAGE = "sql";

/** The key of a legacy row: the source name of Studio's legacy adapter. */
export const LEGACY_KEY = "@libredb/studio";

/**
 * A curated operational reading agent mode may be offered on an engine: the schema's `agentReadings` item enum, held
 * equal to it by tests/types.test.ts.
 */
export type RegisterAgentReading = "sessions" | "slow-queries" | "table-stats" | "index-stats" | "storage" | "health";

/**
 * A statement redaction a row may grant: the schema's `redaction` enum, held equal to it by tests/types.test.ts. A
 * `command` redaction names Studio's command reader of the engine, which only a legacy row may grant.
 */
export type RegisterRedaction =
  | { readonly kind: "none" }
  | { readonly kind: "sql"; readonly nameQuote: '"' }
  | { readonly kind: "sql"; readonly nameQuote: "`" }
  | { readonly kind: "sql"; readonly nameQuote: "[" }
  | { readonly kind: "sql"; readonly nameQuote: null }
  | { readonly kind: "command"; readonly reader: "redactionReader" };

/**
 * What a row grants: the schema's `grants`, one member per claim. tests/types.test.ts holds every member and its
 * vocabulary equal to the schema's, so a member added, removed or retyped on one side only fails the typecheck or that
 * test.
 */
export interface RegisterGrants {
  readonly writeReach: "open" | "guarded" | "none";
  readonly readsFileAccessPosture: boolean;
  readonly deniedFileAccessRefusal: string | null;
  readonly singleWriterFile: boolean;
  readonly readRootsRequired: boolean;
  readonly agentCredentialForm: "token" | "service-account-key" | "dedicated-user" | "none" | null;
  readonly maskingExemptColumns: { readonly column: string; readonly reason: string } | null;
  readonly exposable: boolean;
  readonly statementRead: boolean;
  readonly metadataReadChangesState: boolean;
  readonly agentCredentialRequired: boolean;
  readonly opensLocalFile: boolean;
  readonly hostPathFields: readonly ("clientCertificatePath" | "clientPrivateKeyPath")[];
  readonly serverLevelWithoutDatabase: boolean;
  readonly sshTunnel: string | null;
  readonly agentCredential: {
    readonly form: "pair" | "dedicated-pair" | "secret";
    readonly supersededBy: readonly string[];
  } | null;
  readonly statementLanguage: string | null;
  readonly agentReadings: readonly RegisterAgentReading[];
  readonly catalogReadCommandShaped: boolean;
  readonly servesOneSession: string | null;
  readonly agentExecution: boolean;
  readonly ownWords: "scrubbed" | "code-only";
  readonly redaction: RegisterRedaction;
  readonly readsSqlText: boolean;
  readonly confirmExemptForms: readonly (readonly string[])[];
  readonly decidesAlone: boolean;
  readonly grammarSha256: string | null;
  readonly languageSha256: string | null;
  readonly connectionFieldClasses: readonly RegisterConnectionFieldClass[];
}

/**
 * The class a row grants one connection field its engine declares for itself: the schema's `connectionFieldClass`,
 * held equal to it by tests/types.test.ts. `secret` is never listed, since it is what a field no row names is stored as.
 */
export interface RegisterConnectionFieldClass {
  readonly field: string;
  readonly class: "public" | "identity";
}

/** A package's key: its name, version and digest, in the providers lock's forms. */
export interface RegisterPackage {
  readonly name: string;
  readonly version: string;
  readonly digest: string;
}

/** The key of one row. */
export type RegisterKey =
  | { readonly legacy: typeof LEGACY_KEY; readonly engine: string }
  | { readonly package: RegisterPackage; readonly engine: string };

/** LibreDB's review notes of a row, by grant member. */
export type RegisterReasons = Readonly<Partial<Record<keyof RegisterGrants, string>>>;

/** One row of the register, as the reader answers it. */
export type RegisterRow = RegisterKey & {
  readonly grants: RegisterGrants;
  readonly reasons?: RegisterReasons;
};

/** A package row of the register. */
export type RegisterPackageRow = RegisterRow & { readonly package: RegisterPackage };

/** A register read and admitted. */
export interface GrantRegister {
  /** The row of `key`, deep-frozen, or null where the register holds none. */
  rowFor(key: RegisterKey): RegisterRow | null;
  /** Every package row, deep-frozen, in the register's order, in one frozen list; no legacy row. */
  packageRows(): readonly RegisterPackageRow[];
  /**
   * A new register of this register's rows and `rows` after them, read by the same schema and code rules.
   *
   * @throws {Error} As `parseGrantRegister` throws, the pointers counting this register's rows first.
   */
  withPackageRows(rows: readonly RegisterPackageRow[]): GrantRegister;
}

/** One refusal of a register: its rule, the JSON Pointer of the value, the key a key rule names, and a sentence. */
export interface RegisterRefusal {
  readonly rule: string;
  readonly pointer: string;
  /** For `unknown-key` and `missing-key`: the key. */
  readonly key?: string;
  readonly sentence: string;
}

/** The text a key is indexed by: one form per key kind, so a legacy row and a package row never share one. */
function keyText(key: RegisterKey): string {
  return "legacy" in key
    ? JSON.stringify(["legacy", key.engine])
    : JSON.stringify(["package", key.package.name, key.package.version, key.package.digest, key.engine]);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** A register's rows, deep-frozen copies, with the index of each key, and every refusal of the read. */
interface RegisterRead {
  readonly rows: readonly RegisterRow[];
  readonly byKey: ReadonlyMap<string, number>;
  readonly refusals: readonly RegisterRefusal[];
}

function readRegister(value: unknown, legacyEngines: readonly string[]): RegisterRead {
  const refusals: RegisterRefusal[] = [...schemaRefusals(schema, value)];
  const rows = refusals.length === 0 ? deepFreeze(structuredClone(value) as RegisterRow[]) : [];
  const byKey = new Map<string, number>();
  const refuse = (rule: string, pointer: string, sentence: string) => refusals.push({ rule, pointer, sentence });
  rows.forEach((row, index) => {
    const text = keyText(row);
    const earlier = byKey.get(text);
    if (earlier !== undefined)
      refuse("duplicate-key", `/${index}`, `the row repeats the key of the row at /${earlier}`);
    else byKey.set(text, index);
    if ("legacy" in row && !legacyEngines.includes(row.engine)) {
      refuse("legacy-engine-not-served", `/${index}/engine`, "the legacy adapter serves no engine of this id");
    }
    if ("package" in row && row.grants.redaction.kind === "command") {
      refuse(
        "package-command-redaction",
        `/${index}/grants/redaction`,
        "a package row grants no command redaction, since Studio binds a command reader only for an engine its legacy adapter serves",
      );
    }
    const fieldAt = new Map<string, number>();
    row.grants.connectionFieldClasses.forEach(({ field }, position) => {
      const first = fieldAt.get(field);
      const pointer = `/${index}/grants/connectionFieldClasses`;
      if (first === undefined) fieldAt.set(field, position);
      else {
        refuse(
          "connection-field-repeated",
          `${pointer}/${position}`,
          `the row grants this connection field a class at ${pointer}/${first} already`,
        );
      }
    });
    if (
      "package" in row &&
      row.grants.languageSha256 === null &&
      ((row.grants.statementLanguage !== null && row.grants.statementLanguage !== SQL_LANGUAGE) ||
        !row.grants.readsSqlText ||
        row.grants.decidesAlone)
    ) {
      refuse(
        "package-language-unreviewed",
        `/${index}/grants/languageSha256`,
        "a package row grants a statement language other than SQL, readsSqlText false or decidesAlone true only with the digest of the statement language data it reviewed",
      );
    }
  });
  return { rows, byKey, refusals };
}

/**
 * Every refusal of `value` read as a grant register, with `legacyEngines` the engines Studio's legacy adapter serves,
 * in document order, the code rules after the schema's; empty when the register is admitted.
 *
 * @throws {Error} Listing every problem of the schema itself, when it uses a keyword the reader does not read.
 */
export function registerRefusals(value: unknown, legacyEngines: readonly string[]): readonly RegisterRefusal[] {
  return readRegister(value, legacyEngines).refusals;
}

/**
 * Reads `value` as a grant register, with `legacyEngines` the engines Studio's legacy adapter serves.
 *
 * @throws {Error} Listing every refusal of the register, one line each, naming its rule and JSON Pointer; or listing
 * every problem of the schema itself, when it uses a keyword the reader does not read.
 */
export function parseGrantRegister(value: unknown, legacyEngines: readonly string[]): GrantRegister {
  const { rows, byKey, refusals } = readRegister(value, legacyEngines);
  if (refusals.length > 0) {
    const lines = refusals.map(({ rule, pointer, sentence }) => `${rule} at ${where(pointer)}: ${sentence}`);
    throw new Error(["The grant register is refused:", ...lines].join("\n"));
  }
  const packageRows = Object.freeze(rows.filter((row): row is RegisterPackageRow => "package" in row));
  return {
    rowFor(key) {
      const index = byKey.get(keyText(key));
      return index === undefined ? null : (rows[index] as RegisterRow);
    },
    packageRows() {
      return packageRows;
    },
    withPackageRows(handed) {
      return parseGrantRegister([...rows, ...handed], legacyEngines);
    },
  };
}
