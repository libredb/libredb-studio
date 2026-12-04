/**
 * Prometheus's connection form facts: describe "db-ui-config" > "getDBConfig" > "prometheus exposes its label, the API
 * port and the four fields its HTTP API reads" and "prometheus offers no Database box, because the server holds one
 * TSDB and nothing to select", and describe "declared connection-field copy (#1085)" > "prometheus declares the password
 * label and hint, because its one password box also carries a bearer token", moved out of the shared test
 * tests/unit/lib/db-ui-config.test.ts with their titles, describe paths, inputs, assertions and comments kept, and the
 * field checklist they walk (`FIELD_CHECKLIST`, `EVERY_FIELD`) copied. Prometheus's line of "network databases are not
 * file-based" is removed there, held by its other engines. The rules over every engine stay in that file. Prometheus's
 * switch ports or removes tests/unit/db/prometheus/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import {
  type ConnectionField,
  connectionFieldHint,
  connectionFieldLabel,
  getDBConfig,
  takesConnectionField,
} from "@/lib/db-ui-config";

/**
 * Every connection field, as a total record so a field added to `connectionFields` fails to
 * compile here until it is listed, and the walk below cannot miss it.
 */
const FIELD_CHECKLIST: Record<ConnectionField, true> = {
  host: true,
  port: true,
  user: true,
  password: true,
  database: true,
  schema: true,
  connectionString: true,
  serviceName: true,
  instanceName: true,
  localDataCenter: true,
  authSource: true,
  apiKeyId: true,
  apiKeySecret: true,
  allowInsecureAuth: true,
  warehouse: true,
  location: true,
  region: true,
  apiPath: true,
  namespaces: true,
  tlsServerName: true,
  authMethod: true,
  privateKey: true,
  privateKeyPassphrase: true,
  role: true,
};
const EVERY_FIELD = Object.keys(FIELD_CHECKLIST) as ConnectionField[];

describe("db-ui-config", () => {
  describe("getDBConfig", () => {
    test("prometheus exposes its label, the API port and the four fields its HTTP API reads", () => {
      expect(getDBConfig("prometheus").label).toBe("Prometheus");
      expect(getDBConfig("prometheus").defaultPort).toBe("9090");
      expect(getDBConfig("prometheus").connectionFields).toEqual(["host", "port", "user", "password"]);
    });

    test("prometheus offers no Database box, because the server holds one TSDB and nothing to select", () => {
      // Every read of the HTTP API is addressed to the one TSDB the server holds (#1085 6.1), the
      // Druid and OpenSearch shape: a selector would be a control with no effect.
      expect(getDBConfig("prometheus").connectionFields).not.toContain("database");
      expect(takesConnectionField("prometheus", "database")).toBe(false);
      // The control: the same entry takes the credential boxes its transport reads.
      expect(takesConnectionField("prometheus", "user")).toBe(true);
      expect(takesConnectionField("prometheus", "password")).toBe(true);
    });
  });
});

describe("declared connection-field copy (#1085)", () => {
  test("prometheus declares the password label and hint, because its one password box also carries a bearer token", () => {
    const config = getDBConfig("prometheus");
    expect(connectionFieldLabel(config, "password", "Password")).toBe("Password or token");
    expect(connectionFieldHint(config, "password")).toBe("Leave User empty to send this as a bearer token.");
    // The hint and the credential refusal both name the field "User", so the label says it too.
    expect(connectionFieldLabel(config, "user", "Username")).toBe("User");
    expect(connectionFieldHint(config, "user")).toBeUndefined();
    // The control: every other field keeps the dialog's own word and draws no hint.
    for (const field of EVERY_FIELD.filter((candidate) => candidate !== "password" && candidate !== "user")) {
      expect(connectionFieldLabel(config, field, "the dialog's own word")).toBe("the dialog's own word");
      expect(connectionFieldHint(config, field)).toBeUndefined();
    }
  });
});
