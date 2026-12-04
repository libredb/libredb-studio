/**
 * InfluxDB's and InfluxDB 3's connection-field copy: describe "declared connection-field copy (#1085)" > "influxdb
 * declares its label, port, fields, ..." and "influxdb3 declares its label, port, no User field, ...", moved out of the
 * shared test tests/unit/lib/db-ui-config.test.ts with their titles, describe path, inputs, assertions, comments and
 * the two sentences they share (`INFLUX_HOST_HINT`, `INFLUX_CONSENT_HINT`) kept, and the bundled client catalog read as
 * that file reads it. The rules over every engine's copy stay in that file on its other engines' titles and on its
 * planted ones. The pair's switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { getDBConfig, hostUriSchemes, offersSshTunnel, takesConnectionField } from "@/lib/db-ui-config";
import { InfluxDBIcon } from "@/components/icons/db-icons";
import { CREDENTIAL_WARNINGS } from "@/lib/db/credential-warnings";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";

const CATALOG = bundledClientCatalog();

describe("declared connection-field copy (#1085)", () => {
  /** The sentences both InfluxDB types share (InfluxDB spec A.3). */
  const INFLUX_HOST_HINT =
    "A name or address, or a pasted http:// or https:// address, which is split into Host and Port. InfluxDB Cloud endpoints are https on port 443.";
  const INFLUX_CONSENT_HINT =
    "Ticked, the password or token crosses the network in cleartext to this host. On InfluxDB 3 Core every token is an admin token that reaches server-side code. Prefer TLS or an SSH tunnel; SSL mode require sends the token to a server whose certificate is not checked.";

  test("influxdb declares its label, port, fields, Password or token, the hints, the consent hint and the Host box addresses (InfluxDB spec A.3)", () => {
    const influxdb = getDBConfig("influxdb");
    expect(influxdb).toMatchObject({
      label: "InfluxDB (InfluxQL)",
      color: "text-hue-purple-alt",
      defaultPort: "8086",
      showConnectionStringToggle: false,
      connectionFields: ["host", "port", "user", "password", "database", "allowInsecureAuth"],
    });
    expect(influxdb.icon).toBe(InfluxDBIcon);
    // The SSL panel and the SSH tunnel are both offered.
    expect(offersSshTunnel(CATALOG, "influxdb")).toBe(true);
    expect(influxdb.fieldLabels).toEqual({ password: "Password or token" });
    expect(influxdb.fieldHints).toEqual({
      host: INFLUX_HOST_HINT,
      password: "1.x: the user's password. 2.x and InfluxDB 3: an API token, with User empty.",
      database:
        'A 1.x database, a 2.x bucket, or an InfluxDB 3 database: the default for a run, not a filter. Empty: the only database the credential can list, or name it in the statement as "db".."measurement".',
      allowInsecureAuth: INFLUX_CONSENT_HINT,
    });
    expect(hostUriSchemes(getDBConfig("influxdb"))).toEqual(["http", "https"]);
    expect(influxdb.credentialWarnings).toBe(CREDENTIAL_WARNINGS.influxdb);
  });

  test("influxdb3 declares its label, port, no User field, Token, the hints, the consent hint and the Host box addresses (InfluxDB spec A.3)", () => {
    const influxdb3 = getDBConfig("influxdb3");
    expect(influxdb3).toMatchObject({
      label: "InfluxDB 3 (SQL)",
      color: "text-hue-violet-alt",
      defaultPort: "8181",
      showConnectionStringToggle: false,
      connectionFields: ["host", "port", "password", "database", "allowInsecureAuth"],
    });
    // The same generic mark as the InfluxQL type: one product, two query languages.
    expect(influxdb3.icon).toBe(InfluxDBIcon);
    expect(offersSshTunnel(CATALOG, "influxdb3")).toBe(true);
    expect(takesConnectionField("influxdb3", "user")).toBe(false);
    expect(influxdb3.fieldLabels).toEqual({ password: "Token" });
    expect(influxdb3.fieldHints).toEqual({
      host: INFLUX_HOST_HINT,
      password:
        "Empty only for a server started with --without-auth. On InfluxDB 3 Core every token is an admin token.",
      database:
        "The one InfluxDB 3 database this connection reads. Empty: the only database the token can list; with more than one, set it here.",
      allowInsecureAuth: INFLUX_CONSENT_HINT,
    });
    expect(hostUriSchemes(getDBConfig("influxdb3"))).toEqual(["http", "https"]);
    expect(influxdb3.credentialWarnings).toBe(CREDENTIAL_WARNINGS.influxdb3);
  });
});
