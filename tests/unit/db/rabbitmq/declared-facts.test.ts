/**
 * RabbitMQ's own declared facts: its two cases of the shared test tests/unit/lib/db-ui-config.test.ts ("declared field
 * rules (Databend design 6.3)") and its case of tests/unit/lib/sql/fence-tags.test.ts ("fenceTagEngine"), moved here
 * with their titles, describe paths, inputs, assertions and comments kept. The form rules are read from RabbitMQ's
 * served form (`getDBConfig`), so the two identity lines that held that form to the `RABBITMQ_FIELD_RULES` and
 * `RABBITMQ_FIELD_HINTS` exports of src/lib/db/connection-form.ts left with those exports. The rules over every
 * engine's form and fence tags stay in those files. RabbitMQ's switch ports or removes tests/unit/db/rabbitmq/ whole
 * and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import {
  connectionFieldHint,
  connectionFieldLabel,
  connectionFieldPlaceholder,
  DB_UI_CONFIG,
  getDBConfig,
} from "@/lib/db-ui-config";
import type { BundledEngineId } from "@/lib/db/engine-catalog/catalog.generated";
import { readAmqpPort, readPathPrefix } from "@/lib/db/providers/stream/rabbitmq/connection-options";
import { AMQP_PORT_SHAPE } from "@/lib/db/providers/stream/rabbitmq/errors";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { BUNDLED_FENCE_TAGS } from "../../../helpers/bundled-fence-tags";

describe("declared field rules (Databend design 6.3)", () => {
  test("RabbitMQ's form rules accept exactly what the provider's rules accept, which the dialog cannot import", () => {
    const rules = getDBConfig("rabbitmq").fieldRules;
    expect(rules?.amqpPort?.format?.sentence).toBe(AMQP_PORT_SHAPE);
    expect(rules?.apiPath?.format?.sentence).toStartWith("Path prefix ");
    const accepts = (read: (value: string) => unknown, value: string): boolean => {
      try {
        read(value);
        return true;
      } catch {
        return false;
      }
    };
    const ports = ["1", "5672", "5671", "9999", "10000", "59999", "64999", "65499", "65529", "65535"];
    const notPorts = ["0", "00", "05672", "65536", "65540", "70000", "123456", "-1", "+1", "1e3", " 1", "56 72", "x"];
    for (const value of [...ports, ...notPorts]) {
      expect({ value, dialog: rules?.amqpPort?.format?.pattern.test(value) }).toEqual({
        value,
        dialog: accepts(readAmqpPort, value),
      });
    }
    const prefixes = [
      "/",
      "/rabbitmq",
      "/rabbitmq/",
      "/a/b-c",
      "/apis",
      "/v1/api-x",
      "/.a",
      "/a..",
      "/~u:@!$&'()*+,;=",
      "/A_b.c",
    ];
    const notPrefixes = [
      "rabbitmq",
      "//",
      "/a//b",
      "/rabbitmq//",
      "/.",
      "/..",
      "/a/./b",
      "/api",
      "/x/api",
      "/api/",
      "/a%2F",
      "/a?b",
      "/a#b",
      "/a b",
      "/é",
    ];
    for (const value of [...prefixes, ...notPrefixes]) {
      expect({ value, dialog: rules?.apiPath?.format?.pattern.test(value) }).toEqual({
        value,
        dialog: accepts(readPathPrefix, value),
      });
    }
  });

  test("RabbitMQ labels its port as the management port, offers no tunnel, and states its read-only mode", () => {
    const config = getDBConfig("rabbitmq");
    expect(config).toMatchObject({
      label: "RabbitMQ",
      defaultPort: "15672",
      color: "text-hue-lime-alt",
      showConnectionStringToggle: false,
      hostAcceptsUri: ["http", "https"],
    });
    expect(config.connectionFields).toEqual([
      "host",
      "port",
      "user",
      "password",
      "amqpPort",
      "apiPath",
      "allowInsecureAuth",
    ]);
    expect(connectionFieldLabel(config, "allowInsecureAuth", "x")).toBe("Send the password without TLS");
    expect(connectionFieldHint(config, "allowInsecureAuth")).toStartWith(
      "Sends the username and password in clear text to the management API and the AMQP port",
    );
    expect(connectionFieldLabel(config, "port", "Port")).toBe("Management port");
    // The field the provider's sentences call Host, not the dialog's "Host & Instance".
    expect(connectionFieldLabel(config, "host", "Host & Instance")).toBe("Host");
    // The shared Host row draws a port label only where one is declared, so no other engine's dialog gains one.
    // Apache Spark declares a plain Port beside its relabelled Host, Token, Catalog and Namespace.
    expect(
      (Object.keys(DB_UI_CONFIG) as BundledEngineId[]).filter(
        (type) => DB_UI_CONFIG[type].fieldLabels?.port !== undefined,
      ),
    ).toEqual(["spark", "rabbitmq"]);
    expect(connectionFieldLabel(config, "amqpPort", "x")).toBe("AMQP port");
    expect(connectionFieldLabel(config, "apiPath", "x")).toBe("Path prefix");
    expect(connectionFieldPlaceholder(config, "amqpPort", "5672")).toBe("Empty: browse only");
    expect(connectionFieldHint(config, "amqpPort")).toBe(
      "5672, or 5671 with TLS. Only for stream reads; leave empty to browse only. Test Connection checks the management API only; the AMQP port is checked on the first read.",
    );
    expect(connectionFieldHint(config, "port")).toBe("15671 with TLS; 443 when a TLS proxy serves the management API");
    expect(connectionFieldHint(config, "host")).toContain("A path such as /rabbitmq goes in Path prefix.");
  });
});

describe("fenceTagEngine", () => {
  test("rabbitread names rabbitmq, the agent's name for the only read request language RabbitMQ runs", () => {
    expect(fenceTagEngine("rabbitread", BUNDLED_FENCE_TAGS)).toBe("rabbitmq");
    expect(isQueryFenceTag("rabbitread", BUNDLED_FENCE_TAGS)).toBe(true);
    expect(fenceTagEngine("rabbitmq", BUNDLED_FENCE_TAGS)).toBe("rabbitmq");
  });
});
