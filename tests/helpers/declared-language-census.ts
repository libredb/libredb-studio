/**
 * The census of a statement language some engine declares as data: the declared request form, read by the one
 * engine-neutral admission, the SDK's (`admitDeclaredRequest` in
 * packages/provider-sdk/src/manifest/declared-request-form.ts), and the provider's own reader, which reads every
 * request before it sends anything, must answer every request of a corpus alike, admitted or refused with the same code
 * and the same sentence. The form is the agent's admission and the reader is the provider's, so a form that drifted
 * from its reader would tell the model one thing and the engine another; the census names every such request instead.
 *
 * `READER_ENROLLMENTS` names each language's reader and corpus by the language's name. A language enters it in the same
 * change that makes a committed declaration state the language's agent part, and the declared language admission test
 * (tests/unit/lib/agent/declared-language-admission.test.ts) holds the two sets equal, so no committed form goes
 * uncensused. A language a provider package's manifest states is censused in that package, against the package's own
 * reader, since core imports no package code.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { AgentRequestForm, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { admitDeclaredRequest, type DeclaredRequestRefusal } from "@libredb/provider-sdk/manifest";
import { readMqttAgentStatement } from "@/lib/db/providers/keyvalue/mqtt/agent-statement";
import { providerPackageDirectories } from "../../scripts/workspace-packages.mjs";

/** What a provider's reader answers for one request: admitted, or refused with a code and a sentence. */
export type ProviderReading =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** A provider's own reader of a request in its language. */
export type ProviderReader = (text: string) => ProviderReading;

/** A reader's answer that, for a request it admits, names the plan it reads, written as JSON. */
type PlannedReading =
  | { readonly ok: true; readonly plan: string }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** A language's reader, naming the plan of each request it admits, and the requests the census reads it over. */
export interface ReaderEnrollment {
  readonly reader: (text: string) => PlannedReading;
  readonly corpus: readonly string[];
}

/**
 * The requests MQTT's read request form is read over: the MQTT reader tests' own requests, and the cross product of
 * every read, every topic and every extra key, admitted and refused, each written twice, with its keys in order and
 * compact, and with its keys reversed and spaced, so a request is read in more than one spelling. The topics hold the
 * edges of the reader's topic rule: a control character it admits, NUL and a lone surrogate it refuses, a `$` root, the
 * two wildcards and their full-width look-alikes. Built in code, never read from a file.
 */
export function mqttreadCorpus(): readonly string[] {
  const corpus = new Set<string>([
    '{"read": "window"}',
    ' { "read" : "window" } ',
    '{"read": "topic", "topic": "plant/line1/temp"}',
    '{"topic": "/a b//c", "read": "topic"}',
    '{"read": "topic", "topic": "a\\uff0fb\\uff0b\\uff03"}',
    "",
    "   ",
    "  \n",
    "window",
    '["window"]',
    "null",
    "[]",
    "1",
    "not json",
    '{"read": "window"} {"read": "window"}',
    '{"read": "window", "read": "topic"}',
    '{"read": "topic", "topic": "a", "t\\u006fpic": "b"}',
    '{"read": "window", "filter": "#"}',
    '{"read": "topic", "topic": "a", "qos": 1}',
    '{"read": "topic", "topic": "a", "noLocal": false}',
    '{"read": "topic", "topic": "a", "retainHandling": 2}',
    '{"read": "topic", "topic": "a", "topicAlias": 1}',
    '{"read": "window", "will": {"topic": "a", "payload": "x"}}',
    '{"read": "publish", "topic": "a"}',
    '{"read": "subscribe", "topic": "a/#"}',
    '{"read": "payload", "topic": "a"}',
    '{"read": "Window"}',
    '{"read": 1}',
    '{"topic": "a"}',
    '{"read": "window", "topic": "a"}',
    '{"read": "topic"}',
    '{"read": "topic", "topic": "a\\u0000b"}',
    '{"read": "topic", "topic": "a\\ud800b"}',
    '{"read": "topic", "topic": "plant/\\u002b/temp"}',
    '{"read": "topic", "topic": "a#b"}',
    '{"read": "topic", "topic": "$share/g/plant/a"}',
    '{"read": "topic", "topic": "$SHARE/x"}',
    '{"read": "topic", "topic": "$SYS/#"}',
    JSON.stringify({ read: "topic", topic: `${"a".repeat(3999)}+` }),
    JSON.stringify({ read: "topic", topic: "\u{1F600}#\u{1F600}" }),
    JSON.stringify({ read: "topic", topic: "a$b+" }),
    "x".repeat(4097),
  ]);
  const absent = Symbol("absent");
  const reads = ["window", "topic", "publish", "", 1, null, ["window"], absent];
  const topics = [
    absent,
    "plant/line1/temp",
    "a",
    "",
    "$SYS/x",
    "$a+",
    "a$",
    "a+",
    "a/#",
    "#",
    "+",
    "a\u0000b",
    "a\ud800",
    "\udc00a",
    "a\u0001b",
    "a\u001fb",
    "a\u007fb",
    "a\u0085b",
    "\u{1F600}/plant",
    "\u{1F600}+",
    "\uff0f\uff0b\uff03",
    7,
    null,
    true,
    ["a"],
    { a: 1 },
    "a".repeat(4000),
  ];
  // Each extra is a list of members written after the read and the topic, as a key's JSON text and a value's.
  const extras: readonly (readonly [string, string])[][] = [
    [],
    [['"qos"', "1"]],
    [['"filter"', '"#"']],
    [['"read"', '"window"']],
    [['"t\\u006fpic"', '"b"']],
  ];
  for (const read of reads)
    for (const topic of topics)
      for (const extra of extras) {
        const members: (readonly [string, string])[] = [];
        if (read !== absent) members.push(['"read"', JSON.stringify(read)]);
        if (topic !== absent) members.push(['"topic"', JSON.stringify(topic)]);
        members.push(...extra);
        corpus.add(`{${members.map(([key, value]) => `${key}:${value}`).join(",")}}`);
        corpus.add(
          `{ ${[...members]
            .reverse()
            .map(([key, value]) => `${key} : ${value}`)
            .join(" , ")} }`,
        );
      }
  return [...corpus];
}

/** MQTT's reader in the census's terms: the plan it sends, written as JSON, or its refusal. */
function mqttReader(text: string): PlannedReading {
  const reading = readMqttAgentStatement(text);
  return reading.ok ? { ok: true, plan: JSON.stringify(reading.plan) } : reading;
}

/**
 * Each language a committed declaration states an agent part for, by name: its reader and its corpus. MQTT's mqttread
 * is the one today; kafkaread moved with its engine into packages/provider-kafka, whose own census
 * (packages/provider-kafka/tests/unit/agent-read-census.test.ts) reads its form against its reader, and mqttread's
 * enrolment moves the same way when MQTT moves into its package.
 */
export const READER_ENROLLMENTS: ReadonlyMap<string, ReaderEnrollment> = new Map([
  ["mqttread", { reader: mqttReader, corpus: mqttreadCorpus() }],
]);

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../..");
/** Where the committed engine declarations live, relative to a repository root. */
const DECLARATIONS = "src/lib/db/engine-declarations";
/** The manifest's file name at a provider package's root. */
const MANIFEST_FILE = "libredb-provider.json";

/** An engine's declared statement language data, and where it is stated. */
export interface ShippedStatementLanguage {
  readonly engine: string;
  /** A committed engine declaration, or a provider package's manifest. */
  readonly source: "declaration" | "package";
  /** The declarations' directory, or the provider package's directory, repository-relative. */
  readonly directory: string;
  readonly data: NonNullable<StatementLanguageData>;
}

/** The engines a JSON file states, each with its id and its statement language data, absent when the file omits it. */
type StatedEngine = { id: string; statementLanguageData?: StatementLanguageData };

/**
 * The statement language data every engine under `root` states, the null ones left out: every committed declaration
 * under `src/lib/db/engine-declarations/` in file name order, then every provider package
 * (`providerPackageDirectories`) in directory order, each engine of its `libredb-provider.json` in the manifest's
 * order. A language a package states is read the day the package lands, so the tests that read this hold it as they
 * hold a declaration's.
 *
 * @throws {Error} Naming the directory, for a provider package without its manifest; naming the file, for a manifest
 * whose `engines` is not an array; naming the file and the engine, for an engine that states no
 * `statementLanguageData` member, since an engine with no statement language states it as null.
 */
export function shippedStatementLanguages(root: string = REPOSITORY_ROOT): ShippedStatementLanguage[] {
  const declarations = readdirSync(path.join(root, DECLARATIONS))
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => ({
      source: "declaration" as const,
      directory: DECLARATIONS,
      file: `${DECLARATIONS}/${file}`,
      engines: [JSON.parse(readFileSync(path.join(root, DECLARATIONS, file), "utf8")) as StatedEngine],
    }));
  const packages = providerPackageDirectories(root).map((directory: string) => {
    const file = `${directory}/${MANIFEST_FILE}`;
    if (!existsSync(path.join(root, file))) {
      throw new Error(
        `The provider package ${directory} has no ${MANIFEST_FILE}: a provider package states its manifest at ${file}.`,
      );
    }
    const { engines } = JSON.parse(readFileSync(path.join(root, file), "utf8")) as { engines: unknown };
    if (!Array.isArray(engines)) throw new Error(`${file} has no engines array, so its engines cannot be read.`);
    return { source: "package" as const, directory, file, engines: engines as StatedEngine[] };
  });
  return [...declarations, ...packages].flatMap(({ source, directory, file, engines }) =>
    engines.flatMap(({ id, statementLanguageData: data }) => {
      if (data === undefined) {
        throw new Error(
          `${file} states no statementLanguageData for the engine ${id}: an engine states its statement language data, null when it has none.`,
        );
      }
      return data === null ? [] : [{ engine: id, source, directory, data }];
    }),
  );
}

/** The statement language data of {@link shippedStatementLanguages}, in its order. */
export function shippedLanguageData(root: string = REPOSITORY_ROOT): NonNullable<StatementLanguageData>[] {
  return shippedStatementLanguages(root).map(({ data }) => data);
}

/** One answer in words: admitted, or the code and the sentence it was refused with. */
function described(answer: DeclaredRequestRefusal | null): string {
  return answer === null ? "admitted" : `refused ${answer.code} ${JSON.stringify(answer.message)}`;
}

/**
 * One line for each request of `corpus` that the declared form of `language` and `reader` answer differently, naming
 * the language, the request as a JSON string and both answers; empty where they agree on every request. A request
 * longer than the form's bound is passed over: that refusal is the agent's own, which the reader never meets.
 */
export function censusDisagreements(
  language: string,
  form: AgentRequestForm,
  reader: ProviderReader,
  corpus: Iterable<string>,
): string[] {
  const lines: string[] = [];
  for (const text of corpus) {
    if (text.length > form.maxCharacters) continue;
    const declared = admitDeclaredRequest(form, text);
    const reading = reader(text);
    const read = reading.ok ? null : { code: reading.code, message: reading.message };
    if (described(declared) !== described(read)) {
      lines.push(
        `${language}: ${JSON.stringify(text)} is ${described(declared)} by the declared form and ${described(read)} by the provider's reader`,
      );
    }
  }
  return lines;
}
