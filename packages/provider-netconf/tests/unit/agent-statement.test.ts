/**
 * The agent's reader of one NETCONF request: the two shapes it admits, read with the console's own parser, and every
 * refusal in agent mode's own words, followed by the list of reads, before anything is sent.
 */
import { describe, expect, test } from "bun:test";
import { NETCONF_AGENT_SENTENCES, readNetconfAgentStatement } from "../../src/agent-statement";
import { NETCONF_WITHHELD_TEXT } from "../../src/agent-withheld";
import { parseReadRequest } from "../../src/read-request";

const refusal = (text: string) => {
  const reading = readNetconfAgentStatement(text);
  if (reading.ok) throw new Error(`admitted: ${text}`);
  return reading;
};

describe("what is admitted", () => {
  test("the console's read request on every datastore, its path read by the console's parser, its limit kept when written", () => {
    expect(
      readNetconfAgentStatement(
        '{"datastore": "running", "path": "ietf-interfaces:interfaces/interface=ge-0%2F0%2F1"}',
      ),
    ).toEqual({
      ok: true,
      plan: {
        kind: "read",
        datastore: "running",
        path: [
          { module: "ietf-interfaces", name: "interfaces" },
          { name: "interface", keys: ["ge-0/0/1"] },
        ],
      },
    });
    for (const datastore of ["candidate", "startup", "operational", "intended"] as const) {
      const reading = readNetconfAgentStatement(JSON.stringify({ datastore, path: "m:n", limit: 7 }));
      expect(reading).toEqual({
        ok: true,
        plan: { kind: "read", datastore, path: [{ module: "m", name: "n" }], limit: 7 },
      });
    }
  });

  test("a schema request naming one module", () => {
    expect(readNetconfAgentStatement('{"schema": "ietf-interfaces"}')).toEqual({
      ok: true,
      plan: { kind: "schema", module: "ietf-interfaces" },
    });
  });
});

describe("what is refused before anything is sent, in agent mode's words with the list of reads", () => {
  test("anything that is not one of the two shapes", () => {
    for (const text of [
      "get-config running",
      "[1]",
      "null",
      '"x"',
      "{}",
      '{"operation": "edit-config"}',
      '{"rpc": "<edit-config/>"}',
    ]) {
      const reading = refusal(text);
      expect(["not-json", "not-an-object", "no-shape"]).toContain(reading.rule);
      expect(reading.message).toEndWith(`${NETCONF_AGENT_SENTENCES.reads} Nothing was sent.`);
    }
    expect(refusal("not json").message).toStartWith("The request is not JSON.");
  });

  test("a field neither shape names: a filter, an operation, a with-defaults or a second module", () => {
    expect(refusal('{"datastore": "running", "path": "m:n", "filter": "<x/>"}').message).toStartWith(
      "The read request holds a field agent mode does not read (filter).",
    );
    expect(
      refusal('{"datastore": "running", "path": "m:n", "operation": "edit-config", "with-defaults": "report-all"}')
        .message,
    ).toContain("(operation, with-defaults)");
    expect(refusal('{"schema": "a", "datastore": "running"}').message).toStartWith(
      "A schema request names one module and nothing else",
    );
    expect(refusal('{"schema": 1}').rule).toBe("schema-shape");
  });

  test("the console parser's own refusals, a datastore NETCONF has none of, and a path without its module", () => {
    expect(refusal('{"datastore": "running"}').message).toStartWith("This read names no path");
    expect(refusal('{"path": "m:n"}').message).toStartWith("This read names no datastore");
    expect(refusal('{"datastore": "running", "path": "m:n", "limit": 0}').message).toStartWith(
      "A limit is a whole number",
    );
    expect(refusal('{"datastore": "secrets", "path": "m:n"}').message).toStartWith(
      "NETCONF has no datastore named secrets.",
    );
    expect(refusal('{"datastore": "running", "path": "interfaces"}').message).toStartWith(
      "A read names its module on its first node",
    );
  });

  test("a node name or module name outside the YANG identifier grammar, which would become element text", () => {
    for (const path of ["m:n><edit-config", "m:a b", "m:<x>", "m%3Ax:y"]) {
      expect(refusal(JSON.stringify({ datastore: "running", path })).rule).toBe("not-an-identifier");
    }
    expect(refusal('{"schema": "a><b"}').rule).toBe("not-an-identifier");
  });

  test("a key value holding the end-of-message separator", () => {
    expect(refusal(JSON.stringify({ datastore: "running", path: "m:n=a]]>]]>b" })).message).toStartWith(
      "A key value holds ]]>]]>",
    );
  });

  test("a path into, or the schema of, a module withheld whole, at any node", () => {
    for (const text of [
      '{"datastore": "running", "path": "ietf-keystore:keystore"}',
      '{"datastore": "operational", "path": "ietf-interfaces:interfaces/ietf-netconf-acm:nacm"}',
      '{"schema": "ietf-netconf-acm"}',
      '{"schema": "ietf-keystore"}',
    ]) {
      const reading = refusal(text);
      expect(reading.rule).toBe("withheld-module");
      expect(reading.message).toContain("is withheld from agent mode whole");
    }
  });

  test("the list of reads names both shapes, the five datastores, the refusal past the budget and every withheld kind", () => {
    for (const part of [
      '{"datastore": "running"',
      '{"schema": "ietf-interfaces"}',
      "get-config",
      "get-data",
      "refused rather than cut",
      NETCONF_WITHHELD_TEXT,
    ]) {
      expect(NETCONF_AGENT_SENTENCES.reads).toContain(part);
    }
  });
});

describe("each rule answers its own refusal code", () => {
  test("each rule of the console's parser, the identifier grammar and agent mode answers its own refusal code", () => {
    const cases: Array<[string, string]> = [
      ["not json", "not-json"],
      ["[1]", "not-an-object"],
      ["{}", "no-shape"],
      ['{"schema": "a", "datastore": "running"}', "schema-shape"],
      ['{"datastore": "running", "path": "m:n", "filter": "<x/>"}', "unknown-field"],
      ['{"path": "m:n"}', "no-datastore"],
      ['{"datastore": "running"}', "no-path"],
      ['{"datastore": "running", "path": "/"}', "no-path"],
      ['{"datastore": "running", "path": "m:n", "limit": 0}', "bad-limit"],
      ['{"datastore": "secrets", "path": "m:n"}', "unknown-datastore"],
      ['{"datastore": "running", "path": "interfaces"}', "no-module"],
      ['{"datastore": "running", "path": "m:a b"}', "not-an-identifier"],
      ['{"datastore": "running", "path": "m:a/l=%zz"}', "malformed-escape"],
      [JSON.stringify({ datastore: "running", path: "m:n=a]]>]]>b" }), "separator-in-key"],
      ['{"schema": "ietf-keystore"}', "withheld-module"],
    ];
    expect(cases.map(([text]) => [text, refusal(text).rule])).toEqual(cases);
  });

  test("a malformed percent escape in a key is refused by its own code, never thrown", () => {
    for (const key of ["%", "%2", "%ZZ", "%E0%A4%A", "%C0", "%FF"]) {
      const text = JSON.stringify({ datastore: "running", path: `m:a/l=${key}` });
      const reading = refusal(text);
      expect({ key, rule: reading.rule }).toEqual({ key, rule: "malformed-escape" });
      expect(reading.message).toStartWith("A key path segment holds a percent escape that is not valid. ");
      expect(reading.message).toEndWith(`${NETCONF_AGENT_SENTENCES.reads} Nothing was sent.`);
    }
  });

  test("a request that writes a key twice is refused by its own code, as the tool path's form refuses it", () => {
    // JSON.parse keeps the last of two equal keys, so a reader of the parsed value would read a request the model may
    // not have meant; the form's own step refuses it on the tool path, and the record's reader refuses it the same way.
    const repeated = NETCONF_AGENT_SENTENCES.request("The request names a key more than once; write each key once");
    for (const text of [
      '{"datastore": "running", "path": "m:n", "datastore": "candidate"}',
      '{"schema": "a", "schema": "b"}',
      // The second key is "path" spelled with a JSON escape of its "a", which JSON reads as the same key.
      '{"datastore": "running", "path": "m:a", "p\\u0061th": "m:b"}',
      // Before the shape: the form refuses a key written twice before it reads any key's meaning.
      '{"a": 1, "a": 2}',
    ]) {
      const reading = refusal(text);
      expect({ text, rule: reading.rule, message: reading.message }).toEqual({
        text,
        rule: "repeated-key",
        message: repeated,
      });
    }
    // A request with no key written twice reads as before.
    expect(readNetconfAgentStatement('{"schema": "a"}')).toEqual({ ok: true, plan: { kind: "schema", module: "a" } });
    // The console keeps its reading of a key written twice: its last value.
    expect(parseReadRequest('{"datastore": "running", "path": "m:n", "datastore": "candidate"}').datastore).toBe(
      "candidate",
    );
  });
});
