import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONNECTION_FIELDS, type ConnectionField } from "@/lib/db/connection-fields";
import { CONNECTION_FIELDS as SECRET_CLASS } from "@/lib/storage/secret-fields";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { BUNDLED_DECLARED_FIELDS } from "@/lib/db/engine-catalog/connection.generated";
import type { EngineRecord } from "@/lib/db/server-catalog";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { engineForm } from "../../../src/backend/engine-catalog";
import {
  FIELD_PROMPTS,
  FORM_DEFAULTS,
  fieldInput,
  fieldLabel,
  isMaskedField,
  pathLabel,
} from "../../../src/host/connections/field-prompts";
import type { EngineField } from "../../../src/protocol";
import {
  DECLARED_FIELD_GRANTS,
  declaresFields,
  PACKAGE_ENGINE,
  plantedPackageCatalog,
} from "../../fakes/package-catalog";

const FIELDS = Object.keys(FIELD_PROMPTS) as ConnectionField[];

/** `name` as engines/list lists a field of Studio's own with no label, hint or placeholder of its engine's. */
const core = (name: ConnectionField): EngineField => ({
  name,
  label: null,
  hint: null,
  placeholder: null,
  placement: "open",
  declared: null,
});
const ROOT = join(__dirname, "..", "..", "..", "..");

describe("FIELD_PROMPTS", () => {
  it("has a prompt for every field any engine declares, but each an engine declares for itself, which its form asks", () => {
    for (const [type, fields] of Object.entries(CONNECTION_FIELDS)) {
      const own = new Set(BUNDLED_DECLARED_FIELDS[type as BundledEngineId].map(({ name }) => name));
      for (const field of fields) {
        assert.equal(Object.hasOwn(FIELD_PROMPTS, field), !own.has(field), `${type} declares ${field}`);
      }
    }
    // RabbitMQ's AMQP port, Modbus's register map, NETCONF's host key pin, OPC UA's security mode and server
    // certificate pin and Oxia's data servers among the fields an engine declares for itself, no prompt of the
    // extension's own.
    for (const field of [
      "amqpPort",
      "registerMap",
      "hostKeyFingerprint",
      "securityMode",
      "serverCertificateThumbprint",
      "dataServers",
    ])
      assert.equal(Object.hasOwn(FIELD_PROMPTS, field), false, field);
  });

  it("gives each field the extension's word for it", () => {
    assert.deepEqual(Object.fromEntries(FIELDS.map((field) => [field, FIELD_PROMPTS[field].label])), {
      host: "Host",
      port: "Port",
      user: "User",
      password: "Password",
      database: "Database",
      schema: "Schema",
      connectionString: "Connection string",
      serviceName: "Service name",
      instanceName: "Instance name",
      localDataCenter: "Local data center",
      authSource: "Authentication database",
      apiKeyId: "API key ID",
      apiKeySecret: "API key secret",
      allowInsecureAuth: "Allow credentials without TLS",
      warehouse: "Warehouse",
      location: "Location",
      region: "Region",
      apiPath: "API path",
      namespaces: "Namespaces",
      tlsServerName: "TLS server name",
      authMethod: "Sign-in method",
      privateKey: "Private key",
      privateKeyPassphrase: "Private key passphrase",
      role: "Role",
    });
  });

  it("asks port as a port, never asks four fields in a box, and every other field as text", () => {
    assert.deepEqual(
      Object.entries(FIELD_PROMPTS)
        .filter(([, prompt]) => prompt.input !== "text")
        .map(([field, prompt]) => [field, prompt.input]),
      [
        ["port", "port"],
        ["connectionString", "none"],
        ["allowInsecureAuth", "none"],
        ["privateKey", "none"],
      ],
    );
  });

  it("cannot be changed at run time", () => {
    assert.equal(Object.isFrozen(FIELD_PROMPTS), true);
  });
});

describe("isMaskedField", () => {
  it("masks a field exactly when the classification calls it secret", () => {
    for (const field of FIELDS) assert.equal(isMaskedField(core(field)), SECRET_CLASS[field] === "secret", field);
  });

  it("masks the credentials and nothing else, whatever the input kind", () => {
    const masked: ConnectionField[] = [
      "password",
      "connectionString",
      "apiKeyId",
      "apiKeySecret",
      "privateKey",
      "privateKeyPassphrase",
    ];
    for (const field of masked) assert.equal(isMaskedField(core(field)), true, field);
    for (const field of ["host", "user", "authSource", "namespaces"] as const) {
      assert.equal(isMaskedField(core(field)), false, field);
    }
  });

  it("a declared field is asked by its control and masked by its granted class", () => {
    const form = engineForm(
      plantedPackageCatalog(declaresFields, DECLARED_FIELD_GRANTS).engines.get(PACKAGE_ENGINE) as EngineRecord,
    );
    const asked = Object.fromEntries(
      form.fields.map((field) => [field.name, [fieldLabel(field), fieldInput(field), isMaskedField(field)]]),
    );
    assert.deepEqual(asked, {
      host: ["Server", "text", false],
      port: ["Port", "port", false],
      user: ["User", "text", false],
      password: ["Password", "text", true],
      database: ["Database", "text", false],
      // A select is asked as a pick of its choices; masked only where the granted class is secret, whatever the
      // declared class.
      tenantRegion: ["Region", "select", false],
      tenantPhrase: ["Tenant phrase", "text", true],
      routeMap: ["Route map", "none", false],
      viewNote: ["View note", "text", false],
      planNote: ["Plan note", "text", true],
    });
  });

  it("asks NETCONF's host key pin, a field its declaration declares for itself, as text under its declared label, unmasked", () => {
    const form = engineForm(LEGACY_ENGINES.get("netconf") as EngineRecord);
    const pin = form.fields.find((field) => field.name === "hostKeyFingerprint");
    assert.ok(pin !== undefined, "NETCONF's form asks no host key pin");
    assert.deepEqual([fieldLabel(pin), fieldInput(pin), isMaskedField(pin)], ["Host key fingerprint", "text", false]);
    assert.deepEqual(pin.declared, { class: "identity", input: "text" });
  });

  it("asks Oxia's data servers, a field its declaration declares for itself, as text under its declared label, unmasked", () => {
    const form = engineForm(LEGACY_ENGINES.get("oxia") as EngineRecord);
    const servers = form.fields.find((field) => field.name === "dataServers");
    assert.ok(servers !== undefined, "Oxia's form asks no data servers");
    assert.deepEqual(
      [fieldLabel(servers), fieldInput(servers), isMaskedField(servers)],
      ["Data servers", "text", false],
    );
    assert.deepEqual(servers.declared, { class: "identity", input: "text" });
  });

  it("asks OPC UA's security mode as a pick of its three choices, strongest first, and its server certificate pin as text under its declared label, unmasked", () => {
    const form = engineForm(LEGACY_ENGINES.get("opcua") as EngineRecord);
    const mode = form.fields.find((field) => field.name === "securityMode");
    const pin = form.fields.find((field) => field.name === "serverCertificateThumbprint");
    assert.ok(mode !== undefined && pin !== undefined, "OPC UA's form asks no security mode or no pin");
    // No None item: the first item, the one a bare Enter takes, is the mode the provider reads an absent one as.
    assert.deepEqual(mode.declared, {
      class: "identity",
      input: "select",
      choices: ["SignAndEncrypt", "Sign", "None"].map((value) => ({ value, label: value })),
      offerNone: false,
    });
    assert.deepEqual([fieldLabel(mode), fieldInput(mode), isMaskedField(mode)], ["Security mode", "select", false]);
    assert.deepEqual(pin.declared, { class: "identity", input: "text" });
    assert.deepEqual([fieldLabel(pin), fieldInput(pin), isMaskedField(pin)], ["Server certificate", "text", false]);
  });

  it("refuses a field that is neither one of Studio's own nor declared, naming it", () => {
    const stray: EngineField = { ...core("host"), name: "tenantStray" };
    assert.throws(() => fieldInput(stray), new Error("tenantStray is not a connection field this extension asks for."));
    assert.throws(
      () => isMaskedField(stray),
      new Error("tenantStray is not a connection field this extension asks for."),
    );
    assert.throws(() => fieldLabel(stray), new Error("tenantStray is not a connection field this extension asks for."));
  });
});

describe("fieldLabel", () => {
  it("takes FIELD_PROMPTS' word where the engine gives no label", () => {
    assert.equal(fieldLabel(core("authSource")), "Authentication database");
  });

  it("takes the engine's label where it gives one", () => {
    assert.equal(fieldLabel({ ...core("password"), label: "Auth Token" }), "Auth Token");
  });
});

describe("pathLabel", () => {
  it("labels a root path with FIELD_PROMPTS and any other path as written", () => {
    assert.equal(pathLabel("password"), "Password");
    assert.equal(pathLabel("connectionString"), "Connection string");
    assert.equal(pathLabel("ssl.clientKey"), "ssl.clientKey");
  });

  it("writes a secret root path no form asks as it is", () => {
    assert.equal(pathLabel("agentPassword"), "agentPassword");
  });
});

describe("FORM_DEFAULTS", () => {
  it("repeats the web form's host and SSL mode, and fails when either changes there", () => {
    assert.deepEqual(FORM_DEFAULTS, { host: "localhost", sslMode: "disable" });
    const lines = readFileSync(join(ROOT, "src", "hooks", "use-connection-form.ts"), "utf8").split("\n");
    const start = lines.indexOf("export const CONNECTION_FORM_DEFAULTS = {");
    assert.notEqual(start, -1, "CONNECTION_FORM_DEFAULTS is not declared where this guard reads it");
    const end = lines.indexOf("};", start);
    assert.notEqual(end, -1);
    const body = lines.slice(start + 1, end);
    assert.ok(body.includes('  host: "localhost",'), "the web form's default host changed");
    assert.ok(body.includes('  sslMode: "disable" as SSLMode,'), "the web form's default SSL mode changed");
  });
});
