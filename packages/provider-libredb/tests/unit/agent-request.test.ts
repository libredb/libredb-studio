/**
 * libredbkv's agent request reader (`readLibreDBAgentRequest` in ../../src/agent-request): Studio calls it on its server
 * for every agent command the language's text form admits, and it answers in the SDK's form what the command reader
 * (`readLibreDBReadCommand`) answers. An admitted read's identity is the parsed command, as the legacy repair ledger's
 * fingerprint read it (src/lib/agent/languages/libredbkv/adapter.ts `fingerprintLibredbkv` at 1689df5c3), so spellings
 * of one read are one identity; a refused command answers the code of the rule it broke, the code the manifest's
 * `readerRefusals` states with its sentence. The text form's own bound, 4,096 characters, is the manifest's member and
 * is read there.
 */
import { describe, expect, test } from "bun:test";
import { readLibreDBAgentRequest } from "../../src/agent-request";

describe("readLibreDBAgentRequest", () => {
  test.each([
    ["get users:1", { verb: "get", key: "users:1" }],
    ['get "a key with spaces"', { verb: "get", key: "a key with spaces" }],
    ["prefix users:", { verb: "prefix", prefix: "users:" }],
    ["range a z", { verb: "range", start: "a", end: "z" }],
    ["range '' 'users:~'", { verb: "range", start: "", end: "users:~" }],
  ] as const)("admits %p with the parsed command as its identity", (text, command) => {
    expect(readLibreDBAgentRequest(text)).toEqual({ admitted: true, identity: JSON.stringify(command) });
  });

  test("spellings of one read are one identity, and two keys are two", () => {
    const identity = (text: string) => {
      const reading = readLibreDBAgentRequest(text);
      if (!reading.admitted) throw new Error(`expected ${text} to be admitted`);
      return reading.identity;
    };
    expect(identity("GET users:1")).toBe(identity('get "users:1"'));
    expect(identity("  get   users:1 ")).toBe(identity("get users:1"));
    expect(identity("get users:1")).not.toBe(identity("get users:2"));
  });

  test.each([
    ["put users:9 Mallory", "write-command"],
    ["DELETE users:1", "write-command"],
    ["'delete' users:1", "write-command"],
    ["get users:1\nget users:2", "lines"],
    ["get users:1\u2028put users:9 x", "lines"],
    ["# get users:1", "comment"],
    ['get "users:1', "unmatched-quote"],
    ["scan users:", "unknown-command"],
    ["get a b", "arguments"],
    ["range a", "arguments"],
    ['prefix ""', "arguments"],
    ["", "empty"],
  ])("refuses %p with the code %p", (text, code) => {
    expect(readLibreDBAgentRequest(text)).toEqual({ admitted: false, refusal: code });
  });
});
