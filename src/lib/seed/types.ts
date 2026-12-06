import type { SeedCheckEntry } from "@libredb/provider-sdk/calls";
import type { FieldName } from "@libredb/provider-sdk/manifest";
import { z } from "zod";
import type { EngineGrants } from "@/lib/db/claim-grants";
import { CONNECTION_STRING_ACCEPTED, SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import {
  type EngineRecord,
  serverCatalogBooting,
  serverCatalogBootUnfinished,
  servedEngineRecord,
  servedEngines,
} from "@/lib/db/server-catalog";
import { isDatabaseType } from "@/lib/db/type-id";
import type { DatabaseConnection, DatabaseType, WithLiteralSeedFile } from "@/lib/types";
import { agentCredentialStandIn, connectionFieldRuleRefusal } from "@/lib/db/connection-field-rules";
import {
  publishedDefaultPairWarningIn,
  readOnlySeedRefusal,
  readOnlySeedRefusalIn,
} from "@/lib/db/credential-warnings";
import { seedOnlyRefusal } from "@/lib/db/connection-fields";
import { isCredentialReference, isResolvableSeedField } from "./credential-resolver";
import { connectionStringFor } from "@/lib/db/connection-string";
import { connectionTextScrub, scrubProviderText } from "@/lib/db/operations/provider-text";
import { checkPackageSeed } from "@/lib/provider-host/package-functions";
import { readRootsShapeRefusal } from "@/lib/db/read-roots";
import { CONNECTION_FIELDS, type SecretFieldRecord } from "@/lib/storage/secret-fields";

// SSLMode matches the union in src/lib/types.ts — NO 'prefer'. Kept in step BY HAND: a zod
// enum is a value, so a mode missing here is not a compile error, it is a seed file the
// server rejects with "invalid enum value" for a mode the product supports.
const SSLModeSchema = z.enum(["disable", "require", "verify-system", "verify-ca", "verify-full"]);

const SSLConfigSchema = z
  .object({
    mode: SSLModeSchema.optional(),
    rejectUnauthorized: z.boolean().optional(),
    caCert: z.string().optional(),
    clientCert: z.string().optional(),
    clientKey: z.string().optional(),
  })
  .optional();

const ConnectionEnvironmentSchema = z.enum(["production", "staging", "development", "local", "other"]);

/**
 * A C0 or C1 control character or DEL. A seed role name may hold none (AllowedRoleSchema), and seedRolesOf
 * (src/lib/seed/roles.ts) drops a claim role holding one, so the two refuse one class.
 */
export const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f-\x9f]/;

// Allowed roles: standard roles ('*', 'admin', 'user') or custom roles from OIDC role claim
const AllowedRoleSchema = z
  .string()
  .min(1, "Role cannot be empty")
  .max(64, "Role name must not exceed 64 characters")
  .refine((r) => Buffer.byteLength(r, "utf8") <= 64, "Role name must not exceed 64 bytes in UTF-8")
  .refine((r) => r.trim() === r, "Role name cannot have leading or trailing whitespace")
  .refine((r) => !CONTROL_CHAR_REGEX.test(r), "Role name cannot contain control characters");

/**
 * The seed-only rows of every engine the server serves (`servedEngines` in src/lib/db/server-catalog.ts), in
 * ascending code-unit order of the engine ids, the order the bundled table is keyed in: each record's
 * `connection.seedOnly`, a bundled engine's from its declaration and a provider package engine's from its manifest.
 * While no catalog is installed, a unit test, the library or a read while boot runs, that is the bundled engines' rows
 * alone, since no package is served.
 */
function servedSeedOnlyRows(): readonly (readonly [string, NonNullable<EngineRecord["connection"]["seedOnly"]>])[] {
  return [...servedEngines()]
    .flatMap(([id, engine]) => (engine.connection.seedOnly === null ? [] : [[id, engine.connection.seedOnly] as const]))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Refuses each field of another served engine's seed-only row that `conn` carries, a field only that engine's provider
 * reads (`servedSeedOnlyRows`): one issue per present field of every "each" row, then one issue per "set" row with any
 * field present, at the first present field. The "each" pass runs first so an "each" row's issues keep their place
 * before a "set" row's. A field the entry's own engine takes (its record's `connection.fields` or its own seed-only
 * row) is never refused, so no engine's row refuses a field another engine's provider reads.
 */
function refuseSeedOnlyFields(conn: { readonly type: DatabaseType }, ctx: z.RefinementCtx): void {
  const own = servedEngines().get(conn.type)?.connection;
  const ownFields = new Set<string>([...(own?.fields ?? []), ...(own?.seedOnly?.fields ?? [])]);
  const rows = servedSeedOnlyRows()
    .filter(([id]) => id !== conn.type)
    .map(([, row]) => row);
  const fields = conn as Readonly<Record<string, unknown>>;
  const refused = (field: string): boolean => fields[field] !== undefined && !ownFields.has(field);
  for (const row of rows) {
    if (row.kind !== "each") continue;
    for (const field of row.fields) {
      if (!refused(field)) continue;
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: seedOnlyRefusal(row, field), path: [field] });
    }
  }
  for (const row of rows) {
    if (row.kind !== "set") continue;
    const present = row.fields.find(refused);
    if (present === undefined) continue;
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: seedOnlyRefusal(row, present), path: [present] });
  }
}

/**
 * A reader of grant `M` of the engine a connection's type `T` names: in `SeedConnectionSchema` and a provider package
 * engine's seed schema `servedGrants`, the grants of the engine's record; in a test, a reader of the test's choosing.
 * `T` is a bundled type id unless the reader takes any engine id, as `servedGrants` does.
 */
type GrantReader<M extends keyof EngineGrants, T extends string = DatabaseType> = (type: T) => Pick<EngineGrants, M>;

/**
 * The grants of the engine record `type` names, which the server's catalog serves (`servedEngineRecord` in
 * src/lib/db/server-catalog.ts): the reader `SeedConnectionSchema` and a provider package engine's seed schema hand
 * each refusal below that reads a grant.
 *
 * @throws {UnknownProviderError} When `type` names no engine the server knows; neither schema reaches it so, since an
 * entry is parsed by one of them only once its type names a served engine.
 * @throws {ProviderUnavailableError} When every package naming the engine was refused at boot, likewise unreachable
 * through either schema.
 */
function servedGrants(type: string): EngineGrants {
  return servedEngineRecord(type).grants;
}

/**
 * The load's refusal of an MCP opt-in on an engine MCP is not offered for (#1089). Read from `grantsOf(conn.type)
 * .exposable`, the reader it is handed (`servedGrants` in `SeedConnectionSchema`), never a type-id branch, so an engine
 * is admitted by its own grant; what the reader throws propagates. Refused rather than stripped, because a stripped
 * opt-in would load a file that asks for something the product will not do. A factory over the reader, the way
 * `readOnlyControl` takes its engine's answer, so the refusal is tested before any shipped engine answers false.
 */
function refuseMcpWhereNotOffered<T extends string = DatabaseType>(grantsOf: GrantReader<"exposable", T>) {
  return (conn: { type: T; mcp?: boolean }, ctx: z.RefinementCtx): void => {
    if (conn.mcp !== true || grantsOf(conn.type).exposable) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `mcp is not offered for ${conn.type}: the product does not expose this engine to MCP clients. Remove mcp from this connection.`,
      path: ["mcp"],
    });
  };
}

/**
 * The load's refusal of `readOnly: true` on an engine whose write reach is `open` (#1089): some path there sends a
 * write no Studio gate refuses, so the seed would be listed as read-only and still write. Accepted wherever the reach
 * is `guarded` or `none`; on a `none` engine the flag changes no write, and a policy that marks every seed read-only
 * still loads. Read from `grantsOf(conn.type).writeReach`, the reader it is handed (`servedGrants` in
 * `SeedConnectionSchema`), never a type-id branch; what the reader throws propagates. A factory over the reader for the
 * reason `refuseMcpWhereNotOffered` gives. The credential refusal and the `managed` refusal below apply on every engine
 * this admits, `none` included, because a read-only seed promises a boundary on the host as well as in Studio's code.
 */
function refuseReadOnlyWhereOpen<T extends string = DatabaseType>(grantsOf: GrantReader<"writeReach", T>) {
  return (conn: { type: T; readOnly?: boolean }, ctx: z.RefinementCtx): void => {
    if (conn.readOnly !== true || grantsOf(conn.type).writeReach !== "open") return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `readOnly is not offered for ${conn.type}: its provider does not enforce a read-only mode, so the connection would be listed as read-only and still write. Remove readOnly from this connection, or connect with a database role that cannot write.`,
      path: ["readOnly"],
    });
  };
}

/** The two fields of a seed's agent credential, in the order a refusal names them. */
const AGENT_FIELDS = ["agentUser", "agentPassword"] as const;

/** The agent credential fields the load refusals read, as the file writes them. */
interface AgentCredentialFields<T extends string = DatabaseType> {
  readonly id: string;
  readonly type: T;
  readonly user?: string;
  readonly connectionString?: string;
  readonly agentUser?: string;
  readonly agentPassword?: string;
}

/** Set, as the factory's form check reads a field: an empty string counts as absent. */
const isSet = (value: string | undefined): value is string => value !== undefined && value !== "";

/** A value the file shows as it is: set, and not a reference resolution replaces. */
const isLiteral = (value: string | undefined): value is string => isSet(value) && !isCredentialReference(value);

/**
 * The load's refusals of an agent credential its engine's grant does not take, read from `grantsOf(conn.type)
 * .agentCredential`, the reader it is handed (`servedGrants` in `SeedConnectionSchema`), never a type-id branch, and
 * only for a connection that sets an agent field; what the reader throws propagates. Each names the connection and the
 * field, never the value, and a reference is unknown here: load refuses what the file shows, and the factory refuses
 * the rest at open, before it connects. A factory over the reader, the way `refuseMcpWhereNotOffered` takes its own,
 * so each form is tested on an engine of the test's choosing. The engine's connection fields and declared credential
 * warnings are read from the record its type names (`servedEngineRecord`), so a provider package's own declaration is
 * what a refusal reads for its engine.
 */
export function refuseInvalidAgentCredential<T extends string = DatabaseType>(
  grantsOf: GrantReader<"agentCredential", T>,
) {
  return (conn: AgentCredentialFields<T>, ctx: z.RefinementCtx): void => {
    const set = AGENT_FIELDS.filter((field) => isSet(conn[field]));
    const present = AGENT_FIELDS.filter((field) => conn[field] !== undefined);
    if (present.length === 0) return;
    const refuse = (field: string, message: string): void => {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: [field] });
    };
    const row = grantsOf(conn.type).agentCredential;
    if (row === null) {
      for (const field of present) {
        refuse(
          field,
          `Seed connection "${conn.id}": ${field} is refused: a ${conn.type} seed takes no agent credential, so the agent and MCP could not run under one. Remove ${field} from this connection.`,
        );
      }
      return;
    }
    if (row.form === "secret" && conn.agentUser !== undefined) {
      refuse(
        "agentUser",
        `Seed connection "${conn.id}": agentUser is refused: the ${conn.type} provider takes the agent's credential as agentPassword alone. Remove agentUser from this connection.`,
      );
    }
    if (row.form !== "secret" && set.length === 1) {
      const [field] = set;
      const missing = field === "agentUser" ? "agentPassword" : "agentUser";
      refuse(
        field,
        `Seed connection "${conn.id}" sets ${field} without ${missing}: an agent credential on ${conn.type} is a user and a password together. Set both, or remove ${field}.`,
      );
    }
    if (conn.connectionString !== undefined) {
      const fields = servedEngineRecord(conn.type)
        .connection.fields.filter((field) => field !== "connectionString")
        .join(", ");
      refuse(
        "connectionString",
        `Seed connection "${conn.id}" sets an agent credential beside connectionString, which the provider ignores for the agent: move the value into the separate fields a ${conn.type} seed takes (${fields}), or remove the agent credential.`,
      );
    }
    const fields = conn as unknown as Readonly<Record<string, unknown>>;
    const superseding = row.supersededBy.find((field) => fields[field] !== undefined);
    if (superseding !== undefined) {
      refuse(
        present[0],
        `Seed connection "${conn.id}" sets an agent credential beside ${superseding}, which the ${conn.type} provider signs in with in preference to a user and password, so the agent and MCP would run under the connection's own credential. Remove ${superseding} or the agent credential.`,
      );
    }
    if (row.form === "dedicated-pair" && isLiteral(conn.agentUser) && isLiteral(conn.user)) {
      if (conn.agentUser.trim().toLowerCase() === conn.user.trim().toLowerCase()) {
        refuse(
          "agentUser",
          `Seed connection "${conn.id}": agentUser is refused: it names the connection's own user, and the ${conn.type} provider takes only an agent user of its own. Name a dedicated agent user.`,
        );
      }
    }
    if (row.form !== "secret" && isLiteral(conn.agentUser) && isLiteral(conn.agentPassword)) {
      const warning = publishedDefaultPairWarningIn(servedEngineRecord(conn.type).connection.credentialWarnings, {
        user: conn.agentUser,
        password: conn.agentPassword,
      });
      if (warning !== undefined) {
        refuse(
          "agentPassword",
          `Seed connection "${conn.id}": the agent credential is refused: ${warning} An agent credential exists to narrow the principal, and a published default narrows nothing. Give the agent a credential of its own.`,
        );
      }
    }
    if (row.form === "secret" && isSet(conn.agentPassword) && isLiteral(conn.user)) {
      if (servedEngineRecord(conn.type).connection.fields.includes("user")) {
        refuse(
          "agentPassword",
          `Seed connection "${conn.id}" sets an agent credential beside user: the ${conn.type} provider keeps the connection's user beside the agent's secret and signs in with both, which has no read-only form, so every agent profile would be refused. Remove user from this connection, or remove the agent credential.`,
        );
      }
    }
  };
}

/**
 * The load's refusal of an MCP opt-in without an agent credential on an engine MCP reads only under one, read from
 * `grantsOf(conn.type).agentCredentialRequired`, the reader it is handed (`servedGrants` in `SeedConnectionSchema`),
 * never a type-id branch; what the reader throws propagates. The MCP context refuses the same connection again at open
 * (`assertAgentCredentialWhereRequired` in src/lib/mcp/context.ts). A factory over the reader for the reason
 * `refuseMcpWhereNotOffered` is one.
 */
export function refuseMcpWithoutAgentCredential<T extends string = DatabaseType>(
  grantsOf: GrantReader<"agentCredentialRequired", T>,
) {
  return (conn: AgentCredentialFields<T> & { readonly mcp?: boolean }, ctx: z.RefinementCtx): void => {
    if (conn.mcp !== true || !grantsOf(conn.type).agentCredentialRequired) return;
    if (isSet(conn.agentUser) || isSet(conn.agentPassword)) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Seed connection "${conn.id}" sets mcp: true on ${conn.type} without a read credential of its own (agentUser and agentPassword): MCP reads this engine only under that credential, whose grants are what bound what it reads. Set agentUser and agentPassword to a read credential, or remove mcp from this connection.`,
      path: ["mcp"],
    });
  };
}

/**
 * The load's refusal of an MCP opt-in without read roots on an engine MCP reads only beneath roots its seed declares,
 * read from `grantsOf(conn.type).readRootsRequired`, the reader it is handed (`servedGrants` in `SeedConnectionSchema`),
 * never a type-id branch; what the reader throws propagates. The MCP context refuses the same connection again at open
 * (`assertReadRootsWhereRequired` in src/lib/mcp/context.ts).
 */
export function refuseMcpWithoutReadRoots<T extends string = DatabaseType>(
  grantsOf: GrantReader<"readRootsRequired", T>,
) {
  return (
    conn: {
      readonly id: string;
      readonly type: T;
      readonly mcp?: boolean;
      readonly agentReadRoots?: unknown;
    },
    ctx: z.RefinementCtx,
  ): void => {
    if (conn.mcp !== true || !grantsOf(conn.type).readRootsRequired || conn.agentReadRoots !== undefined) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Seed connection "${conn.id}" sets mcp: true on ${conn.type} without agentReadRoots: MCP reads this engine only beneath read roots its seed declares. Add agentReadRoots, or remove mcp from this connection.`,
      path: ["mcp"],
    });
  };
}

/**
 * The load's refusal of read roots on a seed of an engine whose grant does not hold agent mode and MCP to them, read from
 * `grantsOf(conn.type).readRootsRequired`, the reader it is handed (`servedGrants` in `SeedConnectionSchema` and in a
 * provider package engine's seed schema), never a type-id branch; what the reader throws propagates. The roots are a
 * member of the connection record core reads itself, as the agent credential is, so a seed of every engine may write
 * them, and only an engine whose grant states the claim reads beneath them: on any other the roots would bound
 * nothing, and the connection would be listed as bounded when it is not. One issue at `agentReadRoots`, naming the
 * connection and the engine, never the roots.
 */
function refuseReadRootsWhereNotRead<T extends string = DatabaseType>(grantsOf: GrantReader<"readRootsRequired", T>) {
  return (
    conn: { readonly id: string; readonly type: T; readonly agentReadRoots?: unknown },
    ctx: z.RefinementCtx,
  ): void => {
    if (conn.agentReadRoots === undefined || grantsOf(conn.type).readRootsRequired) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Seed connection "${conn.id}": agentReadRoots is refused: agent mode and MCP read a ${conn.type} connection beneath no read roots, so the roots would bound nothing. Remove agentReadRoots from this connection.`,
      path: ["agentReadRoots"],
    });
  };
}

/**
 * The load's refusal of a provider package engine's read roots that are not a well-formed list, where the engine's grant
 * reads them (`readRootsRequired`): core's own form rule (`readRootsShapeRefusal` in src/lib/db/read-roots.ts), the
 * one the open context holds them to, so a seed whose roots no read-only session would be handed is refused with the
 * file rather than at its first open, and a gate that reads only whether roots are set never admits it. Names the
 * field and the rule, never a value. A bundled engine's seed is left to its own load check (its validateSeed).
 */
function refuseMalformedReadRoots(engine: EngineRecord) {
  return (conn: PackageSeedConnection, ctx: z.RefinementCtx): void => {
    const refused = malformedReadRoots(engine, conn);
    if (refused === null) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Seed connection "${conn.id}": ${refused}`,
      path: ["agentReadRoots"],
    });
  };
}

/** The form refusal of `conn`'s read roots where `engine`'s grant reads them and the entry sets them, else null. */
function malformedReadRoots(engine: EngineRecord, conn: PackageSeedConnection): string | null {
  if (!engine.grants.readRootsRequired || conn.agentReadRoots === undefined) return null;
  return readRootsShapeRefusal(conn.agentReadRoots);
}

/** The credential a read-only refusal reads, as the file writes it. */
interface SeedCredential {
  readonly user?: string;
  readonly password?: string;
}

/**
 * The load's refusal of a read-only seed whose credential its type declares unsafe to rely on, read by `refusalOf`, the
 * reader of the engine's declared credential warnings it is handed (`readOnlySeedRefusal` over Studio's table of a
 * bundled engine's in `SeedConnectionSchema`, `readOnlySeedRefusalIn` over the record's in a provider package engine's
 * seed schema), never a type-id branch. Why, at its place in `SeedConnectionSchema`.
 */
function refuseReadOnlyCredential<T extends string>(
  refusalOf: (type: T, credential: SeedCredential) => string | undefined,
) {
  return (
    conn: { readonly id: string; readonly type: T; readonly readOnly?: boolean } & SeedCredential,
    ctx: z.RefinementCtx,
  ): void => {
    if (conn.readOnly !== true) return;
    if (isCredentialReference(conn.password)) return;
    const userIsReference = isCredentialReference(conn.user);
    if (userIsReference && (conn.password ?? "") !== "") return;
    const refusal = refusalOf(conn.type, {
      user: userIsReference ? undefined : conn.user,
      password: conn.password,
    });
    if (refusal === undefined) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Seed connection "${conn.id}": ${refusal} readOnly: true is refused with this credential, because the mode would promise a boundary the server does not keep. Give this connection a credential of its own, or remove readOnly.`,
      path: ["password"],
    });
  };
}

/** A provider sentence as a load refusal: the "Nothing was sent." ending is a connect's, not a file's. */
const atLoad = (sentence: string): string => sentence.replace(/ Nothing was sent\.$/, "");

// The type ids are SHIPPED_DATABASE_TYPES, the one list: the engine catalog's ids, `BundledEngineId`, read from the
// generated catalog (src/lib/db/compatibility.ts), so a type id the product ships is never refused here for want of a
// hand edit. Text of a type id's shape that names no bundled engine never reaches this enum (a provider package's
// engine or an unavailable entry, `seedEntrySchema`), so what it refuses is a type that is not text of that shape, and
// its refusal says what a type id is rather than listing ids: zod's own message lists the enum's values, and a build
// that bundles no engine has none to list.
const SeedDatabaseType = z.enum(SHIPPED_DATABASE_TYPES, {
  error:
    'type is not the type id of an installed engine and cannot name one: a type id is text of 1 to 64 ASCII letters, digits, ".", "_", "-" and spaces.',
});

const AGENT_CREDENTIAL_IN_DEFAULTS =
  "agentUser and agentPassword are set per connection and never in defaults: add the agent credential to each seed connection whose agent and MCP calls should run under it";

export const SeedDefaultsSchema = z.object({
  managed: z.boolean().optional(),
  environment: ConnectionEnvironmentSchema.optional(),
  ssl: SSLConfigSchema,
  // Refused rather than stripped (#246): a default would opt every later connection in to MCP.
  mcp: z
    .never({
      error:
        "mcp is set per connection and never in defaults: add mcp: true to each seed connection an MCP client may use",
    })
    .optional(),
  // Refused rather than stripped (#1089), like mcp: a default is merged only after the file is parsed,
  // past the refusal of an engine whose provider does not enforce the mode, so a merged default would
  // reach engines that ignore it.
  readOnly: z
    .never({
      error:
        "readOnly is set per connection and never in defaults: add readOnly: true to each seed connection that must refuse writes",
    })
    .optional(),
  // Refused rather than stripped, like mcp: a default would hand one agent principal to every later connection of the
  // file, on engines whose forms differ.
  agentUser: z.never({ error: AGENT_CREDENTIAL_IN_DEFAULTS }).optional(),
  agentPassword: z.never({ error: AGENT_CREDENTIAL_IN_DEFAULTS }).optional(),
  // Refused rather than stripped, like the agent credential: read roots name nodes on one server, so a default would
  // hand one server's roots to every later connection of the file.
  agentReadRoots: z
    .never({
      error:
        "agentReadRoots is set per connection and never in defaults: add the read roots to each seed connection whose agent and MCP reads they bound.",
    })
    .optional(),
});

export const SeedConnectionSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9-]+$/, "ID must be lowercase alphanumeric with hyphens"),
    name: z.string().min(1).max(128),
    type: SeedDatabaseType,
    host: z.string().optional(),
    port: z.number().int().min(1).max(65535).optional(),
    database: z.string().optional(),
    user: z.string().optional(),
    password: z.string().optional(),
    connectionString: z.string().optional(),
    environment: ConnectionEnvironmentSchema.optional(),
    group: z.string().max(64).optional(),
    color: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/)
      .optional(),
    roles: z.array(AllowedRoleSchema).min(1, "At least one role is required"),
    managed: z.boolean().optional(),
    ssl: SSLConfigSchema,
    serviceName: z.string().optional(),
    instanceName: z.string().optional(),
    // Cassandra only, and REQUIRED by that driver rather than optional to it: a seeded
    // Cassandra connection without it cannot open at all. Optional here because the
    // other type-ids have no use for the field; the provider is what refuses a
    // connection that omits it.
    localDataCenter: z.string().optional(),
    // MongoDB only: the database its credentials live in (`admin` in the ordinary
    // deployment). Optional because the driver falls back to the database being opened,
    // which is right only when the two are the same.
    authSource: z.string().optional(),
    // Elasticsearch only (#708): an API key pair, preferred over user/password when both
    // are set. Same silent-strip risk as every field on this schema - see the note below.
    // The refine below is the type gate: without it an OpenSearch seed that carries the
    // pair validates, is copied through, and the transport would have dropped it with
    // no error. Refuse at parse instead.
    apiKeyId: z.string().optional(),
    apiKeySecret: z.string().optional(),
    schema: z.string().optional(),
    // Read no catalog when this connection opens (#765). Declarable in the seed file
    // because the deployment that ships a 40,000-object owner is the one that knows, and
    // a managed connection is read-only in the UI, so nobody could tick the box there.
    // Unlike the maps in `secret-fields.ts` and `use-connection-payload.ts`, this
    // schema fails SILENTLY when a field is missing: zod strips an unknown key, so a seed
    // file setting it would round-trip as `undefined` with no error anywhere.
    skipObjectScan: z.boolean().optional(),
    // Visible to MCP clients (#246). Per connection and never a default, because a file-wide
    // default would turn the opt-in into an opt-out for every connection the file later gains.
    // Declared for the reason skipObjectScan is: zod strips an undeclared key silently, and a seed
    // file's opt-in would validate and vanish. src/lib/seed/connection-filter.ts copies it.
    mcp: z.boolean().optional(),
    // Refuse every write on this connection (#1089). Declared for the reason skipObjectScan is: zod
    // strips an undeclared key silently, and a seed file's read-only mode would validate and vanish,
    // leaving a connection that writes. A literal boolean, never a reference: it names no credential
    // and no address, so it is not in RESOLVABLE_FIELDS, and a `${ENV}` here fails this type at load,
    // naming the field. Accepted only on an engine whose provider enforces it (the second refine
    // below), and only on a managed seed (SeedConfigSchema).
    readOnly: z.boolean().optional(),
    // Db2 (#786), both InfluxDB types and Oxia: accept that a connection with no TLS sends its password or token in
    // cleartext, which the provider otherwise refuses. Declared for the reason skipObjectScan is: zod strips an
    // undeclared key silently, and a seed file's consent would validate and vanish, leaving a
    // connection the provider refuses with a message naming a field the file did set.
    allowInsecureAuth: z.boolean().optional(),
    // Databend and Snowflake: the warehouse statements run on, a compute name rather than a credential. Declared
    // for the reason skipObjectScan is: zod strips an undeclared key silently, and a seeded Databend Cloud connection
    // would lose the warehouse Cloud refuses to run without, a Snowflake one the warehouse it names over the user's
    // default.
    warehouse: z.string().optional(),
    // BigQuery only: the job location; absent, the provider detects it.
    location: z.string().optional(),
    // Snowflake only: the sign-in method. A string rather than an enum of `keypair` and `pat`,
    // because it is resolvable (`RESOLVABLE_FIELDS`) and the file is validated before anything is resolved, so an enum
    // would refuse a `${ENV}` reference here; the provider refuses any value other than `keypair` and `pat`.
    authMethod: z.string().optional(),
    // Snowflake only: the PEM private key's contents and the passphrase of an encrypted key, both secrets and both
    // resolvable, so a deployment keeps them in its environment or Vault. Declared for the reason skipObjectScan is:
    // zod strips an undeclared key silently, and a seeded key-pair connection would be refused for a key the file did
    // name.
    privateKey: z.string().optional(),
    privateKeyPassphrase: z.string().optional(),
    // Snowflake only: the role every statement runs as, which the provider requires. Declared for the reason
    // skipObjectScan is.
    role: z.string().optional(),
    // S3-compatible object storage only: the signing region. Declared for the reason skipObjectScan is: zod strips an
    // undeclared key silently, and a seeded connection to a server with a region of its own would be refused for a
    // region the file did name.
    region: z.string().optional(),
    // Kubernetes: the API path (also RabbitMQ's Path prefix), the namespaces the tree lists and the TLS server name,
    // the last two Kubernetes only. Declared for the reason skipObjectScan is: zod strips an undeclared key silently, and
    // a seeded connection behind a Rancher proxy or a reverse proxy would reach the proxy's own API with no word.
    apiPath: z.string().optional(),
    namespaces: z.string().optional(),
    tlsServerName: z.string().optional(),
    // The agent credential: the principal the agent execution profiles and MCP sign in as, the engine's own user field
    // (a database role, an etcd user, an S3 access key ID), and that principal's secret, or on a secret-only engine the
    // whole credential (a bearer token, a service-account key JSON). Declared for the reason skipObjectScan is: zod
    // strips an undeclared key silently, and a seed file's agent credential would validate and vanish, leaving its
    // agent and MCP calls under the connection's own login. Strings, because both are resolvable (RESOLVABLE_FIELDS)
    // and the file is validated before anything is resolved. Which engines take which is the grant of the engine
    // record the type names, its `grants.agentCredential`, read by the refine below; only on a managed seed
    // (SeedConfigSchema), and never in defaults.
    agentUser: z.string().optional(),
    agentPassword: z.string().optional(),
    // The read roots, the node ids beneath which agent mode and MCP read, a member core reads itself on an engine whose
    // grant states readRootsRequired. Declared for the reason skipObjectScan is: zod strips an undeclared key
    // silently, and a seed's roots would validate and vanish, leaving every agent and MCP read refused for roots the
    // file did declare. Accepted here whatever it holds, so that a bundled engine's load check (its validateSeed)
    // answers every case in its own words, a value that is not a list of strings included, framed with the connection's
    // id; a provider package engine's entry is held to core's form rule instead (refuseMalformedReadRoots).
    // Never resolved from a reference, and refused on an engine whose grant reads none (refuseReadRootsWhereNotRead).
    agentReadRoots: z.custom<readonly string[]>(() => true).optional(),
  })
  // A field only one engine's provider reads, refused at load on every other type: why, at that engine's row of
  // SEED_ONLY_FIELDS in src/lib/db/connection-fields.ts, or a provider package engine's `connection.seedOnly`.
  .superRefine(refuseSeedOnlyFields)
  // Read roots on an engine whose grant holds agent mode and MCP to none, read from the engine record's grant.
  .superRefine(refuseReadRootsWhereNotRead(servedGrants))
  // The type's own checks before any socket (SF-038), from the validateSeed of its row in CONNECTION_STRING, so an entry
  // that can never open is refused with the file, by name, instead of loading and failing only when it is opened. A
  // type without one is not checked here. The message names the connection and the field, never the value, since a
  // refused account URL may carry a token.
  .superRefine((conn, ctx) => {
    for (const { field, sentence } of connectionStringFor(conn.type).validateSeed?.(conn, isCredentialReference) ??
      []) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Seed connection "${conn.id}": ${field} is refused: ${atLoad(sentence)}`,
        path: [field],
      });
    }
  })
  // An MCP opt-in on an engine MCP is not offered for (#1089), read from the engine record's grant of exposure.
  .superRefine(refuseMcpWhereNotOffered(servedGrants))
  // An MCP opt-in without an agent credential on an engine MCP reads only under one, read from the engine record's
  // grant.
  .superRefine(refuseMcpWithoutAgentCredential(servedGrants))
  // An MCP opt-in without read roots on an engine MCP reads only beneath them, read from the engine record's grant.
  .superRefine(refuseMcpWithoutReadRoots(servedGrants))
  // An agent credential the engine's grant does not take, read from the engine record's grant.
  .superRefine(refuseInvalidAgentCredential(servedGrants))
  // A read-only mode on an engine Studio can write unguarded, read from the engine record's grant of write reach.
  .superRefine(refuseReadOnlyWhereOpen(servedGrants))
  // A read-only seed whose credential its type declares unsafe to rely on (src/lib/db/credential-warnings.ts): a
  // published default pair, or no secret where the type accepts none, so the mode would promise a boundary the
  // server does not keep. The file shows only literals, so a pair with a `${ENV}` or `${vault:...}` reference in
  // either field passes here and the type's provider checks the resolved value before it dials, while a password
  // the file leaves absent or empty is refused whatever the user is: load refuses what the file shows; resolution
  // refuses the rest. Read from the declared record, never a type-id branch. The message names the connection and
  // the field, never the value.
  .superRefine(refuseReadOnlyCredential(readOnlySeedRefusal))
  // A connection string the type's provider does not read (Spec A section 7): the provider would drop it in
  // silence and open whatever the other fields say, so the seed would be listed as one database and reach
  // another, or none. Read from CONNECTION_STRING_ACCEPTED, never a type-id branch. Any set value counts, a
  // reference included, because the file is validated before anything is resolved. The message names the
  // connection and the type, never the value.
  .superRefine((conn, ctx) => {
    if (conn.connectionString === undefined || CONNECTION_STRING_ACCEPTED[conn.type]) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Seed connection "${conn.id}" sets connectionString, which the ${conn.type} provider does not read: move the value into host, port, user, password and database`,
      path: ["connectionString"],
    });
  });

/**
 * The load's refusal of a read-only seed that is not managed (#1089). An editable seed is copied into
 * the browser of every user its roles admit, with its password and TLS client key
 * (`GET /api/connections/managed`), and the sidebar's Duplicate turns that copy into a connection of
 * the user's own, which `resolveServedConnection` returns verbatim and whose readOnly the user can clear, so
 * the mode would bind nobody. It names `defaults.managed` when the value came from there, because that
 * is the line to change.
 */
function unmanagedReadOnlyMessage(fromDefaults: boolean): string {
  const managed = fromDefaults ? "managed: false from defaults.managed" : "managed: false";
  return `readOnly: true needs a managed connection, and this one has ${managed}: an unmanaged seed is copied into the browser of every user its roles admit, with its password and TLS client key, and Duplicate turns that copy into a connection of the user's own whose readOnly can be cleared. Set managed: true on this connection, or remove readOnly.`;
}

/**
 * The load's refusal of an agent credential on a seed that is not managed. An unmanaged seed is copied into the
 * browser of every user its roles admit, with its credentials (`GET /api/connections/managed`), and Duplicate turns
 * that copy into a connection of the user's own, so the agent's secret would reach every browser. Both fields, though
 * `agentUser` alone is public, because a browser copy that carries either no longer resolves to the seed. It names
 * `defaults.managed` when the value came from there, as `unmanagedReadOnlyMessage` does.
 */
function unmanagedAgentCredentialMessage(fromDefaults: boolean): string {
  const managed = fromDefaults ? "managed: false from defaults.managed" : "managed: false";
  return `An agent credential needs a managed connection, and this one has ${managed}: an unmanaged seed is copied into the browser of every user its roles admit, with its credentials, and Duplicate turns that copy into a connection of the user's own. Set managed: true on this connection, or remove the agent credential.`;
}

/**
 * The text an unavailable entry's `type` may be: at most 64 ASCII letters, digits, `.`, `_`, `-` and spaces, the shape a
 * provider's type id can take. The type of an unavailable entry is repeated as written wherever the entry is listed (the
 * managed list, MCP, the refusal of a request that names it, the admin card, the log), so any other text, a misplaced
 * connection URL with its password say, is not kept: it fails the file at `connections.<n>.type` with the enum's
 * message, which repeats no value.
 */
const UNAVAILABLE_TYPE_SHAPE = /^[A-Za-z0-9._ -]{1,64}$/;

/** Whether `type` is text that names no provider and has the shape `UNAVAILABLE_TYPE_SHAPE` allows. */
const isUnavailableType = (type: unknown): type is string =>
  typeof type === "string" && !isDatabaseType(type) && UNAVAILABLE_TYPE_SHAPE.test(type);

/**
 * A seed entry whose `type` is text that names no provider this Studio has (FND-1): an engine of a newer Studio, or one
 * no admitted provider package serves, its type shaped as `UNAVAILABLE_TYPE_SHAPE` allows. Only the fields Studio reads from such an
 * entry are declared, each with the schema `SeedConnectionSchema` gives it, so they are checked as a known entry's are;
 * every other key, a credential, an address or `managed` included, is stripped unread, because Studio cannot validate
 * an engine field for an engine it does not have and must not hand an unvalidated credential to a browser. The entry is
 * checked whole, with the file, once its type names a provider. Built from `.shape` because `.pick()` refuses an object
 * with refinements.
 */
export const UnavailableSeedEntrySchema = z.object({
  id: SeedConnectionSchema.shape.id,
  name: SeedConnectionSchema.shape.name,
  type: z.string().regex(UNAVAILABLE_TYPE_SHAPE),
  roles: SeedConnectionSchema.shape.roles,
  environment: SeedConnectionSchema.shape.environment,
  group: SeedConnectionSchema.shape.group,
  color: SeedConnectionSchema.shape.color,
  mcp: SeedConnectionSchema.shape.mcp,
});

export type UnavailableSeedEntry = z.infer<typeof UnavailableSeedEntrySchema>;

/**
 * A seed file was read while boot had begun and not yet installed the server's engine catalog, and named a type that is
 * not a bundled type id, so its entry could be parsed only by a catalog that does not exist yet: a defect of Studio's own
 * composition order, never an entry set apart as unavailable.
 */
export class SeedCompositionOrderError extends Error {
  constructor() {
    super(
      "A seed file was read while the server's engine catalog was still being composed at boot. Boot installs the catalog before the server serves any request, so this read is a defect of Studio's own composition order.",
    );
    this.name = "SeedCompositionOrderError";
  }
}

/**
 * A seed file naming a type that is not a bundled type id was read after the server's engine catalog's boot ended by an
 * error before it installed the catalog: the boot's failure, never an entry set apart as unavailable.
 */
export class SeedCatalogBootUnfinishedError extends Error {
  constructor() {
    super(
      "A seed file was read after the server's engine catalog's boot began and did not finish: the boot ended by an error before it installed the catalog, so no engine of a provider package is served.",
    );
    this.name = "SeedCatalogBootUnfinishedError";
  }
}

/**
 * The record of the engine a provider package serves that `type` names, or undefined for a value that is not text, a
 * bundled type id (which `SeedConnectionSchema` parses), or text no admitted package serves. It reads the boot's state
 * first, only for text that is not a bundled type id, so a file of bundled engines never throws for the boot's state
 * (it reads only the served engines' seed-only rows, `servedSeedOnlyRows`): a read while boot
 * has begun and not installed the catalog throws `SeedCompositionOrderError`, and a read after a boot that ended
 * unfinished `SeedCatalogBootUnfinishedError`. With nothing installed and no boot begun (a unit test, the library) no
 * package is served, so such a type is unavailable.
 */
function servedSeedEngine(type: unknown): EngineRecord | undefined {
  if (typeof type !== "string" || isDatabaseType(type)) return undefined;
  if (serverCatalogBootUnfinished()) throw new SeedCatalogBootUnfinishedError();
  if (serverCatalogBooting()) throw new SeedCompositionOrderError();
  return servedEngines().get(type);
}

/**
 * The members a seed entry of a provider package's engine may write whatever its engine declares: what every seed entry
 * is (its id, name, type, roles and where it is listed), the operator's grant and the opt-ins Studio decides by the
 * engine's grants (`managed`, `mcp`, `readOnly`, the agent credential, the read roots), its TLS settings, which the open context hands
 * the package only in a mode its declaration lists (src/lib/provider-host/open-context.ts), and `skipObjectScan`.
 */
const COMMON_SEED_MEMBERS: readonly string[] = [
  "id",
  "name",
  "type",
  "roles",
  "environment",
  "group",
  "color",
  "managed",
  "ssl",
  "mcp",
  "readOnly",
  "skipObjectScan",
  "agentUser",
  "agentPassword",
  "agentReadRoots",
];

/**
 * A seed entry of a provider package's engine with each member at its `SeedConnectionSchema` schema and its type as
 * text. Which members an entry may write is its engine's (`packageSeedSchema`): a field name of the contract's
 * vocabulary is a member here, so a field the engine declares is checked as a bundled entry's is and never stripped
 * unread, and `projectPackageSeedConnection` (src/lib/seed/connection-filter.ts) reads each declared field by its
 * name, so tsc refuses a vocabulary name this schema lacks.
 */
const PackageSeedFieldsSchema = z.object({ ...SeedConnectionSchema.shape, type: z.string() });

/** A parsed seed entry of a provider package's engine: a seed connection whose type is that engine's id. */
export type PackageSeedConnection = z.infer<typeof PackageSeedFieldsSchema>;

/** A parsed seed connection of a bundled engine or of a provider package's engine, as a seed file's `connections` holds. */
export type SeedFileConnection = SeedConnection | PackageSeedConnection;

/** Whether `conn` is a bundled engine's, which `SeedConnectionSchema` parsed, rather than a provider package engine's. */
export const isBundledSeedConnection = (conn: SeedFileConnection): conn is SeedConnection => isDatabaseType(conn.type);

/**
 * Whether a seed entry's value of `field` is the value the package receives, and so is judged whole by the load's
 * checks of a provider package engine's entry. A credential reference written in a field the resolver resolves
 * (`isResolvableSeedField`, with the fields `engine` declares resolvable), in a file not read in literal mode
 * (`literalValues`, SEED_LITERAL_VALUES), names a value the file does not hold, so it is not judged whole. Every other
 * value, reference text in a field the resolver never resolves or any value of a file read in literal mode, is the
 * value the package receives and is judged whole.
 */
function judgedWhole(
  engine: EngineRecord,
  values: Readonly<Record<string, unknown>>,
  literalValues: boolean,
): (field: string) => boolean {
  return (field) => {
    const value = values[field];
    if (literalValues || !isResolvableSeedField(field, engine.connection.resolvableFields)) return true;
    return typeof value !== "string" || !isCredentialReference(value);
  };
}

/** The members a seed entry of a provider package's engine may write that its seed check reads beyond its own fields. */
const SEED_CHECK_COMMON_MEMBERS: readonly string[] = ["mcp", "agentUser", "agentPassword"];

/**
 * The members a seed check of `engine`, a provider package's engine, reads for `conn`, in this order: its own
 * (`packageSeedFields`), then `mcp`, `agentUser` and `agentPassword`, then `agentReadRoots` where the engine's grant
 * states `readRootsRequired` and the entry's roots pass core's form rule (`refuseMalformedReadRoots`). Where the grant
 * does not state it, the load refuses the roots (`refuseReadRootsWhereNotRead`), and where they fail the rule the load
 * refuses them too, and zod runs every refinement of an entry whatever an earlier one refused, so the check is never
 * handed roots Studio refuses. A refusal of the check names one of them.
 */
function seedCheckMembers(engine: EngineRecord, conn: PackageSeedConnection): readonly string[] {
  return [
    ...new Set([
      ...packageSeedFields(engine),
      ...SEED_CHECK_COMMON_MEMBERS,
      ...(engine.grants.readRootsRequired && malformedReadRoots(engine, conn) === null
        ? (["agentReadRoots"] as const)
        : []),
    ]),
  ];
}

/**
 * Whether `member` is of the secret class for `engine`: a member core's connection map classifies `secret` (a
 * password, a private key, an agent password, a connection string, among them), or a field the engine declares for
 * itself that Studio grants the secret class (`grants.connectionFieldClasses`).
 */
function isSecretMember(engine: EngineRecord, member: string): boolean {
  if (Object.hasOwn(CONNECTION_FIELDS, member))
    return CONNECTION_FIELDS[member as keyof DatabaseConnection] === "secret";
  return engine.grants.connectionFieldClasses.some(
    ({ field, class: granted }) => field === member && granted === "secret",
  );
}

/** `value` copied and frozen with every object and list it holds, so nothing handed shares an object with the entry. */
function deepFrozenCopy<T>(value: T): T {
  const copy = structuredClone(value);
  const pending: unknown[] = [copy];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next !== "object" || next === null) continue;
    Object.freeze(next);
    pending.push(...Object.values(next));
  }
  return copy;
}

/**
 * What the seed check of `engine` is handed for the parsed entry `conn`, of a file read in literal mode or not
 * (`literalValues`), as one deep-frozen record (the SDK's `SeedCheckEntry`), each list in the order of `members`:
 * - `fields`: each member the entry writes that is judged whole (`judgedWhole`) and not of the secret class
 *   (`isSecretMember`), as the file writes it;
 * - `unjudged`: each member the entry writes that is not judged whole, a credential reference Studio resolves after
 *   the load, by name, its text never handed;
 * - `nonBlankSecrets`: each member of the secret class the entry writes as a text that is not blank, read as the
 *   bundled engines' seed checks read a secret (absent or only white space is blank), a reference among them, by name,
 *   its value never handed.
 */
function seedCheckEntry(
  engine: EngineRecord,
  conn: PackageSeedConnection,
  literalValues: boolean,
  members: readonly string[],
): SeedCheckEntry {
  const values: Readonly<Record<string, unknown>> = conn;
  const whole = judgedWhole(engine, values, literalValues);
  const fields: Record<string, unknown> = {};
  const unjudged: string[] = [];
  const nonBlankSecrets: string[] = [];
  for (const member of members) {
    const value = values[member];
    if (value === undefined) continue;
    if (!whole(member)) unjudged.push(member);
    if (isSecretMember(engine, member)) {
      if (typeof value === "string" && value.trim() !== "") nonBlankSecrets.push(member);
      continue;
    }
    if (whole(member)) fields[member] = value;
  }
  return deepFrozenCopy({ fields, unjudged, nonBlankSecrets });
}

/**
 * The load's refusals by the seed check of `engine`, a provider package's engine
 * (`connection.connectionString.seedCheck`), for a file read in literal mode or not (`literalValues`): the check runs
 * on Studio's server through the package's function table (`checkPackageSeed` in
 * src/lib/provider-host/package-functions.ts), once per entry of the engine at each parse, handed `seedCheckEntry`'s
 * record. An engine that names no check is not called.
 *
 * Each refusal is one issue at the field it names, in the check's order: in the check's own sentence, the "Nothing was
 * sent." ending cut (`atLoad`), where the record's grant of its package's own words is `"scrubbed"`, through core's
 * scrub of the entry's secret-class values (`connectionTextScrub`), so a sentence holding one is withheld whole; and
 * in Studio's sentence naming the field alone where it is `"code-only"`. A check that failed refuses the entry once,
 * at its type, in Studio's sentence naming the engine, never the value or anything the check wrote.
 */
function refuseBySeedCheck(engine: EngineRecord, literalValues: boolean) {
  return (conn: PackageSeedConnection, ctx: z.RefinementCtx): void => {
    if (engine.client.connectionString.seedCheck === null) return;
    const members = seedCheckMembers(engine, conn);
    const checked = checkPackageSeed(engine, seedCheckEntry(engine, conn, literalValues, members), members);
    if (checked.kind === "failed") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Seed connection "${conn.id}" is refused: the ${engine.id} engine's provider package's seed check failed, so this LibreDB Studio cannot check the connection before it opens and does not load it.`,
        path: ["type"],
      });
      return;
    }
    if (checked.refusals.length === 0) return;
    const scrub =
      engine.grants.ownWords === "scrubbed"
        ? connectionTextScrub(conn as unknown as SecretFieldRecord, undefined, "any")
        : null;
    for (const { field, sentence } of checked.refusals) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          scrub === null
            ? `Seed connection "${conn.id}": ${field} is refused by the ${engine.id} engine's provider package's seed check.`
            : `Seed connection "${conn.id}": ${field} is refused: ${scrubProviderText(scrub, atLoad(sentence))}`,
        path: [field],
      });
    }
  };
}

/**
 * The load's refusal of the first field the engine's field rules refuse (docs/providers/CONTRACT.md, clause M-33), read
 * by the dialog's own evaluator over the record's rules (`connectionFieldRuleRefusal` in
 * src/lib/db/connection-field-rules.ts), so a seed file is refused what the dialog refuses, except a required field the
 * entry's agent credential meets, with its sentence framed as the seed check's and the "Nothing was sent." ending cut.
 * A value not judged whole (`judgedWhole`) counts as set for `required` and is matched by no format or length range,
 * while a named check still reads it, and a package's check is one Studio cannot run, which refuses any value. A
 * required `user` or `password` left blank is met by the agent credential the record's grants take, complete in their
 * form, only where the entry's own login leaves a required secret blank (`agentCredentialStandIn`): both read-only
 * sessions open as the agent, and the open check refuses the editor's session that blank secret, so no session opens
 * with the blank field. With every required secret set, the editor's session would open with the entry's own login,
 * so a blank required user beside it is refused as without an agent credential. The dialog is handed no stand-in, as
 * it tests the connection's own login. Names the field, never the value.
 */
function refuseByFieldRules(engine: EngineRecord, literalValues: boolean) {
  return (conn: PackageSeedConnection, ctx: z.RefinementCtx): void => {
    const values: Readonly<Record<string, unknown>> = conn;
    const refusal = connectionFieldRuleRefusal(
      engine.fieldRules,
      values,
      judgedWhole(engine, values, literalValues),
      agentCredentialStandIn(engine, values),
    );
    if (refusal === undefined) return;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Seed connection "${conn.id}": ${refusal.field} is refused: ${atLoad(refusal.sentence)}`,
      path: [refusal.field],
    });
  };
}

/**
 * The load's refusal of each select field of `checked` whose value is not one of the choices the engine declares for it
 * (`connection.dialog.options`), as the dialog offers only those choices: every select field of a provider package's
 * engine, and each select field a bundled engine declares for itself (`legacySeedSchema`), so a core select of a
 * bundled engine keeps the checks of its own. A value not judged whole (`judgedWhole`) is not checked, since
 * the file does not hold the value the provider receives. Names the connection, the field and the engine, and neither
 * the value written nor the declared choices: a choice is package text with no character pattern, and this sentence
 * reaches the server log and the admin seed report.
 */
function refuseUndeclaredChoices(engine: EngineRecord, literalValues: boolean, checked: readonly string[]) {
  return (conn: PackageSeedConnection | SeedConnection, ctx: z.RefinementCtx): void => {
    const values: Readonly<Record<string, unknown>> = conn;
    const whole = judgedWhole(engine, values, literalValues);
    for (const { field, choices } of engine.client.connection.form.dialog.options) {
      if (!checked.includes(field)) continue;
      const value = values[field];
      if (value === undefined || !whole(field)) continue;
      if (choices.some((choice) => choice.value === value)) continue;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Seed connection "${conn.id}": ${field} is refused: it is not one of the choices the ${engine.id} engine declares for this field. Write one of the choices its connection dialog offers, or remove ${field} from this connection.`,
        path: [field],
      });
    }
  };
}

/** `readOnlySeedRefusal` over the declared credential warnings of the engine record `type` names. */
function servedReadOnlySeedRefusal(type: string, credential: SeedCredential): string | undefined {
  return readOnlySeedRefusalIn(servedEngineRecord(type).connection.credentialWarnings, credential);
}

/** The schema of an engine's seed entries and the members an entry may write. */
interface PackageSeedSchema {
  readonly entry: z.ZodType<PackageSeedConnection>;
  readonly fields: z.ZodType<PackageSeedConnection>;
  readonly members: ReadonlySet<string>;
}

/**
 * Each provider package engine's seed schema, composed once per record for a file whose references are resolved and
 * once for a file read in literal mode.
 */
const PACKAGE_SEED_SCHEMAS: Readonly<Record<"resolved" | "literal", WeakMap<EngineRecord, PackageSeedSchema>>> = {
  resolved: new WeakMap(),
  literal: new WeakMap(),
};

/**
 * The seed schema of `engine`, a provider package's engine, for a file read in literal mode or not (`literalValues`),
 * composed from its record when an entry of it is first parsed in that mode and kept for the record's life, so a catalog installed later is never answered from an earlier composition:
 * - `members`: the common members (`COMMON_SEED_MEMBERS`) and the engine's own (`packageSeedFields`): its declared
 *   connection fields, its declared seed-only names and `connectionString` where its record accepts one and grants
 *   `opensLocalFile`; every other
 *   key an entry writes is refused by its name (`seedEntrySchema`);
 * - `fields`: `PackageSeedFieldsSchema`, each member checked as `SeedConnectionSchema` checks it, with each field the
 *   engine declares for itself (its grants' `connectionFieldClasses`, which list every one) as optional text, so zod
 *   keeps it for the copy rather than stripping a name core's schema does not hold;
 * - `entry`: `fields` with the engine's own rules, in this order: its field rules in that mode (`refuseByFieldRules`), its
 *   declared choices of each select field in that mode (`refuseUndeclaredChoices`), the read roots refusal over the
 *   record's grants (`refuseReadRootsWhereNotRead`), core's form rule of the read roots where the record's grant reads
 *   them (`refuseMalformedReadRoots`), its seed check in that mode (`refuseBySeedCheck`), the agent
 *   credential and read-only refusals over the record's grants
 *   (`servedGrants`), and the read-only credential refusal over the record's declared warnings (clause M-30). No
 *   bundled table is read: an entry of a package's engine is checked by what its package declares and Studio grants.
 *   Its MCP opt-in is kept as written and decided by MCP itself, by the same grants, when it lists or opens the
 *   connection (`mcpConnectionUnavailable` in src/lib/mcp/availability.ts and the open checks of
 *   src/lib/mcp/context.ts): a seed of an engine no register row offers to MCP is listed with the exposure refusal, as
 *   the out-of-tree acceptance's MCP step holds (scripts/out-of-tree-acceptance.ts), rather than failing the file.
 */
function packageSeedSchema(engine: EngineRecord, literalValues: boolean): PackageSeedSchema {
  const schemas = PACKAGE_SEED_SCHEMAS[literalValues ? "literal" : "resolved"];
  const known = schemas.get(engine);
  if (known !== undefined) return known;
  const fields = PackageSeedFieldsSchema.and(
    z.object(
      Object.fromEntries(engine.grants.connectionFieldClasses.map(({ field }) => [field, z.string().optional()])),
    ),
  );
  const entry = fields
    .superRefine(refuseByFieldRules(engine, literalValues))
    .superRefine(
      refuseUndeclaredChoices(
        engine,
        literalValues,
        engine.client.connection.form.dialog.options.map(({ field }) => field),
      ),
    )
    .superRefine(refuseReadRootsWhereNotRead(servedGrants))
    .superRefine(refuseMalformedReadRoots(engine))
    .superRefine(refuseBySeedCheck(engine, literalValues))
    .superRefine(refuseInvalidAgentCredential(servedGrants))
    .superRefine(refuseReadOnlyWhereOpen(servedGrants))
    .superRefine(refuseReadOnlyCredential(servedReadOnlySeedRefusal));
  const schema: PackageSeedSchema = Object.freeze({
    entry,
    fields,
    members: new Set([...COMMON_SEED_MEMBERS, ...packageSeedFields(engine)]),
  });
  schemas.set(engine, schema);
  return schema;
}

/**
 * The members of a seed entry of `engine`, a provider package's engine, beyond the common ones, without duplicates:
 * its declared connection fields (`connection.fields`), its declared seed-only names (`connection.seedOnly.fields`,
 * which need not be among the fields, clause M-11), and `connectionString` where its record accepts one
 * (`connection.connectionStringAccepted`) and grants `opensLocalFile`, the pair under which the file admission
 * (`namedFile` through `admittedFile` in src/lib/db/provider-files.ts) reads a connection string whether or not the
 * engine lists the field. Elsewhere an unlisted connection string has no reader: the package is handed only its
 * declared fields (`declaredValues` in src/lib/provider-host/open-context.ts), so the schema refuses it by name. The
 * seed schema takes these members and the listed connection carries them (`projectPackageSeedConnection` in
 * ./connection-filter), so a member the schema admits never vanishes before the open reads it.
 */
export function packageSeedFields(engine: EngineRecord): readonly string[] {
  return [
    ...new Set<string>([
      ...engine.connection.fields,
      ...(engine.connection.seedOnly?.fields ?? []),
      ...(engine.connection.connectionStringAccepted && engine.grants.opensLocalFile
        ? (["connectionString"] as const)
        : []),
    ]),
  ];
}

/** The refusal of a key a seed entry of a provider package's engine writes that its engine does not declare. */
function undeclaredMemberRefusal(id: string, type: string, key: string): string {
  return `Seed connection "${id}": ${key} is refused: the ${type} engine's provider package declares no such connection field, so its provider would never read it. Remove ${key} from this connection.`;
}

type SeedEntry = SeedFileConnection | UnavailableSeedEntry;

/**
 * Whether a parsed entry is a connection, a bundled engine's or a provider package engine's, rather than an entry whose
 * type names no provider.
 */
export const isSeedConnection = (entry: SeedEntry): entry is SeedFileConnection =>
  isDatabaseType(entry.type) || servedSeedEngine(entry.type) !== undefined;

/**
 * The names `SeedConnectionSchema` does not take that a seed-only row of a served engine names (`servedSeedOnlyRows`),
 * a bundled engine's or a provider package engine's: a field an engine declares for itself and refuses on every other
 * engine's seed. Each bundled engine's seed schema takes them as text, so `refuseSeedOnlyFields` reads one off another
 * engine's entry and refuses it with its owner's sentence, at its place among the refinement's issues, rather than
 * letting the object schema strip it unread.
 */
function declaredSeedOnlyNames(): readonly string[] {
  return [
    ...new Set(
      servedSeedOnlyRows().flatMap(([, row]) =>
        row.fields.filter((field) => !Object.hasOwn(SeedConnectionSchema.shape, field)),
      ),
    ),
  ];
}

/** A bundled engine's seed schema and its fields without the object-level refinements (`legacySeedSchema`). */
interface LegacySeedSchema {
  readonly entry: z.ZodType<SeedConnection>;
  readonly fields: z.ZodType<SeedConnection>;
}

/** `SeedConnectionSchema` and its fields without its object-level refinements, for an entry of no engine. */
const CORE_SEED_SCHEMA: LegacySeedSchema = Object.freeze({
  entry: SeedConnectionSchema,
  fields: z.object(SeedConnectionSchema.shape),
});

/**
 * Each bundled engine record's seed schema, composed once per record under each set of served engines
 * (`servedEngines`, one Map per installed catalog and one while none is installed), since the seed-only names it takes
 * are the served engines', and once for a file whose references are resolved and once for a file read in literal mode,
 * since its declared choice check reads the mode (`refuseUndeclaredChoices`).
 */
const LEGACY_SEED_SCHEMAS = new WeakMap<
  ReadonlyMap<string, EngineRecord>,
  Readonly<Record<"resolved" | "literal", WeakMap<EngineRecord, LegacySeedSchema>>>
>();

/**
 * The seed schema of `engine`, a bundled engine's record, for a file read in literal mode or not (`literalValues`):
 * `SeedConnectionSchema`, its refinements kept and in their order, extended by each field the engine declares for
 * itself (`client.connection.declaredFields`) and each name of `declaredSeedOnlyNames`, each optional text, so a seed
 * keeps its engine's own field and another engine's seed-only field is refused by name; every other key is stripped as
 * `SeedConnectionSchema` strips it. A declared field is never a number, since its control is a text box, a text area or
 * a select, so a value of another type is refused at the field. After `SeedConnectionSchema`'s own refinements, a
 * declared select's value outside the choices the engine declares for it is refused (`refuseUndeclaredChoices`, over
 * the declared fields alone). `fields` is the same shape without the object-level refinements: what a refused entry
 * still parses to.
 */
function legacySeedSchema(engine: EngineRecord, literalValues: boolean): LegacySeedSchema {
  const served = servedEngines();
  let modes = LEGACY_SEED_SCHEMAS.get(served);
  if (modes === undefined) {
    modes = Object.freeze({
      resolved: new WeakMap<EngineRecord, LegacySeedSchema>(),
      literal: new WeakMap<EngineRecord, LegacySeedSchema>(),
    });
    LEGACY_SEED_SCHEMAS.set(served, modes);
  }
  const schemas = modes[literalValues ? "literal" : "resolved"];
  const known = schemas.get(engine);
  if (known !== undefined) return known;
  const declared = engine.client.connection.declaredFields.map(({ name }) => name);
  const names = [...new Set([...declared, ...declaredSeedOnlyNames()])];
  const extra = Object.fromEntries(names.map((name) => [name, z.string().optional()]));
  const extended = SeedConnectionSchema.safeExtend(extra);
  // Typed as the core entry it extends: a name computed at run time widens the inferred shape to an index signature of
  // text, which no reader of a parsed entry reads; a declared value is read by its name (`projectSeedConnection` in
  // ./connection-filter.ts).
  const entry = extended as unknown as z.ZodType<SeedConnection>;
  const schema: LegacySeedSchema = Object.freeze({
    entry: entry.superRefine(refuseUndeclaredChoices(engine, literalValues, declared)),
    fields: z.object(extended.shape) as unknown as z.ZodType<SeedConnection>,
  });
  schemas.set(engine, schema);
  return schema;
}

/**
 * One entry of `connections` of a file read in literal mode or not (`literalValues`), parsed by the schema its type
 * chooses before any other field is read: an engine an admitted provider package serves (`servedSeedEngine`) by that
 * engine's seed schema for that mode (`packageSeedSchema`), a type that
 * is text, names no provider and has the shape `UNAVAILABLE_TYPE_SHAPE` allows by `UnavailableSeedEntrySchema`, every
 * bundled engine's entry by its seed schema (`legacySeedSchema`), and every other entry by `SeedConnectionSchema`, so a
 * missing, empty, non-text or otherwise shaped type still fails the file
 * with the enum's message. A package engine's entry whose fields parse is also refused for each key it writes that its
 * engine's schema does not take, one issue per key at the key, naming it and never its value, beside the schema's own
 * issues. The chosen schema's issues are forwarded as they are, so each keeps its code, message and
 * path under `connections.<n>`. A union would report a known entry's own issue as the union's instead.
 *
 * Zod runs the file's own refinements below only while no issue before them is marked to stop the parse, and an issue
 * forwarded from a transform stops it unless it says `continue: true`. In an array of `SeedConnectionSchema`, the
 * file's refinements still ran beside an entry refused only by that schema's object-level refinements (an engine that
 * does not offer readOnly, say), so the file reported both. That case is kept: when the entry's fields parse, its
 * issues are forwarded with `continue: true` and its fields are what the file's refinements read. Any other refusal
 * stops the parse there, as a field of the wrong type always did.
 */
const seedEntrySchema = (literalValues: boolean) =>
  z.unknown().transform((value, ctx): SeedEntry => {
    const type = typeof value === "object" && value !== null ? (value as { readonly type?: unknown }).type : undefined;
    const engine = servedSeedEngine(type);
    if (engine !== undefined) {
      const schema = packageSeedSchema(engine, literalValues);
      const fields = schema.fields.safeParse(value);
      const written = typeof value === "object" && value !== null ? Object.keys(value) : [];
      const undeclared = fields.success ? written.filter((key) => !schema.members.has(key)) : [];
      if (fields.success) {
        for (const key of undeclared) {
          const message = undeclaredMemberRefusal(fields.data.id, engine.id, key);
          ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: [key], continue: true });
        }
      }
      const connection = schema.entry.safeParse(value);
      if (connection.success && undeclared.length === 0) return connection.data;
      for (const issue of connection.error?.issues ?? []) ctx.addIssue({ ...issue, continue: fields.success });
      return fields.success ? fields.data : z.NEVER;
    }
    if (isUnavailableType(type)) {
      const unavailable = UnavailableSeedEntrySchema.safeParse(value);
      if (unavailable.success) return unavailable.data;
      for (const issue of unavailable.error.issues) ctx.addIssue({ ...issue });
      return z.NEVER;
    }
    // A bundled engine's entry by its own seed schema, any other type by `SeedConnectionSchema`, whose type refuses it.
    const schema = isDatabaseType(type) ? legacySeedSchema(servedEngineRecord(type), literalValues) : CORE_SEED_SCHEMA;
    const connection = schema.entry.safeParse(value);
    if (connection.success) return connection.data;
    const fields = schema.fields.safeParse(value);
    for (const issue of connection.error.issues) ctx.addIssue({ ...issue, continue: fields.success });
    return fields.success ? fields.data : z.NEVER;
  });

/**
 * One seed entry parsed as an entry of a seed file read in literal mode is (`seedEntrySchema`), by the schema its type
 * chooses: an entry built in memory from values no reference is resolved in, a discovered CapRover service's
 * (`mapToSeedConnection` in ./discovery-fingerprint.ts), so it takes the path the same entry written in such a file
 * takes, a provider package engine's through that engine's seed schema. Governance validates each record it merges
 * from a governed row and its credentials by it too (`admitConnectionRows` in src/lib/governance/admission.ts), since a
 * governed value is never resolved either. An entry whose type names no provider parses as an `UnavailableSeedEntry`,
 * which `isSeedConnection` tells apart.
 */
export const LiteralSeedEntrySchema = seedEntrySchema(true);

/**
 * A seed file, its entries parsed by `seedEntrySchema` for a file read in literal mode or not (`literalValues`): the
 * mode decides only which values the load's checks judge whole (`judgedWhole`): a package engine's field rules, seed
 * check and declared choices, and the choices of a select a bundled engine declares for itself.
 */
const seedConfigSchema = (literalValues: boolean) =>
  z
    .object({
      version: z.literal("1"),
      defaults: SeedDefaultsSchema.optional(),
      connections: z.array(seedEntrySchema(literalValues)).min(1, "At least one connection is required"),
    })
    // One issue per repeated id, at the path of its first repeat, so the error names the id. A seed id is a name, not
    // a value, so naming it is allowed.
    .superRefine((cfg, ctx) => {
      const seen = new Set<string>();
      const reported = new Set<string>();
      cfg.connections.forEach((conn, index) => {
        if (!seen.has(conn.id)) {
          seen.add(conn.id);
          return;
        }
        if (reported.has(conn.id)) return;
        reported.add(conn.id);
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Connection id "${conn.id}" is declared more than once`,
          path: ["connections", index, "id"],
        });
      });
    })
    // Here and not on SeedConnectionSchema, because `defaults.managed` is merged only after parsing
    // (connection-filter.ts): the effective value is the connection's own, else the default, else true,
    // the precedence mergeDefaults and filterByRoles apply.
    .superRefine((cfg, ctx) => {
      cfg.connections.forEach((conn, index) => {
        if (!isSeedConnection(conn) || conn.readOnly !== true) return;
        if ((conn.managed ?? cfg.defaults?.managed ?? true) === true) return;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: unmanagedReadOnlyMessage(conn.managed === undefined),
          path: ["connections", index, "readOnly"],
        });
      });
    })
    // Here for the reason the read-only refusal above is: the effective managed value needs `defaults`.
    .superRefine((cfg, ctx) => {
      cfg.connections.forEach((conn, index) => {
        if (!isSeedConnection(conn)) return;
        const field = AGENT_FIELDS.find((name) => conn[name] !== undefined);
        if (field === undefined) return;
        if ((conn.managed ?? cfg.defaults?.managed ?? true) === true) return;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: unmanagedAgentCredentialMessage(conn.managed === undefined),
          path: ["connections", index, field],
        });
      });
    })
    // The parsed entries, split: `connections` holds every entry whose type is a bundled type id or an engine an admitted
    // provider package serves, in file order, and `unavailable` every entry whose type names no provider (FND-1), in file
    // order, so no consumer of `connections` meets an entry it cannot open.
    .transform(({ connections, ...config }) => ({
      ...config,
      connections: connections.filter((entry): entry is SeedFileConnection => isSeedConnection(entry)),
      unavailable: connections.filter((entry): entry is UnavailableSeedEntry => !isSeedConnection(entry)),
    }));

/** A seed file whose `${ENV}` and `${vault:...}` references are resolved, as it is read while SEED_LITERAL_VALUES is off. */
export const SeedConfigSchema = seedConfigSchema(false);

/** A seed file read in literal mode (SEED_LITERAL_VALUES): no reference in it is resolved, so every value is judged as written. */
export const LiteralSeedConfigSchema = seedConfigSchema(true);

export type SeedConnection = z.infer<typeof SeedConnectionSchema>;
export type SeedDefaults = z.infer<typeof SeedDefaultsSchema>;
export type SeedConfig = z.infer<typeof SeedConfigSchema>;

export interface ManagedConnection extends DatabaseConnection, WithLiteralSeedFile {
  managed: boolean;
  roles: string[];
  seedId: string;
  /** Visible to MCP clients (#246); absent on the built-in samples, which never opt in. */
  mcp?: boolean;
  /**
   * Set in code after the role filter, by the discovery source on every discovered connection and, for an
   * operator entry, by src/lib/seed/index.ts when the operator loader's fill read it as literal (every
   * file-like entry while SEED_LITERAL_VALUES is on); never read from a file;
   * stripped by GET /api/connections/managed. A connection carrying it is used with its values as
   * written: no `${NAME}` or `${vault:...}` in it is resolved. An operator entry read in literal mode also carries
   * LITERAL_SEED_FILE, the second marker, which keeps the server's own cloud identity off it; a discovered row does not.
   */
  literal?: true;
  /**
   * The Kubernetes Secret this connection's credentials come from. Set in code after the role filter, by a Kubernetes
   * discovery source, as `literal` is; never read from a file, because SeedConnectionSchema does not declare it;
   * stripped by GET /api/connections/managed. With the Kubernetes access review on, the connection carries
   * KUBERNETES_REVIEWED_ROLE and is listed and opened only for a session the review allows to `get` this Secret
   * (src/lib/kubernetes-access/gate.ts), and with it off for the admin role only, through the role filter
   * (src/lib/seed/index.ts).
   */
  kubernetesSecret?: { readonly namespace: string; readonly name: string };
  /**
   * Set in code by projectSeedConnection (src/lib/seed/connection-filter.ts) when the operator's own `roles` offer this
   * seed to any role but admin (`user`, `*`, a custom role, or the role reserved for the Kubernetes access review), read
   * before the projection narrows `roles` to the caller's. Never read from a file, because SeedConnectionSchema does not
   * declare it; stripped by GET /api/connections/managed. editorExecutionContext (src/lib/api/execution-context.ts)
   * decides the file-access posture from it, so every caller of one seed gets one posture and one cached handle.
   */
  sharedWithNonAdminRoles?: true;
  /**
   * Under governance only, set by GET /api/connections/managed from the grant level the record was resolved for: "read"
   * when statements run under the connection's read credential. Never read from a file.
   */
  access?: "read" | "write";
}

/**
 * Why a built-in sample (src/lib/seed/samples.ts) has no file to list: no seed assets directory is set (SEED_ASSETS_DIR
 * unset or blank) while its file is not in place, its asset is not in the seed assets directory or, for a sample a
 * provider package declares, in its package, its asset could not be read, its asset is not the pinned one, the copy
 * into the data directory failed, the copy met an error it does not know (a defect), its target was refused before
 * any copy because its path could not be checked or names one of the server's own storage files or another sample's
 * file, its file was in place and a later request could not find it or check its path, or the provider package of its
 * engine was refused at boot (`provider-refused`).
 */
export type SampleUnavailableReason =
  | "asset-directory-unset"
  | "asset-missing"
  | "asset-unreadable"
  | "digest-mismatch"
  | "copy-failed"
  | "copy-defect"
  | "target-unreadable"
  | "target-reserved"
  | "target-conflict"
  | "target-lost"
  | "provider-refused";

/**
 * A built-in sample that is enabled and offered to the caller's roles but has no file, as GET /api/connections/managed
 * answers it in `unavailableSamples`. It is never a connection: no picker, route or MCP tool can reach it, and the
 * browser draws it as a row with its sentence and no action. The sentence names no path and no secret; the server log
 * names the path.
 */
export interface UnavailableSample {
  readonly seedId: string;
  readonly name: string;
  readonly reason: SampleUnavailableReason;
  readonly sentence: string;
}
