/**
 * Planted packages of engines whose containers a question to the agent can be limited to, admitted by Studio's own
 * admission, and a server each case decides: what it lists below each container and what it counts in one. For the
 * tests of a limited question and of the lists a person chooses from.
 */
import { randomUUID } from "node:crypto";
import type { OpenContext, TreeAnswerOf, TreeContainersAnswer, TreeRequest } from "@libredb/provider-sdk/calls";
import { languageDataSha256 } from "@libredb/provider-sdk/digests";
import type { ObjectModel } from "@libredb/provider-sdk/manifest";
import { acmetextData } from "./declared-agent-language";
import { type EditableEngine, plantedAgentCredential, withStatementLanguageData } from "./package-catalog";
import { admitSessionPackages, declaredGrammarSha256, type SessionPackage, setHooks } from "./package-session-fixture";
import { plantedSqlAgent } from "./planted-sql-agent";
import { SCHEMA_MODEL } from "./server-level-package";

/** One level of containers, "Folder". */
export const ONE = "acmewithinone";
/** Two levels, "Database" over "Schema", addressed only whole. */
export const TWO = "acmewithintwo";
/** Two levels, of which an agent's session reads its own schema only. */
export const SCOPED = "acmewithinscoped";
/** One level, of which an agent's session lists nothing. */
export const SILENT = "acmewithinsilent";
/** No level at all. */
export const FLAT = "acmewithinflat";
/** Two levels, asked in a language of its own whose package does not read the names of a request. */
export const UNREAD = "acmewithinunread";
/** One level, with tables, views and routines in it. */
export const COUNTED = "acmewithincounted";
/** The same, each container naming the kinds it holds. */
export const NAMING = "acmewithinnaming";
/** One level on a server whose connection names no database. */
export const SERVER = "acmewithinserver";

const LEVELS = [
  { id: "catalog", label: "Database", labelPlural: "Databases" },
  { id: "schema", label: "Schema", labelPlural: "Schemas" },
];
const CREDENTIAL = plantedAgentCredential("pair");

/** A package that answers questions that read data, its object model `SCHEMA_MODEL` with `model` over it. */
const planted = (engine: string, model: Partial<ObjectModel> = {}, serverLevel = false): SessionPackage => ({
  name: engine,
  engine,
  offered: ["objects.tree"],
  honours: ["readOnly"],
  edit: (declared: EditableEngine) => {
    declared.objects = { ...structuredClone(SCHEMA_MODEL), ...model } as never;
    declared.agent = plantedSqlAgent(null, "No limit is written.");
    CREDENTIAL.edit(declared);
    if (serverLevel)
      declared.connection.serverLevel = { field: "database", label: "Database", labelPlural: "Databases" };
  },
});
/** A kind of `SCHEMA_MODEL`'s one relation, or a routine. */
const kind = (id: string, label: string, relation = true) => {
  const { hasColumns: _, ...bare } = SCHEMA_MODEL.objectKinds[0];
  const named = { ...bare, id, label, labelPlural: `${label}s` };
  return relation ? { ...named, hasColumns: true } : { ...named, role: "routine" };
};
const OBJECT_KINDS = [kind("table", "Table"), kind("routine", "Routine", false), kind("view", "View")];

/** `UNREAD`'s language, declared as data, with a request form that names no inventory check. */
const UNREAD_DATA = acmetextData("acmewithintext", "run_acmewithin_read");
const inItsOwnLanguage = (pkg: SessionPackage): SessionPackage => ({
  ...pkg,
  edit: (declared: EditableEngine) => {
    pkg.edit?.(declared);
    declared.agent = { statementLanguage: UNREAD_DATA.name };
    withStatementLanguageData(declared, UNREAD_DATA);
  },
});

const PACKAGES = [
  inItsOwnLanguage(planted(UNREAD, { containerLevels: LEVELS } as never)),
  planted(ONE),
  planted(TWO, { containerLevels: LEVELS } as never),
  planted(SCOPED, { containerLevels: LEVELS, agentWalkScope: { mode: "session-default" } } as never),
  planted(SILENT, { agentWalkScope: { mode: "none" } } as never),
  planted(FLAT, { containerLevels: [] } as never),
  planted(COUNTED, { objectKinds: OBJECT_KINDS } as never),
  planted(NAMING, { objectKinds: OBJECT_KINDS, containersNameKinds: true } as never),
  planted(SERVER, {}, true),
];

/** Admits the packages from `providers`, a scratch directory. */
export async function admitLimitedEngines(providers: string): Promise<void> {
  await admitSessionPackages(
    providers,
    PACKAGES,
    Object.fromEntries(
      PACKAGES.map((pkg) => [
        pkg.engine,
        {
          deniedFileAccessRefusal: null,
          ...(pkg.engine === UNREAD
            ? { statementLanguage: UNREAD_DATA.name, languageSha256: languageDataSha256(UNREAD_DATA) }
            : { statementLanguage: "sql" }),
          grammarSha256: declaredGrammarSha256(pkg),
          agentExecution: true,
          readRootsRequired: false,
          agentReadings: [],
          ownWords: "scrubbed",
          serverLevelWithoutDatabase: pkg.engine === SERVER,
          ...CREDENTIAL.row,
        } as const,
      ]),
    ),
  );
}

/** What the server lists: each container below its parent's dotted path, the session's own marked with `*`. */
type Listing = Readonly<Record<string, readonly string[]>>;
export const SHOP: Listing = { "": ["crm", "erp", "hr", "public*"] };
export const PLANT: Listing = {
  "": ["Accounting", "Sales*"],
  Sales: ["dbo*", "erp"],
  Accounting: ["dbo*", "audit"],
};

interface Watched {
  /** The user each session was opened as, and whether it was opened read-only. */
  readonly opens: { readonly user: unknown; readonly readOnly: unknown; readonly database: unknown }[];
  /** The parent of each listing that was asked for, dotted. */
  readonly listings: string[];
  /** Each container that was counted, dotted. */
  readonly counted: string[];
}

type Counts = TreeAnswerOf<"count">["counts"];

/**
 * Serves `listing` as the containers of `engine`, `answer` in place of a listing where it returns one, and `count` as
 * what a container holds.
 */
export function serve(
  engine: string,
  listing: Listing,
  answer: (parent: string) => Promise<TreeContainersAnswer> | undefined = () => undefined,
  open: () => Promise<void> = async () => undefined,
  count?: (container: string) => Promise<Counts>,
): Watched {
  const watched: Watched = { opens: [], listings: [], counted: [] };
  setHooks(engine, {
    open: async (...args: unknown[]) => {
      const { connection, policy } = args[0] as OpenContext;
      watched.opens.push({ user: connection.user, readOnly: policy?.readOnly, database: connection.database });
      await open();
      return { handle: { id: randomUUID() } };
    },
    close: async () => undefined,
    tree: async (...args: unknown[]) => {
      const request = args[1] as TreeRequest;
      if (request.action === "count" && count !== undefined) {
        watched.counted.push(request.container.join("."));
        return { counts: await count(request.container.join(".")) };
      }
      if (request.action !== "containers") throw new Error(`no case reads ${request.action} here`);
      const parent = request.parent ?? [];
      watched.listings.push(parent.join("."));
      return (
        (await answer(parent.join("."))) ?? {
          containers: (listing[parent.join(".")] ?? []).map((entry) => {
            const name = entry.endsWith("*") ? entry.slice(0, -1) : entry;
            return {
              path: [...parent, name],
              name,
              level: parent.length,
              ...(entry.endsWith("*") ? { isSessionDefault: true } : {}),
            };
          }),
        }
      );
    },
  });
  return watched;
}

/** The agent's own user, where a connection has one. */
export const READER = "reader";

export const connectionOf = (engine: string, fields: Record<string, unknown> = {}) => ({
  id: `seed:${randomUUID()}`,
  name: "Shop",
  type: engine,
  host: "db.local",
  user: "owner",
  password: randomUUID(),
  database: "shop",
  ...fields,
});
