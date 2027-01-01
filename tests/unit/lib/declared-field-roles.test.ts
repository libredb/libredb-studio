/**
 * A connection field an engine declares for itself, end to end through every layer a field passes before a provider
 * reads it, each layer reading the field's roles from the engine's record and never from a list of names core keeps:
 * the seed schema, the seed filter, the credential resolver, the storage class, the seed-copy resolution key, the
 * server fingerprint, the provider cache key and the agent's connection identity.
 *
 * The planted package engine declares five fields, its register row granting three of them a class looser than secret:
 * - `brokerPort`: identity, granted, resolvable, in the fingerprint and in the agent identity;
 * - `brokerLane`: identity, granted, in the fingerprint alone;
 * - `routeNote`: public, granted, in no role, so a reference written in it is kept as written;
 * - `tenantKey`: secret, resolvable, framed in the provider cache key;
 * - `planNote`: identity, never granted, so Studio stores it as secret: it states the fingerprint and the agent identity
 *   and is framed in neither.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { connectionResolutionKey } from "@/hooks/use-connection-payload";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import type { ComposedDeclaredFieldDialog } from "@/lib/db/connection-compose";
import { composeDeclaredFieldRoles } from "@/lib/db/declared-field-roles";
import { providerCacheKey } from "@/lib/db/provider-cache-key";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { servingCommittedPackagesBeside } from "../../helpers/committed-package-catalog";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { filterByRoles } from "@/lib/seed/connection-filter";
import {
  resolveConnectionCredentials,
  resolveVaultCredentials,
  UndefinedSeedVariableError,
} from "@/lib/seed/credential-resolver";
import { type SeedFileConnection, SeedConfigSchema } from "@/lib/seed/types";
import { resetVaultCache } from "@/lib/seed/vault-client";
import { identityFields } from "@/lib/storage/secret-fields";
import type { DatabaseConnection } from "@/lib/types";
import {
  admittedFor,
  admittedManifest,
  PLANTED_TEXT_DIALOG,
  packageRow,
  withDeclaredFields,
} from "../../helpers/package-catalog";

const ENGINE = "acmeroles";

beforeEach(() => {
  const pkg = admittedFor(
    "acme-roles",
    admittedManifest(
      ENGINE,
      withDeclaredFields([
        {
          name: "brokerPort",
          class: "identity",
          cacheKey: false,
          resolvable: true,
          fingerprint: true,
          agentIdentity: true,
        },
        { name: "brokerLane", class: "identity", cacheKey: false, fingerprint: true },
        { name: "routeNote", class: "public", cacheKey: false },
        { name: "tenantKey", class: "secret", cacheKey: true, resolvable: true },
        { name: "planNote", class: "identity", cacheKey: false, fingerprint: true, agentIdentity: true },
      ]),
    ),
  );
  const granted = {
    connectionFieldClasses: [
      { field: "brokerPort", class: "identity" },
      { field: "brokerLane", class: "identity" },
      { field: "routeNote", class: "public" },
    ],
  } as const;
  // Beside LibreDB's package, the other engine a case's connection names (served from its package since #3182).
  installServerCatalog(servingCommittedPackagesBeside([pkg], [packageRow(pkg, ENGINE, granted)], "provider-libredb"));
});

afterEach(() => {
  forgetServerCatalog();
  delete process.env.DECLARED_FIELD_ROLES_TEST;
  delete process.env.VAULT_ADDR;
  delete process.env.VAULT_TOKEN;
  resetVaultCache();
});

/** The planted engine's record's role lists, read where each reader's caller reads them. */
const roles = () => servedEngineRecord(ENGINE).connection;

const base = {
  id: "broker",
  name: "Broker",
  type: ENGINE,
  host: "mq.example",
  port: 15672,
  createdAt: new Date(0),
} as unknown as DatabaseConnection;

/** `base` with `fields` set, as a stored or inline connection of the planted engine. */
const withFields = (fields: Record<string, unknown>) => ({ ...base, ...fields }) as unknown as DatabaseConnection;

/** A seed entry of the planted engine with `fields`. */
const seedEntry = (fields: Record<string, unknown>) => ({
  id: "roles-seed",
  name: "Seed",
  type: ENGINE,
  host: "mq.example",
  roles: ["*"],
  ...fields,
});

const parsed = (fields: Record<string, unknown>) =>
  SeedConfigSchema.safeParse({ version: "1", connections: [seedEntry(fields)] });

/** A parsed seed entry of the planted engine, as the resolver is handed one. */
const seedOf = (fields: Record<string, unknown>) => seedEntry(fields) as unknown as SeedFileConnection;

/** The value of `field` on `connection`, a declared field no core type names. */
const valueOf = (connection: object | undefined, field: string): unknown =>
  (connection as Readonly<Record<string, unknown>> | undefined)?.[field];

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

describe("the seed layer keeps a declared field", () => {
  test("the engine's schema takes it, so it is not stripped", () => {
    const result = parsed({ brokerPort: "5672" });
    expect(result.success).toBe(true);
    expect(valueOf(result.data?.connections[0], "brokerPort")).toBe("5672");
  });

  test("a seed that names none leaves it absent", () => {
    expect(Object.hasOwn(parsed({}).data?.connections[0] ?? {}, "brokerPort")).toBe(false);
  });

  test("a value that is not text is refused naming the field", () => {
    const result = parsed({ brokerPort: 5672 });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(["connections.0.brokerPort"]);
  });

  test("the role filter copies it onto the managed connection", () => {
    const [managed] = filterByRoles(parsed({ brokerPort: "5671" }).data?.connections ?? [], ["user"]);
    expect(valueOf(managed, "brokerPort")).toBe("5671");
    const [bare] = filterByRoles(parsed({}).data?.connections ?? [], ["user"]);
    expect(Object.hasOwn(bare, "brokerPort")).toBe(false);
  });

  test("a whole-value reference is resolved where the field is declared resolvable, and kept as written where it is not", () => {
    process.env.DECLARED_FIELD_ROLES_TEST = "5671";
    const reference = "${DECLARED_FIELD_ROLES_TEST}";
    const resolved = resolveConnectionCredentials(
      seedOf({ brokerPort: reference, routeNote: reference, brokerLane: reference }),
      roles().resolvableFields,
    );
    expect(valueOf(resolved, "brokerPort")).toBe("5671");
    expect(valueOf(resolved, "routeNote")).toBe(reference);
    expect(valueOf(resolved, "brokerLane")).toBe(reference);
    // A field declared secret is resolved as Studio resolves its password.
    expect(
      valueOf(resolveConnectionCredentials(seedOf({ tenantKey: reference }), roles().resolvableFields), "tenantKey"),
    ).toBe("5671");
  });

  test("a vault reference is resolved through the injected transport", async () => {
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = randomUUID();
    const paths: string[] = [];
    const resolved = await resolveVaultCredentials(
      seedOf({ brokerPort: "${vault:secret/data/broker#brokerPort}" }),
      roles().resolvableFields,
      {
        fetch: (async (input: RequestInfo | URL) => {
          paths.push(new URL(String(input)).pathname);
          return new Response(JSON.stringify({ data: { data: { brokerPort: "5671" } } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as unknown as typeof fetch,
      },
    );
    expect(valueOf(resolved, "brokerPort")).toBe("5671");
    expect(paths).toEqual(["/v1/secret/data/broker"]);
  });

  test("an undefined variable names the field", () => {
    const error = thrownBy(() =>
      resolveConnectionCredentials(seedOf({ brokerPort: "${DECLARED_FIELD_ROLES_TEST}" }), roles().resolvableFields),
    );
    expect(error).toBeInstanceOf(UndefinedSeedVariableError);
    expect(error).toMatchObject({
      variable: "DECLARED_FIELD_ROLES_TEST",
      connectionId: "roles-seed",
      field: "brokerPort",
    });
  });
});

describe("class and frames of a declared field", () => {
  test("its granted class decides whether it is bound into the sealed credentials", () => {
    const classes = storedFieldClasses(ENGINE)?.classes ?? null;
    const record = { ...withFields({ brokerPort: "5672", routeNote: "a", planNote: "b" }), createdAt: undefined };
    const bound = identityFields(record as never, classes);
    expect(bound.brokerPort).toBe("5672");
    expect(Object.hasOwn(bound, "routeNote")).toBe(false);
    expect(Object.hasOwn(bound, "planNote")).toBe(false);
  });

  test("a copy differing only in it does not resolve to the same connection", () => {
    const declared = servedEngineRecord(ENGINE).client.connection.declaredFields.map(({ name }) => name);
    const plain = connectionResolutionKey(base, declared);
    expect(connectionResolutionKey(withFields({ brokerPort: "5672" }), declared)).not.toBe(plain);
    expect(connectionResolutionKey(withFields({ brokerPort: "5672" }), declared)).not.toBe(
      connectionResolutionKey(withFields({ brokerPort: "5671" }), declared),
    );
  });

  test("a fingerprint field moves the fingerprint, and absent and empty leave it where it was", async () => {
    const fields = roles().fingerprintFields;
    expect(fields).toEqual(["brokerPort", "brokerLane"]);
    const plain = await connectionFingerprint(base, fields);
    expect(await connectionFingerprint(withFields({ brokerPort: "" }), fields)).toBe(plain);
    const one = await connectionFingerprint(withFields({ brokerPort: "5672" }), fields);
    expect(one).not.toBe(plain);
    expect(one).not.toBe(await connectionFingerprint(withFields({ brokerPort: "5671" }), fields));
    // Framed by name, so one value in either field answers two digests.
    expect(await connectionFingerprint(withFields({ brokerLane: "5672" }), fields)).not.toBe(one);
    // Tagged frames: a value whose text is another field's frame is still another server.
    expect(await connectionFingerprint(withFields({ brokerPort: "apiPath=a" }), fields)).not.toBe(
      await connectionFingerprint(withFields({ apiPath: "a" }), fields),
    );
    // In declaration order, after core's tagged parts, each tagged `name=value` and length-framed, as the base framed
    // its AMQP port: the digest a reader computes by that rule.
    const connection = withFields({ apiPath: "/k8s", brokerPort: "5672", brokerLane: "b" });
    const parts = [ENGINE, "mq.example", "15672", "", "", "", "", "", "", "", "apiPath=/k8s"];
    const framed = [...parts, "brokerPort=5672", "brokerLane=b"].map((value) => `${value.length}:${value}`).join("");
    expect(await connectionFingerprint(connection, fields)).toBe(createHash("sha256").update(framed).digest("hex"));
  });

  // The probe of `engines[].connection.declaredFields[].fingerprint` in the stamped members of the contract ratchet (libredb/libredb-studio-plugins#21 item 2): at its
  // none, false, a field is not framed, so an edit plan sealed for one server would verify on another.
  test("a declared field marked as fingerprint frames the fingerprint, so two servers differing only in it digest differently, and an unmarked one does not", async () => {
    const fields = roles().fingerprintFields;
    expect(await connectionFingerprint(withFields({ brokerLane: "a" }), fields)).not.toBe(
      await connectionFingerprint(withFields({ brokerLane: "b" }), fields),
    );
    // routeNote is granted public, so only its unmarked declaration keeps it out of the frame.
    expect(await connectionFingerprint(withFields({ routeNote: "a" }), fields)).toBe(
      await connectionFingerprint(withFields({ routeNote: "b" }), fields),
    );
  });

  test("two connections differing only in a fingerprint field get different provider cache keys", async () => {
    const plain = await providerCacheKey(base);
    expect(await providerCacheKey(withFields({ brokerPort: "5672" }))).not.toBe(plain);
    expect(await providerCacheKey(withFields({ brokerPort: "5672" }))).not.toBe(
      await providerCacheKey(withFields({ brokerPort: "5671" })),
    );
    expect(await providerCacheKey(withFields({ brokerPort: "" }))).toBe(plain);
  });

  test("an agent identity field moves the identity in the place before the role, and absent and empty leave it where it was", () => {
    const fields = roles().agentIdentityFields;
    expect(fields).toEqual(["brokerPort"]);
    const plain = connectionIdentity(base, fields);
    expect(connectionIdentity(withFields({ brokerPort: "" }), fields)).toBe(plain);
    expect(connectionIdentity(withFields({ brokerPort: "5672" }), fields)).not.toBe(plain);
    expect(connectionIdentity(withFields({ brokerPort: "5672" }), fields)).not.toBe(
      connectionIdentity(withFields({ brokerPort: "5671" }), fields),
    );
    // The part sits where the base framed its AMQP port: after the tunnel, before the role, each tagged. No core field
    // is framed after the role since the sign-in method and the location moved into their engines' declarations
    // (#3309), so a name this engine does not declare frames nothing.
    const connection = withFields({ brokerPort: "5672", role: "r", authMethod: "m", location: "l" });
    const expected = createHash("sha256")
      .update(
        JSON.stringify([
          "broker",
          ENGINE,
          "mq.example",
          15672,
          ...Array.from({ length: 13 }, () => ""),
          "brokerPort=5672",
          "role=r",
        ]),
      )
      .digest("hex");
    expect(connectionIdentity(connection, fields)).toBe(expected);
  });

  // The probe of `engines[].connection.declaredFields[].agentIdentity` in the stamped members of the contract ratchet (libredb/libredb-studio-plugins#21 item 2): at its
  // none, false, a field is not framed, so two connections differing only in it share one agent identity.
  test("a declared field marked as agent identity moves the agent's connection identity, so two connections differing only in it are told apart, and an unmarked one does not", () => {
    const fields = roles().agentIdentityFields;
    expect(connectionIdentity(withFields({ brokerPort: "a" }), fields)).not.toBe(
      connectionIdentity(withFields({ brokerPort: "b" }), fields),
    );
    // brokerLane is granted identity and in the fingerprint, so only its unmarked declaration keeps it out of the frame.
    expect(connectionIdentity(withFields({ brokerLane: "a" }), fields)).toBe(
      connectionIdentity(withFields({ brokerLane: "b" }), fields),
    );
  });

  test("a field Studio stores as secret is framed in neither", async () => {
    const plainFingerprint = await connectionFingerprint(base, roles().fingerprintFields);
    const plainIdentity = connectionIdentity(base, roles().agentIdentityFields);
    for (const field of ["planNote", "tenantKey"]) {
      const connection = withFields({ [field]: randomUUID() });
      expect([field, await connectionFingerprint(connection, roles().fingerprintFields)]).toEqual([
        field,
        plainFingerprint,
      ]);
      expect([field, connectionIdentity(connection, roles().agentIdentityFields)]).toEqual([field, plainIdentity]);
    }
  });

  test("a connection of another engine holding the name is framed by none of them", async () => {
    const other = { id: "pg", name: "PG", type: "libredb", host: "db", port: 5432, createdAt: new Date(0) };
    const declared = servedEngineRecord("libredb").connection;
    const holding = { ...other, brokerPort: "5672" } as unknown as DatabaseConnection;
    const plain = other as DatabaseConnection;
    expect(await connectionFingerprint(holding, declared.fingerprintFields)).toBe(
      await connectionFingerprint(plain, declared.fingerprintFields),
    );
    expect(connectionIdentity(holding, declared.agentIdentityFields)).toBe(
      connectionIdentity(plain, declared.agentIdentityFields),
    );
    expect(await providerCacheKey(holding)).toBe(await providerCacheKey(plain));
  });
});

describe("a field declared with no dialog", () => {
  /** A declared field `name` of `fieldClass`, with `dialog` and the roles `roles` states, each false where left out. */
  const declaredField = (
    name: string,
    fieldClass: "secret" | "public" | "identity",
    dialog: ComposedDeclaredFieldDialog | null,
    roles: Partial<Record<"cacheKey" | "resolvable" | "fingerprint" | "agentIdentity", boolean>> = {},
  ) => ({
    name,
    class: fieldClass,
    cacheKey: roles.cacheKey ?? false,
    resolvable: roles.resolvable ?? false,
    cosmetic: false,
    fingerprint: roles.fingerprint ?? false,
    agentIdentity: roles.agentIdentity ?? false,
    dialog,
  });

  test("a field declared with no dialog is operator-only, in declaration order, whatever its class and its other roles", () => {
    const declared = [
      declaredField("acmeKeyPath", "identity", null, { cacheKey: true }),
      declaredField(
        "acmeLane",
        "public",
        { ...PLANTED_TEXT_DIALOG, icon: null, advanced: false },
        { fingerprint: true },
      ),
      declaredField("acmeToken", "secret", null, { cacheKey: true, resolvable: true }),
      declaredField("acmePolicy", "public", null, { agentIdentity: true }),
    ];
    const granted = [
      { field: "acmeKeyPath", class: "identity" },
      { field: "acmeLane", class: "public" },
      { field: "acmeToken", class: "secret" },
      { field: "acmePolicy", class: "public" },
    ] as const;
    const composed = composeDeclaredFieldRoles(declared, granted);

    expect(composed.operatorOnlyFields).toEqual(["acmeKeyPath", "acmeToken", "acmePolicy"]);
    expect(Object.isFrozen(composed.operatorOnlyFields)).toBe(true);
    // Its other roles are composed as a drawn field's are.
    expect(composed.cacheKeyFields).toEqual(["acmeKeyPath", "acmeToken"]);
    expect(composed.fingerprintFields).toEqual(["acmeLane"]);
    expect(composed.agentIdentityFields).toEqual(["acmePolicy"]);
    expect(composed.resolvableFields).toEqual(["acmeToken"]);
    // An engine that declares none, or only drawn fields, has none.
    expect(composeDeclaredFieldRoles([], []).operatorOnlyFields).toEqual([]);
    expect(composeDeclaredFieldRoles([declared[1] as never], [granted[1]]).operatorOnlyFields).toEqual([]);
  });
});
