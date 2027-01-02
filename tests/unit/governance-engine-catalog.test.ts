/**
 * The governed engine catalog of every engine Studio's distribution bundles (docs/GOVERNANCE.md#engine-catalog),
 * checked against the validation row admission runs on every merged record: the engine's own seed schema in literal
 * mode (`literalPackageSeedEntrySchema`), with each package's function table, so its seed check runs as it does at
 * admission.
 *
 * It holds the compatibility promise of #3584: every key of the first v1 allowlist (`DEFINITION_ALLOWLIST`) that an
 * engine's seed schema takes stays a definition key of that engine with the same domain, so a row a control plane
 * wrote before the catalog existed is admitted as it was. It also holds the reverse: every key the catalog offers is
 * one the engine's seed schema takes, so a form built from the catalog never writes a key Studio refuses by name, and
 * no key that names a credential, an agent credential, a tunnel, a policy or a file on Studio's host is ever offered in
 * a definition.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import { z } from "zod";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
} from "@/lib/db/server-catalog";
import { connectionFieldRuleRefusal } from "@/lib/db/connection-field-rules";
import { admitConnectionRows } from "@/lib/governance/admission";
import { DEFINITION_ALLOWLIST, PLAINTEXT_KEYS } from "@/lib/governance/contract";
import { type GovernedEngine, governedEngine } from "@/lib/governance/engine-catalog";
import { literalPackageSeedEntrySchema, packageSeedFields, SeedConnectionSchema } from "@/lib/seed/types";
import { CONNECTION_FIELDS } from "@/lib/storage/secret-fields";
import { bundledPackages } from "../../scripts/bundled-set.mjs";
import { servingCommittedPackagesWithFunctions } from "../helpers/committed-package-catalog";

const ROOT = path.resolve(import.meta.dir, "../..");

let catalog: ServerCatalog;
let records: readonly EngineRecord[];

beforeAll(async () => {
  catalog = await servingCommittedPackagesWithFunctions(
    ...bundledPackages(ROOT).map((pkg: { readonly key: string }) => pkg.key),
  );
  records = [...catalog.engines.values()];
  installServerCatalog(catalog);
}, 30_000); // Each package's code imported once.

afterAll(() => {
  forgetServerCatalog();
});

const governable = (): readonly (readonly [EngineRecord, GovernedEngine])[] =>
  records.map((record) => [record, governedEngine(record)] as const).filter(([, entry]) => entry.governable);

/** A seed entry of `record`'s engine holding `extra` beside what every entry holds. */
const entryOf = (record: EngineRecord, extra: Readonly<Record<string, unknown>>) => ({
  id: "probe",
  name: "Probe",
  type: record.id,
  roles: ["*"],
  managed: true,
  ...extra,
});

/** `value` at the dotted `key` of an entry: a key of the `ssl` object for `ssl.<member>`. */
const atKey = (key: string, value: unknown): Readonly<Record<string, unknown>> => {
  const [head, member] = key.split(".");
  return member === undefined ? { [head]: value } : { [head]: { [member]: value } };
};

/** The issues `record`'s seed schema raises at `key` for `extra`. */
function issuesAt(record: EngineRecord, key: string, extra: Readonly<Record<string, unknown>>): z.core.$ZodIssue[] {
  const parsed = literalPackageSeedEntrySchema(record).safeParse(entryOf(record, extra));
  return parsed.success ? [] : parsed.error.issues.filter((issue) => issue.path.map(String).join(".") === key);
}

/** Whether a value lies in a published domain. */
function inDomain(domain: Readonly<Record<string, unknown>>, value: unknown): boolean {
  switch (domain.type) {
    case "string":
      return typeof value === "string" && (domain.enum === undefined || (domain.enum as unknown[]).includes(value));
    case "integer":
      return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= (domain.minimum as number) &&
        value <= (domain.maximum as number)
      );
    default:
      return typeof value === "boolean";
  }
}

const PROBES: readonly unknown[] = [null, true, false, 0, 1, 5432, 65535, 65536, -1, 1.5, "", "x", "5432"];

/** The member of `SeedConnectionSchema` at a dotted path, optional wrappers removed, or undefined for none. */
function coreSchemaOf(dottedPath: string): z.ZodType | undefined {
  const unwrap = (schema: z.ZodType): z.ZodType =>
    schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodType) : schema;
  let schema: z.ZodType = SeedConnectionSchema;
  for (const segment of dottedPath.split(".")) {
    const next = ((unwrap(schema) as z.ZodObject).shape as Record<string, z.ZodType | undefined>)[segment];
    if (next === undefined) return undefined;
    schema = next;
  }
  return unwrap(schema);
}

describe("the governed catalog of the bundled engines", () => {
  test("lists every bundled engine, governable exactly where its grants open no local file, keep no single handle and scope the server", () => {
    expect(records).toHaveLength(98);
    for (const record of records) {
      const entry = governedEngine(record);
      const { opensLocalFile, singleWriterFile, serverLevelAtAdmission } = record.grants;
      const expected = !opensLocalFile && !singleWriterFile && serverLevelAtAdmission?.field !== null;
      expect([record.id, entry.governable]).toEqual([record.id, expected]);
    }
    expect(governable()).toHaveLength(94);
  });

  test("each engine a control plane governs today lists every TLS mode, so its ssl rows keep their outcome", () => {
    // The six engines libredb-platform offers before the catalog: the one condition under which offering ssl keys
    // only where an engine lists a TLS mode changes the outcome of no row it already writes.
    for (const id of ["postgres", "mysql", "mssql", "oracle", "mongodb", "redis"]) {
      const record = catalog.engines.get(id);
      expect([id, record?.connection.tlsModes]).toEqual([
        id,
        ["disable", "require", "verify-system", "verify-ca", "verify-full"],
      ]);
    }
  });

  test("every first-allowlist key a governable engine's seed schema takes stays one of its definition keys with the same domain", () => {
    let kept = 0;
    for (const [record, entry] of governable()) {
      for (const { path: key, domain } of DEFINITION_ALLOWLIST) {
        const sample = domain.type === "integer" ? 1234 : domain.type === "boolean" ? true : "verify-full";
        if (issuesAt(record, key, atKey(key, sample)).length > 0) continue;
        // An ssl key only means something where the engine lists a TLS mode: elsewhere every open refuses it.
        if (key.startsWith("ssl.") && record.connection.tlsModes.length === 0) continue;
        const offered = entry.definition.find((definitionKey) => definitionKey.path === key);
        const expected = key === "ssl.mode" ? { type: "string", enum: record.connection.tlsModes } : domain;
        expect([record.id, key, offered?.domain] as unknown[]).toEqual([record.id, key, expected]);
        kept += 1;
      }
    }
    expect(kept).toBeGreaterThan(200);
  });

  test("every key the catalog offers is one the engine's seed schema takes, and each domain admits what the seed schema admits", () => {
    for (const [record, entry] of governable()) {
      for (const { path: key, domain } of entry.definition) {
        const values = [...PROBES, ...((domain.type === "string" && domain.enum) || [])];
        for (const value of values) {
          const issues = issuesAt(record, key, atKey(key, value));
          // Never refused by name as a key the engine does not take.
          expect([record.id, key, issues.some((issue) => issue.message.includes("declares no such"))]).toEqual([
            record.id,
            key,
            false,
          ]);
          // What the seed schema admits, the domain admits; what the domain admits, the seed schema never refuses for
          // its type. A field rule may still refuse a value of the right type, and names the field when it does.
          if (issues.length === 0)
            expect([record.id, key, value, inDomain(domain, value)]).toEqual([record.id, key, value, true]);
          if (inDomain(domain, value)) {
            expect([record.id, key, value, issues.some((issue) => issue.code === "invalid_type")]).toEqual([
              record.id,
              key,
              value,
              false,
            ]);
          }
        }
        // A shared field's domain is the one SeedConnectionSchema gives it.
        const core = coreSchemaOf(key);
        if (core !== undefined) {
          const seedDomain: Record<string, unknown> = { ...z.toJSONSchema(core) };
          delete seedDomain.$schema;
          if (key === "ssl.mode") {
            expect([record.id, seedDomain.enum]).toEqual([
              record.id,
              expect.arrayContaining([...record.connection.tlsModes]),
            ]);
          } else if (!("enum" in domain)) {
            expect([record.id, key, domain] as unknown[]).toEqual([record.id, key, seedDomain]);
          }
        }
      }
      for (const { key } of entry.credentials) {
        const extra = key.startsWith("sslClient")
          ? { ssl: { [key === "sslClientKey" ? "clientKey" : "clientCert"]: "x" } }
          : { [key]: "x" };
        const parsed = literalPackageSeedEntrySchema(record).safeParse(entryOf(record, extra));
        const refused = parsed.success
          ? []
          : parsed.error.issues.filter((issue) => issue.message.includes("declares no such"));
        expect([record.id, key, refused]).toEqual([record.id, key, []]);
      }
    }
  });

  test("no definition key names a credential, an agent credential, a tunnel, a policy or a field only Studio's operator sets", () => {
    const never = new Set<string>([
      ...PLAINTEXT_KEYS,
      "agentUser",
      "agentPassword",
      "agentReadRoots",
      "sshTunnel",
      "readOnly",
      "queryTimeout",
      "mcp",
      "managed",
      "roles",
      "ssl.clientKey",
      "ssl.clientCert",
    ]);
    for (const record of records) {
      for (const field of [...record.connection.operatorOnlyFields, ...record.grants.hostPathFields]) never.add(field);
      for (const { field, class: granted } of record.grants.connectionFieldClasses)
        if (granted === "secret") never.add(field);
    }
    for (const [field, fieldClass] of Object.entries(CONNECTION_FIELDS)) if (fieldClass === "secret") never.add(field);
    expect(never.has("clientCertificatePath")).toBe(true);
    let checked = 0;
    for (const [record, entry] of governable()) {
      for (const { path: key } of entry.definition) {
        expect([record.id, key, never.has(key)]).toEqual([record.id, key, false]);
        checked += 1;
      }
      // Each field the engine takes is offered once, as a definition key or as a credential, unless only the operator
      // sets it.
      const offered = [...entry.definition.map(({ path: key }) => key), ...entry.credentials.map(({ key }) => key)];
      expect(new Set(offered).size).toBe(offered.length);
      const operatorOnly = new Set([...record.connection.operatorOnlyFields, ...record.grants.hostPathFields]);
      expect(packageSeedFields(record).filter((field) => !operatorOnly.has(field) && !offered.includes(field))).toEqual(
        [],
      );
    }
    expect(checked).toBeGreaterThan(250);
  });
});

/** A key of an entry with its rules and its control, whichever list it is in. */
interface RuledKey {
  readonly name: string;
  readonly control: GovernedEngine["definition"][number]["control"];
  readonly rules?: GovernedEngine["definition"][number]["rules"];
}

const keysOf = (entry: GovernedEngine): RuledKey[] => [
  ...entry.definition.map(({ path: name, control, rules }) => ({ name, control, rules })),
  ...entry.credentials.map(({ key: name, control, rules }) => ({ name, control, rules })),
];

/**
 * Whether a control plane that reads only the published rules refuses `value` for a key, by docs/GOVERNANCE.md's
 * reading of them: a blank value only by `required`, a set one by `format` and then `length`.
 */
function publishedRefuses(rules: NonNullable<RuledKey["rules"]>, value: unknown): boolean {
  const empty = value === undefined || value === null || value === "";
  const blank = rules.required === "nonBlank" ? typeof value !== "string" || value.trim() === "" : empty;
  if (blank) return rules.required !== undefined;
  if (empty) return false;
  const text = String(value);
  if (rules.format !== undefined && !new RegExp(rules.format.pattern, rules.format.flags).test(text)) return true;
  return rules.length !== undefined && (text.length < rules.length.min || text.length > rules.length.max);
}

/** Values a key's rules are probed with: blank ones, short and long text, and characters no name holds. */
const RULE_PROBES: readonly unknown[] = [
  undefined,
  null,
  "",
  "   ",
  "x",
  "ab",
  "abc",
  "orders",
  "Orders-1",
  "db.example.internal",
  "10.0.0.7:5672",
  "/",
  "/vhost",
  "/api",
  "a b",
  "a,b",
  "\u0001",
  "é",
  "x".repeat(64),
  "x".repeat(600),
];

describe("the published rules of the bundled engines", () => {
  test("every field rule a governable engine states is published on its key, and the published rule refuses exactly what Studio's refuses", () => {
    const ruledEngines: string[] = [];
    for (const [record, entry] of governable()) {
      const spec = record.fieldRules;
      const stated = Object.keys(spec.fieldRules ?? {});
      if (stated.length > 0) ruledEngines.push(record.id);
      const keys = new Map(keysOf(entry).map((key) => [key.name, key]));
      for (const field of stated) {
        const key = keys.get(field);
        // Nothing admission enforces is left off the catalog.
        expect([record.id, field, key !== undefined]).toEqual([record.id, field, true]);
        const rules = key?.rules ?? {};
        const shownWhen = key?.control.shownWhen;
        for (const value of RULE_PROBES) {
          const values = {
            ...(shownWhen === undefined ? {} : { [shownWhen.field]: shownWhen.equals }),
            [field]: value,
          };
          const studio = connectionFieldRuleRefusal({ ...spec, connectionFields: [field] }, values) !== undefined;
          expect([record.id, field, value, publishedRefuses(rules, value)]).toEqual([record.id, field, value, studio]);
        }
        // Hidden, the key is checked by no rule.
        if (shownWhen !== undefined) {
          const hidden = { [shownWhen.field]: `not-${shownWhen.equals}` };
          expect(connectionFieldRuleRefusal({ ...spec, connectionFields: [field] }, hidden)).toBeUndefined();
        }
      }
    }
    expect(ruledEngines).toEqual([
      "artemis",
      "activemq",
      "athena",
      "azurestorage",
      "couchdb",
      "cubrid",
      "databend",
      "databricks",
      "dgraph",
      "dicomweb",
      "dynamodb",
      "exasol",
      "fhir",
      "googlesheets",
      "graylog",
      "hbase",
      "hive",
      "impala",
      "iceberg",
      "ignite",
      "iotdbtable",
      "iris",
      "kubernetes",
      "loki",
      "nats",
      "prometheus",
      "pulsar",
      "rabbitmq",
      "redis",
      "redshift",
      "s3",
      "salesforce",
      "saphana",
      "snowflake",
      "solr",
      "spanner",
      "spannerpg",
      "spark",
      "sparql",
      "surrealdb",
      "tdengine",
      "thethingsstack",
      "victorialogs",
    ]);
  });

  test("every governable engine that takes a host refuses at host, before any envelope, a host holding a user name, a path, a port, a query, a fragment, a list or whitespace", () => {
    const smuggled = [
      "reader@db.example.internal",
      "db.example.internal/orders",
      "db.example.internal:5432",
      "db.example.internal?ssl=false",
      "db.example.internal#orders",
      "db-0.example.internal,db-1.example.internal",
      "db .example.internal",
      "db.example.internal\n",
    ];
    let checked = 0;
    for (const [record, entry] of governable()) {
      const hostKey = entry.definition.find((key) => key.path === "host");
      if (hostKey === undefined) continue;
      const form = hostKey.rules?.host;
      expect([record.id, form?.form]).toEqual([
        record.id,
        record.connection.hostEndpoint !== null
          ? "endpoint"
          : record.connection.hostReading !== null
            ? "reading"
            : "bare",
      ]);
      const scheme = form?.form === "endpoint" ? `${form.schemes[0].scheme}://` : "";
      const opened: string[] = [];
      const skipOf = (host: string) => {
        const definition = {
          host,
          ...(entry.serverLevelField === null ? {} : { [entry.serverLevelField]: "orders" }),
        };
        const row = {
          connection_id: "probe",
          name: "Probe",
          engine: record.id,
          environment: null,
          group_name: null,
          color: null,
          mcp_enabled: false,
          definition,
          read_secret: "lsb1.never-opened",
          write_secret: null,
          updated_at: new Date(0),
        };
        return admitConnectionRows([row], {
          allowedEngines: [record.id],
          openSecret: () => {
            opened.push(host);
            return {};
          },
        }).skipped.map(({ item }) => item);
      };
      // An endpoint URL carries its own port and path, after its host; a name of the engine's own is read trimmed.
      const refused =
        form?.form === "endpoint"
          ? smuggled.filter((host) => !/^db\.example\.internal[:/]/.test(host))
          : form?.form === "reading"
            ? smuggled.filter((host) => host.trim() === host)
            : smuggled;
      for (const host of refused) {
        expect([record.id, host, skipOf(`${scheme}${host}`)]).toEqual([
          record.id,
          host,
          [{ kind: "connection", id: "probe", path: "host", code: "DEFINITION_INVALID" }],
        ]);
      }
      expect([record.id, opened]).toEqual([record.id, []]);
      checked += 1;
    }
    expect(checked).toBe(90);
  });
});
