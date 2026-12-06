/**
 * The requests opcuaread's reader is checked over: the seeds, every request the legacy suites sent an agent read
 * (Studio's tests/unit/db/opcua/agent-statement.test.ts, agent-provider.test.ts, tests/unit/lib/agent/opcuaread-language
 * test and tests/integration/mcp/run-opcua-read test at the parent of the move), admitted and refused, one request for
 * each rule of the grammar, and the tokens a request is built from, which the SDK's corpus generator pumps and joins
 * (`requestReaderCorpus`). legacy-admission.json holds the legacy admission's verdict over the same corpus, built with
 * the same options.
 */
import type { RequestReaderCorpusOptions } from "@libredb/provider-sdk/testing";

const READER_SEEDS: readonly string[] = Object.freeze([
  '{"read": ["ns=3;s=SlowUInt1"]}',
  '{"read": ["ns=3;s=SlowUInt1", "ns=0;i=2256", "i=2258"]}',
  '{"read": ["i=2256", "ns=3;s=SlowUInt1"]}',
  '{"read": ["ns=6;s=Analog", "nsu=http://microsoft.com/Opc/OpcPlc/;s=SlowUInt1"]}',
  '{"read": ["nsu=urn:plant;s=x", "nsu=urn:plant;b=AR"]}',
  '{"read": ["i=12637"]}',
  '{ "read" : [ "ns=3;s=SlowUInt1" ] }',
  '{"history": "ns=3;s=HistorianInt32"}',
  '{"history": "ns=3;s=HistorianInt32", "limit": 50}',
  '{"limit": 50, "history": "ns=3;s=HistorianInt32"}',
  '{"history": "ns=3;s=HistorianInt32", "start": "2026-10-31T00:00:00Z", "end": "2026-10-31T01:00:00Z", "limit": 3}',
  '{"history": "ns=0;i=16192"}',
  '{"browse": "i=85"}',
  '{"browse": "ns=0;i=85"}',
  '{"browse":"nsu=http://opcfoundation.org/UA/;i=2253"}',
  '{"browse": "ns=3;s=Telemetry"}',
  '{"browse": "i=12642"}',
  "not json",
  "[]",
  "{}",
  "null",
  '{"read": ["i=85"], "history": "i=85"}',
  '{"read": ["x"], "write": 1}',
  '{"read": []}',
  '{"read": [5]}',
  '{"read": ["PlantFloor"]}',
  '{"read": ["ns=3;s=x"], "indexRange": "0:1"}',
  '{"read": ["ns=3;s=x"], "dataEncoding": "Default XML"}',
  '{"write": "ns=3;s=SlowUInt1", "value": 1}',
  '{"call": "i=11492"}',
  '{"history": "ns=3;s=x", "attributeId": 13}',
  '{"history": "PlantFloor"}',
  '{"history": "ns=3;s=x", "start": "yesterday"}',
  '{"history": "ns=3;s=x", "start": 5}',
  '{"history": "ns=3;s=x", "start": "2026-10-31T01:00:00Z", "end": "2026-10-31T00:00:00Z"}',
  '{"history": "ns=3;s=x", "limit": 0}',
  '{"history": "ns=3;s=x", "limit": 10001}',
  '{"history": "ns=2;b=A"}',
  '{"browse": "i=85", "read": ["i=85"]}',
  '{"browse": "i=85", "direction": "inverse"}',
  '{"browse": ["i=85"]}',
  '{"browse": "Objects"}',
  '{"browse": "nsu=urn:plant;ns=2;i=5"}',
  '{"read": ["ns=2;b=A=Q="]}',
]);

/** The tokens a request is built from: the keys, node ids in each spelling, the JSON punctuation and odd values. */
const READER_TOKENS: readonly string[] = Object.freeze([
  "{",
  "}",
  "[",
  "]",
  ",",
  ":",
  '"',
  " ",
  "\n",
  '"read"',
  '"history"',
  '"browse"',
  '"start"',
  '"end"',
  '"limit"',
  '"write"',
  '"ns=3;s=SlowUInt1"',
  '"i=85"',
  '"ns=0;i=2256"',
  '"nsu=urn:plant;s=Line1"',
  '"nsu=urn:plant;b=AR"',
  '"g=09087e75-8e5e-499b-954f-f2a9603db28a"',
  '"ns=2;b=A=Q="',
  '"2026-10-31T00:00:00Z"',
  "0",
  "5",
  "10001",
  "-1",
  "1.5",
  "null",
  "true",
  '"\\u0000"',
]);

/** The corpus options, at the request form's bound and the SDK generator's default seed. */
export const READER_CORPUS: RequestReaderCorpusOptions = Object.freeze({
  seeds: READER_SEEDS,
  tokens: READER_TOKENS,
  maxCharacters: 4096,
  seed: 1,
});
