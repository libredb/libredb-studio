/**
 * OPC UA's connection-field row and its form's address row: OPC UA's assertions split out of two shared tests, each
 * under a title naming OPC UA. From tests/unit/db/connection-fields/census.test.ts, "the connection-field records >
 * rows keep today's lists, in order", OPC UA's row; the shared title keeps the other engines' rows. From
 * tests/unit/db/connection-fields/descriptors.test.ts, "the connection form layout > says whether the address row has a
 * port and whether the cleartext consent is offered", OPC UA's form with no port; the shared title holds the rule on a
 * planted package engine whose form lists no port. OPC UA's switch removes tests/unit/db/opcua/ whole and names each
 * title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { connectionFormLayout } from "@/lib/db/connection-field-layout";
import { CONNECTION_FIELDS } from "@/lib/db/connection-fields";
import { engineConnectionForm } from "@/lib/db-ui-config";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";

describe("OPC UA's connection fields", () => {
  test("OPC UA's connection-field row keeps today's list, in order", () => {
    expect(CONNECTION_FIELDS.opcua).toEqual([
      "host",
      "user",
      "password",
      "securityMode",
      "serverCertificateThumbprint",
    ]);
  });

  test("OPC UA's form has no port in its address row", () => {
    // OPC UA's form as the dialog composes it, with the descriptors of the fields it declares for itself.
    expect(connectionFormLayout(engineConnectionForm(bundledClientCatalog(), "opcua"), {})).toMatchObject({
      takesPort: false,
    });
  });
});
