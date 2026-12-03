/**
 * The requests netconfrpc's reader is checked over: the seeds, every request the legacy suites sent an agent read or
 * its admission (tests/unit/db/netconf and the 2.8.7 agent boundary capture at the base of the port, afbd39ad6, and
 * this package's own agent statement, agent read and boundary tests), admitted and refused, one per rule of the reader,
 * the six malformed percent escapes a list key can hold, and the tokens a request is built from, which the SDK's corpus
 * generator pumps and joins (`requestReaderCorpus`). legacy-admission.json holds the legacy admission's verdict over
 * the same corpus, built with the same options.
 *
 * Every character outside printable ASCII is written as an escape, so no invisible character is held literally.
 */
import type { RequestReaderCorpusOptions } from "@libredb/provider-sdk/testing";

const READ = (path: string, fields: Record<string, unknown> = {}): string =>
  JSON.stringify({ datastore: "running", path, ...fields });

const READER_SEEDS: readonly string[] = Object.freeze([
  // Admitted: each datastore, a limit, a key with an escaped "/", and a schema request.
  '{"datastore": "running", "path": "ietf-interfaces:interfaces"}',
  '{"datastore":"running","path":"ietf-interfaces:interfaces"}',
  '{"datastore": "running", "path": "ietf-interfaces:interfaces", "limit": 100}',
  '{"datastore": "operational", "path": "ietf-interfaces:interfaces"}',
  '{"datastore":"operational","path":"ietf-interfaces:interfaces/interface=ge-0%2F0%2F0"}',
  '{"datastore": "running", "path": "ietf-interfaces:interfaces/interface=ge-0%2F0%2F1"}',
  '{"datastore": "candidate", "path": "m:n", "limit": 7}',
  '{"datastore": "startup", "path": "m:n", "limit": 7}',
  '{"datastore": "intended", "path": "m:n", "limit": 7}',
  '{"limit": 7, "path": "m:n", "datastore": "operational"}',
  '{"datastore": "running", "path": "ex-if:interfaces", "limit": 3}',
  '{"datastore": "running", "path": "ex-if:interfaces/absent:interface"}',
  '{"datastore": "running", "path": "ex-if:interfaces/interface=ge-0/secret"}',
  '{"datastore": "running", "path": "ex-if:users/user=guess"}',
  '{"datastore": "running", "path": "absent:x"}',
  '{"datastore": "operational", "path": "ex-if:interfaces/interface=ge-9/missing"}',
  '{"datastore": "operational", "path": "ietf-netconf-server:netconf-server/listen/endpoints/endpoint/ssh/ssh-server-parameters/server-identity"}',
  '{"datastore": "running", "path": "ietf-netconf-server:netconf-server/listen/endpoints/endpoint/ssh/ssh-server-parameters/client-authentication/users/user=ro-pass/password/hashed-password"}',
  READ("m:a/l=a,b,c"),
  READ("m:a/l=%E2%82%AC"),
  READ("m:a/l=%F0%9F%98%80"),
  READ("m:a/l="),
  READ("m:a/l=\ud800"),
  READ("m:a/l=caf\u00e9"),
  '{"schema": "ietf-interfaces"}',
  '{"schema": "ex-if"}',
  '{"schema": "absent"}',
  // Refused, one or more per rule of the reader.
  "not json",
  "get-config running",
  '{"datastore": "running"',
  "[1]",
  "null",
  '"x"',
  "{}",
  '{"operation": "edit-config"}',
  '{"rpc": "<edit-config/>"}',
  '{"schema": 1}',
  '{"schema": "a", "datastore": "running"}',
  '{"datastore": "running", "path": "m:n", "filter": "<x/>"}',
  '{"datastore": "running", "path": "m:n", "operation": "edit-config", "with-defaults": "report-all"}',
  '{"datastore": "running", "path": "ietf-interfaces:interfaces", "operation": "edit-config"}',
  '{"path": "m:n"}',
  '{"datastore": "", "path": "m:n"}',
  '{"datastore": 1, "path": "m:n"}',
  '{"datastore": "running"}',
  '{"datastore": "running", "path": ""}',
  '{"datastore": "running", "path": "/"}',
  '{"datastore": "running", "path": "m:n", "limit": 0}',
  '{"datastore": "running", "path": "m:n", "limit": 1.5}',
  '{"datastore": "running", "path": "m:n", "limit": "5"}',
  '{"datastore": "running", "path": "m:n", "limit": null}',
  '{"datastore": "secrets", "path": "m:n"}',
  '{"datastore": "running", "path": "interfaces"}',
  '{"datastore": "running", "path": "m:a b"}',
  '{"datastore":"running","path":"ietf<x:interfaces"}',
  '{"datastore":"running","path":":interfaces"}',
  '{"datastore": "running", "path": "m:n><edit-config"}',
  '{"schema": "a><b"}',
  READ("m:n=a]]>]]>b"),
  '{"datastore": "running", "path": "ietf-keystore:keystore"}',
  '{"datastore": "operational", "path": "ietf-interfaces:interfaces/ietf-netconf-acm:nacm"}',
  '{"schema": "ietf-keystore"}',
  '{"schema": "ietf-netconf-acm"}',
  // A list key holding a malformed percent escape.
  READ("m:a/l=%"),
  READ("m:a/l=%2"),
  READ("m:a/l=%ZZ"),
  READ("m:a/l=%E0%A4%A"),
  READ("m:a/l=%C0"),
  READ("m:a/l=%FF"),
  // A key written twice, which the legacy reader read as its last value and the form refuses.
  '{"datastore": "running", "datastore": "running", "path": "m:n"}',
  '{"schema": "ietf-interfaces", "schema": "ietf-keystore"}',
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
  '"datastore"',
  '"path"',
  '"limit"',
  '"schema"',
  '"running"',
  '"operational"',
  '"secrets"',
  '"ietf-interfaces:interfaces"',
  '"m:a/l=%ZZ"',
  '"m:a/l=ge-0%2F0%2F0"',
  '"m:n=a]]>]]>b"',
  '"ietf-keystore"',
  '"ietf-netconf-acm:nacm"',
  '"/"',
  "/",
  "=",
  "%",
  "%2F",
  "null",
  "true",
  "0",
  "1",
  "100",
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
