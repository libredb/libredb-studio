/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. Studio's host
 * calls a function of the table on its server, never through the record. MongoDB's engine exports its command
 * redaction reader under the name the manifest's `sqlText.redaction.reader` states, which its granted redaction names
 * too, mongo's confirmation and agent request readers under the names its `statementLanguageData` states, and the
 * dialect's request functions under the names its `editor.dialect.requestFunctions` states, its paste reader under the
 * name its `connection.connectionString.paste.reader` states, and its recommendation card's check under the name its
 * `statementLanguageData.agent.card.check` states, and its inventory check under the name its
 * `statementLanguageData.agent.request.inventoryCheck` states, and its resource discovery function under the name its
 * `resourceDiscovery.connection` states. The SDK refuses a table
 * holding a name the manifest states at no slot, so each name joins the table with its slot.
 */
import { describe, expect, test } from "bun:test";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { readMongoAgentRequest } from "../../src/agent-request";
import { mongoIndexCardCheck } from "../../src/card";
import { mongoConfirmation } from "../../src/confirmation";
import { MONGODB_FUNCTIONS } from "../../src/functions";
import { mongodbCount, mongodbSelect, mongodbTable } from "../../src/generators";
import { mongoInventoryCheck } from "../../src/inventory-check";
import { pasteReader } from "../../src/paste";
import { redactMongoCommand } from "../../src/redaction";
import { resourceConnection } from "../../src/resource-discovery";
import { mongodbInsert } from "../../src/test-data";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

describe("the function table", () => {
  test("the function table exports each function at the name the manifest states, and no name it does not state", () => {
    if (engine === undefined) throw new Error("The manifest declares no engine.");
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect([...names].sort((a, b) => a.slot.localeCompare(b.slot))).toEqual([
      { slot: "/connection/connectionString/paste/reader", name: "pasteReader" },
      { slot: "/discovery/connection", name: "discoveredConnection" },
      { slot: "/editor/dialect/requestFunctions/count", name: "mongodbCount" },
      { slot: "/editor/dialect/requestFunctions/insert", name: "mongodbInsert" },
      { slot: "/editor/dialect/requestFunctions/select", name: "mongodbSelect" },
      { slot: "/editor/dialect/requestFunctions/table", name: "mongodbTable" },
      { slot: "/resourceDiscovery/connection", name: "resourceConnection" },
      { slot: "/sqlText/redaction/reader", name: "redactionReader" },
      { slot: "/statementLanguageData/agent/card/check", name: "mongoIndexCardCheck" },
      { slot: "/statementLanguageData/agent/request/inventoryCheck", name: "inventoryCheck" },
      { slot: "/statementLanguageData/agent/request/reader", name: "mongoAgentRequest" },
      { slot: "/statementLanguageData/confirmation/function", name: "mongoConfirmation" },
    ]);
    expect(engine.grants?.grants.redaction).toEqual({ kind: "command", reader: "redactionReader" });
    expect(Object.keys(MONGODB_FUNCTIONS)).toEqual(["mongodb"]);
    expect(Object.keys(MONGODB_FUNCTIONS.mongodb).sort()).toEqual(names.map(({ name }) => name).sort());
    expect(MONGODB_FUNCTIONS.mongodb.redactionReader).toBe(redactMongoCommand);
    expect(MONGODB_FUNCTIONS.mongodb.mongodbTable).toBe(mongodbTable);
    expect(MONGODB_FUNCTIONS.mongodb.mongodbSelect).toBe(mongodbSelect);
    expect(MONGODB_FUNCTIONS.mongodb.mongodbCount).toBe(mongodbCount);
    expect(MONGODB_FUNCTIONS.mongodb.mongodbInsert).toBe(mongodbInsert);
    expect(MONGODB_FUNCTIONS.mongodb.mongoConfirmation).toBe(mongoConfirmation);
    expect(MONGODB_FUNCTIONS.mongodb.mongoAgentRequest).toBe(readMongoAgentRequest);
    expect(MONGODB_FUNCTIONS.mongodb.pasteReader).toBe(pasteReader);
    expect(MONGODB_FUNCTIONS.mongodb.mongoIndexCardCheck).toBe(mongoIndexCardCheck);
    expect(MONGODB_FUNCTIONS.mongodb.inventoryCheck).toBe(mongoInventoryCheck);
    expect(MONGODB_FUNCTIONS.mongodb.resourceConnection).toBe(resourceConnection);
    expect(Object.isFrozen(MONGODB_FUNCTIONS) && Object.isFrozen(MONGODB_FUNCTIONS.mongodb)).toBe(true);
  });
});
