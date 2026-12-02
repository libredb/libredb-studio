/**
 * The requests rabbitread's reader is checked over: the seeds, every read request the legacy suites sent an agent or
 * MCP read (tests/unit/db/rabbitmq, tests/integration/mcp/run-rabbitmq-read.test.ts and the boundary captures at the
 * base of the capability port, 8997d948a, and this package's own agent statement, request and boundary tests), admitted
 * and refused, each `from` form and the names at the 255-byte bound, and the tokens a request is built from, which the
 * SDK's corpus generator pumps and joins (`requestReaderCorpus`). legacy-admission.json holds the legacy admission's
 * verdict over the same corpus, built with the same options.
 *
 * Every character outside printable ASCII is written as an escape, so no invisible character is held literally.
 */
import type { RequestReaderCorpusOptions } from "@libredb/provider-sdk/testing";

/** A name of `bytes` UTF-8 bytes: two-byte characters and, for an odd count, one ASCII letter. */
const nameOfBytes = (bytes: number): string => "é".repeat(Math.floor(bytes / 2)) + "a".repeat(bytes % 2);

const READ = (fields: Record<string, unknown>): string => JSON.stringify({ vhost: "/", stream: "orders", ...fields });

const READER_SEEDS: readonly string[] = Object.freeze([
  // Admitted, each start form and each limit form.
  '{"vhost": "/", "stream": "orders"}',
  '{"vhost": "billing", "stream": "audit", "from": "first", "limit": 3}',
  '{"vhost": "/", "stream": "orders", "from": "first", "limit": 50}',
  '{"vhost": "/", "stream": "orders", "from": "last", "limit": 50}',
  '{"vhost": "/", "stream": "drop-table", "from": "last"}',
  '{"vhost": "/", "stream": "orders", "from": {"offset": 7}, "limit": 1}',
  '{"vhost": "/", "stream": "orders", "from": {"age": "5m"}}',
  '{"vhost": "/", "stream": "orders", "from": {"timestamp": "2026-10-01T00:00:00Z"}}',
  '{"vhost":"/","stream":"st-agent","from":"first","limit":10}',
  '{"vhost":"/","stream":"st-agent","from":{"offset":3},"limit":1}',
  '{"vhost":"/","stream":"q-classic","from":"first","limit":1}',
  '{"vhost":"/","stream":"st-swap-quorum","from":"first","limit":1}',
  READ({ from: "next" }),
  READ({ from: { offset: 5 } }),
  READ({ from: { offset: "5" } }),
  READ({ from: { offset: "9223372036854775807" } }),
  READ({ from: { timestamp: "2026-09-23T03:00:00+03:00" } }),
  READ({ from: { timestamp: "2026-09-23T00:00:00.123Z" } }),
  READ({ from: { age: "2Y" } }),
  READ({ limit: 500 }),
  READ({ limit: 5.0 }),
  '{"limit": 1e2, "from": "first", "stream": "orders", "vhost": "/"}',
  JSON.stringify({ vhost: nameOfBytes(255), stream: "orders" }),
  JSON.stringify({ vhost: "/", stream: nameOfBytes(255) }),
  JSON.stringify({ vhost: "/", stream: "\u{1f600}".repeat(63) + "abc" }),
  // Refused by the form: not an object, a repeated or unknown key, a name or a limit.
  "basic.get orders",
  "queue.purge st-mcp",
  '[{"vhost": "/", "stream": "orders"}]',
  "null",
  '"orders"',
  '{"vhost": "/", "stream": "orders", "vhost": "billing"}',
  '{"vhost":"/","vhost":"a","stream":"s"}',
  '{"vhost":"/","stream":"s","from":{"offset":"1","offset":"2"}}',
  '{"vhost":"/","stream":"s","limit":[{"a":1},{"a":2}]}',
  '{"vhost":"/","stream":"s","limit":[{"a":1},{"a":2,"a":3}]}',
  '{"vhost":"/","stream":"s","st\\u0072eam":"t"}',
  '{"vhost":"\\"vhost\\":","stream":"s"}',
  '{"vhost": "/", "stream": "orders", "filter": {"routing_key": "a"}}',
  '{"vhost": "/", "stream": "orders", "headers": {}}',
  '{"vhost": "/", "stream": "orders", "ack": true}',
  '{"vhost": "/", "stream": "orders", "__proto__": {"limit": 1}}',
  JSON.stringify({ vhost: "/", stream: "orders", filter: { a: "b" } }),
  '{"vhost": "/"}',
  '{"vhost"',
  '{"vhost": "/", "stream": "."}',
  '{"vhost": "..", "stream": "orders"}',
  '{"vhost": "only", "stream": "", "from": "first", "limit": 50}',
  '{"vhost": "", "stream": "", "from": "last", "limit": 50}',
  '{"vhost":"/","stream":"\\ud800"}',
  '{"vhost":"\\udc00x","stream":"orders"}',
  '{"vhost":"/","stream":"a\\u0000b"}',
  '{"vhost": 1, "stream": "orders"}',
  JSON.stringify({ vhost: "/", stream: "o".repeat(256) }),
  '{"vhost": "/", "stream": "orders", "limit": 0}',
  READ({ limit: 501 }),
  READ({ limit: null }),
  READ({ limit: "50" }),
  READ({ limit: 1.5 }),
  READ({ limit: -0 }),
  // Refused by the reader: a start of none of its forms, an offset, a timestamp, or a name past 255 bytes.
  '{"vhost": "/", "stream": "orders", "from": "everything"}',
  READ({ from: null }),
  READ({ from: { offset: 1, age: "5m" } }),
  READ({ from: { age: "0m" } }),
  READ({ from: { offset: -1 } }),
  READ({ from: { offset: 1.5 } }),
  READ({ from: { offset: "9223372036854775808" } }),
  READ({ from: { offset: 9007199254740992 } }),
  READ({ from: { timestamp: "2026-09-23T03:00:00" } }),
  READ({ from: { timestamp: "2026-02-30T00:00:00Z" } }),
  READ({ from: { timestamp: "1969-12-31T23:59:59Z" } }),
  JSON.stringify({ vhost: nameOfBytes(256), stream: "orders" }),
  JSON.stringify({ vhost: "/", stream: nameOfBytes(256) }),
  JSON.stringify({ vhost: "/", stream: "\u{1f600}".repeat(64) }),
  // Two rules broken at once: the form's limit check runs before the reader's start and byte rules (A4).
  READ({ from: "everything", limit: 0 }),
  JSON.stringify({ vhost: "/", stream: nameOfBytes(256), limit: 501 }),
  "   ",
]);

const READER_TOKENS: readonly string[] = Object.freeze([
  "{",
  "}",
  "[",
  "]",
  ":",
  ",",
  '"',
  '"vhost"',
  '"stream"',
  '"from"',
  '"limit"',
  '"offset"',
  '"timestamp"',
  '"age"',
  '"/"',
  '"orders"',
  '"first"',
  '"last"',
  '"next"',
  '"5m"',
  '"2026-09-23T03:00:00+03:00"',
  '"9223372036854775807"',
  '"."',
  '".."',
  "null",
  "true",
  "0",
  "1",
  "50",
  "500",
  "501",
  "-1",
  "1.5",
  "\\u0000",
  "\\ud800",
  " ",
]);

/** The corpus options, at the request form's bound and the SDK generator's default seed. */
export const READER_CORPUS: RequestReaderCorpusOptions = Object.freeze({
  seeds: READER_SEEDS,
  tokens: READER_TOKENS,
  maxCharacters: 4096,
  seed: 1,
});
