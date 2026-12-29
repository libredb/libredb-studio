/**
 * The binding of a version 2 envelope (docs/STORAGE.md, "Where a sealed value opens"): the additional authenticated
 * data every sealed value carries, so it opens only for the owner, record, field and identity fields it was sealed for.
 *
 * The expected bytes below are written out by hand from the documented form, never derived from the module, so a change
 * to the format fails here by name.
 */
import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
  accountBinding,
  bindingAad,
  connectionBinding,
  connectionBindingProblem,
  type EnvelopeBinding,
  MAX_BINDING_DEPTH,
  type SettingDestination,
  settingBinding,
} from "@/lib/storage/envelope-binding";
import { openSecret, sealSecret } from "@/lib/storage/encryption";
import {
  CONNECTION_FIELDS,
  type FieldClass,
  identityFields,
  SSH_TUNNEL_FIELDS,
  SSL_FIELDS,
  type SecretFieldRecord,
  walkSecretFields,
} from "@/lib/storage/secret-fields";

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("base64url");
const aadText = (binding: EnvelopeBinding): string => new TextDecoder().decode(bindingAad(binding));
const aadOf = (binding: EnvelopeBinding): Record<string, unknown> => JSON.parse(aadText(binding));

function connection(overrides: Record<string, unknown> = {}): SecretFieldRecord {
  return {
    id: "c1",
    name: "Orders",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    user: "app",
    password: randomUUID(),
    database: "orders",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  } as SecretFieldRecord;
}

/** Every readable field of the three maps set to a value of its own, so a change to any one shows. */
function everyField(): SecretFieldRecord {
  const record: Record<string, unknown> = {};
  const fill = (target: Record<string, unknown>, map: Record<string, FieldClass>, prefix: string) => {
    for (const [key, fieldClass] of Object.entries(map)) {
      if (fieldClass !== "nested") target[key] = `value of ${prefix}${key}`;
    }
  };
  fill(record, CONNECTION_FIELDS, "");
  record.ssl = {};
  record.sshTunnel = {};
  fill(record.ssl as Record<string, unknown>, SSL_FIELDS, "ssl.");
  fill(record.sshTunnel as Record<string, unknown>, SSH_TUNNEL_FIELDS, "sshTunnel.");
  return record as unknown as SecretFieldRecord;
}

/** The record as the store holds it: walked, then through JSON. */
function asStored(record: SecretFieldRecord): SecretFieldRecord {
  return JSON.parse(JSON.stringify(walkSecretFields(record, (value) => value, null).connection));
}

describe("control 3.1: the binding of a version 2 envelope", () => {
  test("the binding of a connection field is the canonical JSON of the format, the table, the owner, the record, the field and the identity digest", () => {
    const identity =
      '{"database":"orders","host":"db.internal","port":5432,"ssl":{"mode":"require"},"type":"postgres","user":"app"}';
    const binding = connectionBinding(
      "alice",
      connection({ ssl: { mode: "require", clientKey: randomUUID() } }),
      null,
    ).field("ssl.clientKey");

    expect(aadText(binding)).toBe(
      `{"d":"${sha256(identity)}","f":"ssl.clientKey","o":"alice","r":"c1","s":"v2","t":"connections"}`,
    );
  });

  test("the identity digest is the SHA-256 of the canonical JSON of the identity fields the record holds", () => {
    const record = connection({ sshTunnel: { enabled: true, host: "bastion", port: 22, authMethod: "password" } });

    expect(identityFields(record, null)).toEqual({
      type: "postgres",
      host: "db.internal",
      port: 5432,
      user: "app",
      database: "orders",
      sshTunnel: { enabled: true, host: "bastion", port: 22 },
    });
    expect(aadOf(connectionBinding("alice", record, null).field("password")).d).toBe(
      sha256(
        '{"database":"orders","host":"db.internal","port":5432,"sshTunnel":{"enabled":true,"host":"bastion","port":22},"type":"postgres","user":"app"}',
      ),
    );
  });

  test("every field the classification calls identity changes the digest, and no other field does", () => {
    const base = everyField();
    const digest = (record: SecretFieldRecord) => aadOf(connectionBinding("alice", record, null).field("password")).d;
    const plain = digest(base);
    const outcomes: Record<string, boolean> = {};
    const expected: Record<string, boolean> = {};
    const visit = (map: Record<string, FieldClass>, container: "ssl" | "sshTunnel" | "") => {
      for (const [key, fieldClass] of Object.entries(map)) {
        if (fieldClass === "nested" || fieldClass === "secret" || key === "id") continue;
        const path = container === "" ? key : `${container}.${key}`;
        const changed = structuredClone(base) as unknown as Record<string, Record<string, unknown>>;
        const target = container === "" ? (changed as unknown as Record<string, unknown>) : changed[container];
        target[key] = `changed ${path}`;
        outcomes[path] = digest(changed as unknown as SecretFieldRecord) !== plain;
        expected[path] = fieldClass === "identity";
      }
    };
    visit(CONNECTION_FIELDS, "");
    visit(SSL_FIELDS, "ssl");
    visit(SSH_TUNNEL_FIELDS, "sshTunnel");

    expect(Object.values(expected).filter(Boolean)).toHaveLength(17);
    expect(outcomes).toEqual(expected);
  });

  test("a granted identity field is bound, a declared public field and an ungranted one are not", () => {
    const classes = [
      { field: "plannedRoute", class: "identity" },
      { field: "shownNote", class: "public" },
      { field: "ungrantedRoute", class: "secret" },
    ] as const;
    const base = { ...connection(), plannedRoute: "route-a", shownNote: "note-a", ungrantedRoute: "route-u" };
    const aad = (record: typeof base) => bindingAad(connectionBinding("alice", record, classes).field("password"));

    expect(identityFields(base, classes)).toMatchObject({ plannedRoute: "route-a" });
    expect(Object.hasOwn(identityFields(base, classes), "shownNote")).toBe(false);
    expect(Object.hasOwn(identityFields(base, classes), "ungrantedRoute")).toBe(false);
    expect(aad({ ...base, plannedRoute: "route-b" })).not.toEqual(aad(base));
    expect(aad({ ...base, shownNote: "note-b" })).toEqual(aad(base));
    expect(aad({ ...base, ungrantedRoute: "route-v" })).toEqual(aad(base));
    // With no field of its own, a record binds as with no classes at all.
    expect(bindingAad(connectionBinding("alice", connection(), classes).field("password"))).toEqual(
      bindingAad(connectionBinding("alice", connection(), null).field("password")),
    );
  });

  test("a record digests the same as written and as the store reads it back", () => {
    const written = connection({
      ssl: { mode: "verify-full", caCert: "ca", clientKey: randomUUID(), rejectUnauthorized: undefined },
      sshTunnel: { enabled: false, host: undefined, password: randomUUID() },
      schema: undefined,
    });

    expect(aadText(connectionBinding("alice", asStored(written), null).field("password"))).toBe(
      aadText(connectionBinding("alice", written, null).field("password")),
    );
  });

  test("a container that is not an object digests as the walk stores it", () => {
    for (const [ssl, sshTunnel] of [
      [null, ""],
      ["text", 0],
      [false, null],
      [["array"], "tunnel"],
    ] as const) {
      const written = connection({ ssl, sshTunnel });
      const stored = asStored(written);

      expect(identityFields(written, null)).toEqual(identityFields(stored, null));
      expect(aadText(connectionBinding("alice", stored, null).field("password"))).toBe(
        aadText(connectionBinding("alice", written, null).field("password")),
      );
    }
    expect(identityFields(connection({ ssl: null, sshTunnel: "" }), null)).toMatchObject({ ssl: null, sshTunnel: "" });
    expect(identityFields(connection({ ssl: "text" }), null)).toMatchObject({ ssl: {} });
  });

  test("a record without an id binds to null, and records with different ids bind apart", () => {
    const withoutId = connection();
    delete (withoutId as { id?: string }).id;

    expect(aadOf(connectionBinding("alice", withoutId, null).field("password")).r).toBeNull();
    expect(aadOf(connectionBinding("alice", connection({ id: 7 }), null).field("password")).r).toBe(7);
    expect(aadText(connectionBinding("alice", connection({ id: "c2" }), null).field("password"))).not.toBe(
      aadText(connectionBinding("alice", connection(), null).field("password")),
    );
  });

  test("an account binding names the email and the factor field over no identity fields", () => {
    const email = `${randomUUID()}@example.test`;

    expect(aadText(accountBinding(email).field("totpPending"))).toBe(
      `{"d":"${sha256("{}")}","f":"totpPending","o":${JSON.stringify(email)},"r":${JSON.stringify(email)},"s":"v2","t":"accounts"}`,
    );
  });

  test("the binding of a setting names the setting as record and field, no owner, and the digest of its destination", () => {
    // Every sealed setting depends on these bytes: a change here makes the stored ones unreadable.
    const own = settingBinding("LLM_API_KEY", { provider: "openai", address: "" });
    expect(aadText(own)).toBe(
      `{"d":"${sha256('{"address":"","provider":"openai"}')}","f":"LLM_API_KEY","o":"","r":"LLM_API_KEY","s":"v2","t":"settings"}`,
    );

    const typed = settingBinding("LLM_API_KEY", { provider: "custom", address: "http://llm.test/v1/\u00fc" });
    expect(aadText(typed)).toBe(
      `{"d":"${sha256('{"address":"http://llm.test/v1/\u00fc","provider":"custom"}')}","f":"LLM_API_KEY","o":"","r":"LLM_API_KEY","s":"v2","t":"settings"}`,
    );
  });

  test("the texts of a setting's binding are taken as given: their case, spaces and slashes count", () => {
    // Which spellings mean one address is decided before a destination is built, and never here.
    const spelled = settingBinding("Llm_Api_Key", { provider: " OpenAI ", address: "http://llm.test/V1/ " });
    expect(aadText(spelled)).toBe(
      `{"d":"${sha256('{"address":"http://llm.test/V1/ ","provider":" OpenAI "}')}","f":"Llm_Api_Key","o":"","r":"Llm_Api_Key","s":"v2","t":"settings"}`,
    );
  });

  test("a destination binds by its provider and address alone, in whatever order it was built", () => {
    const built = { address: "http://llm.test", provider: "custom", label: "not part of it" };

    expect(aadText(settingBinding("LLM_API_KEY", built))).toBe(
      aadText(settingBinding("LLM_API_KEY", { provider: "custom", address: "http://llm.test" })),
    );
  });

  test("a key sealed for one address does not open for another", () => {
    const key = randomUUID();
    const destination: SettingDestination = { provider: "openai", address: "" };
    const sealed = sealSecret(key, settingBinding("LLM_API_KEY", destination));

    expect(openSecret(sealed, settingBinding("LLM_API_KEY", destination))).toEqual({ kind: "v2", value: key });
    for (const elsewhere of [
      settingBinding("LLM_API_KEY", { ...destination, address: "https://proxy.test/v1" }),
      settingBinding("LLM_API_KEY", { ...destination, provider: "custom" }),
      settingBinding("LLM_API_KEY", { provider: "", address: "openai" }),
      settingBinding("LLM_MODEL", destination),
    ]) {
      expect(openSecret(sealed, elsewhere)).toEqual({ kind: "unopenable" });
    }
  });

  test("a binding cannot be built outside the binding module", () => {
    // @ts-expect-error: EnvelopeBinding carries a brand only envelope-binding.ts can attach.
    const outsideBinding: EnvelopeBinding = { aad: new Uint8Array([1]) };

    expect(outsideBinding).toBeDefined();
  });

  test("a binding the module did not build is refused at run time, a type assertion and an empty one included", () => {
    const refusal =
      "A binding not built by connectionBinding, accountBinding or settingBinding was passed to a seal or an open.";
    for (const outsideBinding of [
      { aad: new Uint8Array(0) } as unknown as EnvelopeBinding,
      { ...connectionBinding("alice", connection(), null).field("password") },
    ]) {
      expect(() => bindingAad(outsideBinding)).toThrow(refusal);
    }
    expect(bindingAad(accountBinding("ada@example.com").field("totpSecret")).length).toBeGreaterThan(0);
  });

  test("a connection whose id or identity fields nest deeper than the limit has no binding, and says so by name", () => {
    const nested = (depth: number): unknown => {
      let value: unknown = "x";
      for (let level = 0; level < depth; level++) value = level % 2 === 0 ? [value] : { inner: value };
      return value;
    };
    const problem = `The connection's id or identity fields nest deeper than ${MAX_BINDING_DEPTH} levels, which no connection does, so it has no binding.`;

    // Far deeper than the limit, which the check must name without building the binding.
    for (const deep of [
      connection({ host: nested(3000) }),
      connection({ id: nested(3000) }),
      connection({ ssl: { caCert: nested(MAX_BINDING_DEPTH) } }),
    ]) {
      expect(connectionBindingProblem(deep, null)).toBe(problem);
      expect(() => connectionBinding("alice", deep, null)).toThrow(problem);
    }
    const deepest = connection({ host: nested(MAX_BINDING_DEPTH - 1), ssl: { caCert: nested(MAX_BINDING_DEPTH - 2) } });
    expect(connectionBindingProblem(deepest, null)).toBeNull();
    expect(bindingAad(connectionBinding("alice", deepest, null).field("password")).length).toBeGreaterThan(0);
  });

  test("a connection deeper than JSON.stringify can write is named too, because the check never serializes it", () => {
    // JSON.parse builds such a value without limit, so a store row edited outside Studio can hold one.
    const depth = 200_000;
    const nested = (open: string, close: string): unknown =>
      JSON.parse(`${open.repeat(depth)}"x"${close.repeat(depth)}`);
    const problem = `The connection's id or identity fields nest deeper than ${MAX_BINDING_DEPTH} levels, which no connection does, so it has no binding.`;

    for (const deep of [
      connection({ id: nested("[", "]") }),
      connection({ host: nested('{"a":', "}") }),
      connection({ sshTunnel: { host: nested("[", "]") } }),
    ]) {
      expect(() => JSON.stringify(deep)).toThrow(RangeError);
      expect(connectionBindingProblem(deep, null)).toBe(problem);
      expect(() => connectionBinding("alice", deep, null)).toThrow(problem);
    }
  }, 60_000);
});
