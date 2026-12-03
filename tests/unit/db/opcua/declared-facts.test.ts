/**
 * OPC UA's own declared facts: the security mode and the server certificate pin, two fields its declaration declares for
 * itself and its dialog draws, and the security policy URI and the client certificate and private key paths, three
 * fields it declares with no dialog, set only by the operator's seed file, the two paths its host path fields; its
 * register row grants each the identity class core stored it at. Each case reads OPC UA's
 * legacy record with nothing installed. OPC UA's switch ports or removes tests/unit/db/opcua/ whole and names each title here in its case
 * table.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { connectionFormOf, declaredFieldStarts } from "@/lib/db/connection-form";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { type OpcuaConnection, readConnection } from "@/lib/db/providers/industrial/opcua/connection";
import { providerCacheKey } from "@/lib/db/provider-cache-key";
import { forgetServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { SeedConfigSchema } from "@/lib/seed/types";
import { bindingAad, connectionBinding } from "@/lib/storage/envelope-binding";
import { CONNECTION_FIELDS, identityFields, secretFieldValues } from "@/lib/storage/secret-fields";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";

/** The two fields OPC UA declares for itself that its dialog draws, in its declaration's order. */
const DECLARED = ["securityMode", "serverCertificateThumbprint"] as const;

/** The fields OPC UA declares for itself with no dialog, in its declaration's order: set only by the operator's seed. */
const OPERATOR_ONLY = ["securityPolicyUri", "clientCertificatePath", "clientPrivateKeyPath"] as const;

/** The two of `OPERATOR_ONLY` that name files on Studio's host, in its order: OPC UA's host path fields. */
const HOST_PATHS = ["clientCertificatePath", "clientPrivateKeyPath"] as const;

/** A security policy URI of the OPC Foundation's published set: public, not a secret. */
const POLICY = "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256";

/** A SHA-256 thumbprint of the form a server certificate pin takes: 64 hex characters, generated per call. */
const thumbprint = () => `${randomUUID()}${randomUUID()}`.replaceAll("-", "");

/** The password every connection of this file holds, generated once so two connections differ only where a case says. */
const PASSWORD = randomUUID();

/** An OPC UA connection holding `extra`. */
const plant = (extra: Record<string, unknown> = {}) =>
  ({
    id: "plant",
    name: "Plant",
    type: "opcua",
    host: "opc.tcp://plc.internal:4840/",
    user: "operator",
    password: PASSWORD,
    createdAt: new Date(0),
    ...extra,
  }) as unknown as OpcuaConnection;

afterEach(() => forgetServerCatalog());

describe("OPC UA's security mode and server certificate pin, fields its declaration declares for itself", () => {
  test("the mode and the pin are framed in the provider cache key alone, so an edited mode or pin opens a new provider, and the fingerprint and the agent identity stay the base's", async () => {
    forgetServerCatalog();
    const { cacheKeyFields, fingerprintFields, agentIdentityFields, resolvableFields } =
      servedEngineRecord("opcua").connection;
    expect({ cacheKeyFields, fingerprintFields, agentIdentityFields, resolvableFields }).toEqual({
      cacheKeyFields: [...DECLARED, ...OPERATOR_ONLY],
      fingerprintFields: [],
      agentIdentityFields: [],
      resolvableFields: [],
    });
    const pin = thumbprint();
    const edits: readonly (readonly [Record<string, unknown>, Record<string, unknown>])[] = [
      [{ securityMode: "SignAndEncrypt" }, { securityMode: "Sign" }],
      [{ serverCertificateThumbprint: pin }, { serverCertificateThumbprint: thumbprint() }],
    ];
    for (const [first, edited] of edits) {
      // The factory caches a provider under this key: a connection whose mode or pin was edited is handed a new
      // provider, opened under the edited value, never the one the earlier value admitted.
      expect(await providerCacheKey(plant(first))).not.toBe(await providerCacheKey(plant(edited)));
      // Neither the fingerprint nor the agent identity reads either field.
      expect(await connectionFingerprint(plant(first), fingerprintFields)).toBe(
        await connectionFingerprint(plant(edited), fingerprintFields),
      );
      expect(connectionIdentity(plant(first), agentIdentityFields)).toBe(
        connectionIdentity(plant(edited), agentIdentityFields),
      );
    }
    // Neither field and both empty frame nothing, so a connection without them keeps the key it had.
    expect(await providerCacheKey(plant({ securityMode: "", serverCertificateThumbprint: "" }))).toBe(
      await providerCacheKey(plant()),
    );
  });

  test("an OPC UA record's mode and pin are bound into its digest by its engine's grant, and by nothing of core's", () => {
    // Core's class map no longer names either; OPC UA's register row grants the class core stored each at.
    for (const field of DECLARED) expect([field, Object.hasOwn(CONNECTION_FIELDS, field)]).toEqual([field, false]);
    expect(storedFieldClasses("opcua")).toEqual([
      { field: "securityMode", class: "identity" },
      { field: "serverCertificateThumbprint", class: "identity" },
      ...OPERATOR_ONLY.map((field) => ({ field, class: "identity" as const })),
    ]);
    const pin = thumbprint();
    const record = plant({ securityMode: "Sign", serverCertificateThumbprint: pin });
    const granted = storedFieldClasses("opcua");
    // Under the grant both are readable and bound into every sealed value, as on the base.
    expect(identityFields(record, granted)).toMatchObject({ securityMode: "Sign", serverCertificateThumbprint: pin });
    for (const field of DECLARED)
      expect([field, Object.hasOwn(secretFieldValues(record, granted), field)]).toEqual([field, false]);
    // Under no grant each is a stray text key, read as secret: out of the identity projection, so the digest moves.
    for (const field of DECLARED)
      expect([field, Object.hasOwn(identityFields(record, null), field)]).toEqual([field, false]);
    expect(bindingAad(connectionBinding("alice", record, granted).field("password"))).not.toEqual(
      bindingAad(connectionBinding("alice", record, null).field("password")),
    );
    // A record holding neither moves nothing: the digest is the one core's fields alone give.
    const plain = plant();
    expect(bindingAad(connectionBinding("alice", plain, granted).field("password"))).toEqual(
      bindingAad(connectionBinding("alice", plain, null).field("password")),
    );
  });

  test("the mode a new form starts at is the mode the provider reads an absent mode as", () => {
    // OPC UA's form as the dialog composes it from its catalog entry, its declared fields at their granted class.
    const engine = bundledClientCatalog().engines.find(({ id }) => id === "opcua");
    if (engine === undefined) throw new Error("the bundled catalog serves no opcua");
    const form = connectionFormOf(engine);
    // A select that offers no None choice: a new form starts at its first declared choice, and a save writes it.
    expect(form.declaredFields?.securityMode?.control).toEqual({ kind: "select", offerNone: false });
    expect(form.fieldOptions?.securityMode?.map(({ value }) => value)).toEqual(["SignAndEncrypt", "Sign", "None"]);
    const providerDefault = readConnection(plant(), undefined).mode;
    expect(providerDefault).toBe("SignAndEncrypt");
    // So no surface that starts at the first choice starts weaker than the mode the provider reads an absent one as.
    expect(declaredFieldStarts(form)).toEqual({ securityMode: providerDefault, serverCertificateThumbprint: "" });
    expect(form.fieldOptions?.securityMode?.[0]?.value).toBe(providerDefault);
  });
});

describe("OPC UA's security policy URI and client identity paths, fields its declaration declares for itself with no dialog", () => {
  test("the policy and the client identity paths are framed in the provider cache key alone, so an edited policy or path opens a new provider, and the fingerprint and the agent identity stay the base's", async () => {
    forgetServerCatalog();
    const { cacheKeyFields, fingerprintFields, agentIdentityFields, resolvableFields } =
      servedEngineRecord("opcua").connection;
    for (const field of OPERATOR_ONLY) {
      expect([field, cacheKeyFields.includes(field), fingerprintFields, agentIdentityFields, resolvableFields]).toEqual(
        [field, true, [], [], []],
      );
    }
    const edits: readonly (readonly [Record<string, unknown>, Record<string, unknown>])[] = [
      [
        { securityPolicyUri: POLICY },
        { securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#Aes256_Sha256_RsaPss" },
      ],
      // A path is framed as written; the file it names is never read.
      [{ clientCertificatePath: "/run/secrets/client.pem" }, { clientCertificatePath: "/run/secrets/other.pem" }],
      [{ clientPrivateKeyPath: "/run/secrets/client.key" }, { clientPrivateKeyPath: "/run/secrets/other.key" }],
    ];
    for (const [first, edited] of edits) {
      // The factory caches a provider under this key: a connection whose policy or path was edited is handed a new
      // provider.
      expect(await providerCacheKey(plant(first))).not.toBe(await providerCacheKey(plant(edited)));
      // Neither the fingerprint nor the agent identity reads it.
      expect(await connectionFingerprint(plant(first), fingerprintFields)).toBe(
        await connectionFingerprint(plant(edited), fingerprintFields),
      );
      expect(connectionIdentity(plant(first), agentIdentityFields)).toBe(
        connectionIdentity(plant(edited), agentIdentityFields),
      );
    }
    // Absent and empty frame nothing, so a connection without them keeps the key it had.
    expect(
      await providerCacheKey(plant({ securityPolicyUri: "", clientCertificatePath: "", clientPrivateKeyPath: "" })),
    ).toBe(await providerCacheKey(plant()));
  });

  test("an OPC UA record's policy and paths are bound into its digest by its engine's grant, and by nothing of core's", () => {
    const granted = storedFieldClasses("opcua");
    for (const field of OPERATOR_ONLY) {
      expect([field, Object.hasOwn(CONNECTION_FIELDS, field)]).toEqual([field, false]);
      expect([field, granted?.find((entry) => entry.field === field)?.class]).toEqual([field, "identity"]);
    }
    const values = {
      securityPolicyUri: POLICY,
      clientCertificatePath: "/run/secrets/client.pem",
      clientPrivateKeyPath: "/run/secrets/client.key",
    };
    for (const field of OPERATOR_ONLY) {
      const record = plant({ [field]: values[field] });
      // Under the grant it is readable and bound into every sealed value, as on the base.
      expect(identityFields(record, granted)).toMatchObject({ [field]: values[field] });
      expect([field, Object.hasOwn(secretFieldValues(record, granted), field)]).toEqual([field, false]);
      // Under no grant it is a stray text key, read as secret: out of the identity projection, so the digest moves.
      expect([field, Object.hasOwn(identityFields(record, null), field)]).toEqual([field, false]);
      expect(bindingAad(connectionBinding("alice", record, granted).field("password"))).not.toEqual(
        bindingAad(connectionBinding("alice", record, null).field("password")),
      );
    }
  });

  test("the three are set only by the operator's seed file: OPC UA's record lists them as operator-only, its form draws none, and both paths are its host path fields", () => {
    forgetServerCatalog();
    const record = servedEngineRecord("opcua");
    expect(record.connection.operatorOnlyFields).toEqual([...OPERATOR_ONLY]);
    // Studio admits a file only for a host path field no browser or client can set, so the grant leaves every open.
    expect(record.grants.hostPathFields).toEqual([...HOST_PATHS]);
    expect(record.grants.ungrantedRefusals).toBeNull();
    const engine = bundledClientCatalog().engines.find(({ id }) => id === "opcua");
    if (engine === undefined) throw new Error("the bundled catalog serves no opcua");
    // The browser's record names them as operator-only, and draws only the two fields of its dialog.
    expect(engine.client.connection.operatorOnlyFields).toEqual([...OPERATOR_ONLY]);
    expect(engine.client.connection.declaredFields.map(({ name }) => name)).toEqual([...DECLARED]);
    const form = connectionFormOf(engine);
    for (const field of OPERATOR_ONLY) {
      expect([
        field,
        form.connectionFields.includes(field as never),
        Object.hasOwn(form.declaredFields ?? {}, field),
      ]).toEqual([field, false, false]);
    }
  });

  test("a path or a policy that is not text is refused at its field when the seed loads", () => {
    for (const field of OPERATOR_ONLY) {
      for (const value of [7, true, ["a"]]) {
        const result = SeedConfigSchema.safeParse({
          version: "1",
          connections: [
            {
              id: "plant",
              name: "Plant",
              type: "opcua",
              host: "opc.tcp://plc.internal:4840/",
              [field]: value,
              roles: ["*"],
            },
          ],
        });
        expect([field, value, result.error?.issues.map(({ path, code }) => [path.join("."), code])]).toEqual([
          field,
          value,
          [[`connections.0.${field}`, "invalid_type"]],
        ]);
      }
    }
  });
});

describe("SeedConfigSchema: OPC UA's security mode", () => {
  /** The load's refusal of a mode outside the three choices OPC UA declares. */
  const undeclaredChoice = (id: string) =>
    `Seed connection "${id}": securityMode is refused: it is not one of the choices the opcua engine declares for this field. Write one of the choices its connection dialog offers, or remove securityMode from this connection.`;
  const parsed = (securityMode: unknown) =>
    SeedConfigSchema.safeParse({
      version: "1",
      connections: [
        { id: "plant", name: "Plant", type: "opcua", host: "opc.tcp://plc.internal:4840/", securityMode, roles: ["*"] },
      ],
    });

  test("a seed's mode is one of the three, and any other text, a reference included, is refused at the field", () => {
    for (const mode of ["SignAndEncrypt", "Sign", "None"]) {
      const result = parsed(mode);
      expect([mode, result.success, result.data?.connections[0]]).toEqual([
        mode,
        true,
        expect.objectContaining({ securityMode: mode }),
      ]);
    }
    // A mode is not resolved from a reference, so `${...}` is the text the provider would be handed, and is refused.
    for (const mode of ["Encrypt", "signandencrypt", "", " Sign", "${SECURITY_MODE}"]) {
      const result = parsed(mode);
      expect([mode, result.error?.issues.map(({ path, message }) => [path.join("."), message])]).toEqual([
        mode,
        [["connections.0.securityMode", undeclaredChoice("plant")]],
      ]);
      // Named by the field, never by the value written.
      if (mode !== "") expect(result.error?.issues[0]?.message).not.toContain(mode);
    }
  });

  test("a seed's mode that is not text is refused at the field", () => {
    for (const mode of [3, true, ["Sign"], { mode: "Sign" }]) {
      const result = parsed(mode);
      expect([mode, result.error?.issues.map(({ path, code }) => [path.join("."), code])]).toEqual([
        mode,
        [["connections.0.securityMode", "invalid_type"]],
      ]);
    }
  });
});
