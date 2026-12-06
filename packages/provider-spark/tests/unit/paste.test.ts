/**
 * Apache Spark's paste reader, `pasteReader` in src/paste.ts, which Studio calls on its server for a pasted `sc://`
 * address or `jdbc:sc://` text, trimmed and with its scheme lower-cased. The cases are the legacy reader's suite
 * (tests/unit/db/spark/sc-uri.test.ts and the sc:// cases of tests/unit/lib/connection-string-parser.test.ts, at
 * fd6431523), each restated as the paste reading the reader answers: a field the legacy reader set is a field of the
 * reading, its notice the reading's notice, and a refusal a refusal whose `discardPaste` is the legacy one. A text the
 * legacy suite wrote with no scheme, or with an upper-case one, is no text Studio hands the reader: the claims leave
 * out the first, and Studio lower-cases the scheme of the second, as the cases here write it.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type PasteReading } from "@libredb/provider-sdk/calls";
import { validateHost, validatePort } from "@libredb/provider-sdk/net";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { pasteReader } from "../../src/paste";

type Read = Extract<PasteReading, { outcome: "read" }>;

/** The reader's refusals, written out as the legacy suite held them. */
const SENTENCES = Object.freeze({
  pathNotEmpty: "A Spark Connect address has no path: remove everything between the host and the first ;.",
  userInfo: "Host takes no user name or password inside the address: put the token in Token.",
  databricks:
    "This is a Databricks Connect address. Studio's Apache Spark connection reaches open-source Spark Connect servers; Databricks is not supported in this version.",
  jdbcPrefix: "Paste the sc:// address itself, without jdbc:.",
  host: "The address names no valid host: expected a host name, an IPv4 address or an IPv6 address in brackets.",
  port: "The address names no valid port: expected an integer from 1 to 65535.",
  tokenEscape: "The token in the address is not valid percent-encoding: write a % sign inside the token as %25.",
});

/** The not-applied notice's tail, what the connection takes from an address. */
const TAKES =
  "Studio's Apache Spark connection takes the host, the port, token and use_ssl from an sc:// address: it sends one fixed user id, opens a Spark session per request and sets its own message size limit.";

/** A host of 253 characters, the longest the host rules take, in labels short enough that only its length counts. */
const HOST_253 = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
/** One character longer, so the length check alone refuses it. */
const HOST_254 = `${HOST_253}d`;

/** The reading of `text`, which every address the reader takes is. */
function read(text: string): Read {
  const reading = pasteReader(text);
  if (reading.outcome !== "read") throw new Error(`${text} was answered ${reading.outcome}`);
  return reading;
}

const fields = (text: string) => read(text).fields;

const refusal = (sentence: string, discardPaste = false): PasteReading => ({
  outcome: "refused",
  sentence,
  discardPaste,
});

/** The SDK's refusal callback for its host and port rules, an Error naming the sentence. */
const refuse = (sentence: string) => new Error(sentence);

/**
 * Every refusal after the Databricks one, by sentence. A text that holds a token parameter (token=, in any case, with
 * or without a value) or a user part (an @ before the first ;) may hold a secret, so the dialog clears the box; a text
 * that holds neither stays in the box to be corrected.
 */
const CLEARS_THE_BOX: ReadonlyArray<readonly [string, string]> = [
  ["jdbc:sc://h:15002;token=s3cret", SENTENCES.jdbcPrefix],
  ["jdbc:sc://h;TOKEN=", SENTENCES.jdbcPrefix],
  ["jdbc:sc://alice:s3cret@h:15002", SENTENCES.jdbcPrefix],
  ["sc://alice:s3cret@h:15002", SENTENCES.userInfo],
  ["sc://alice@h;use_ssl=true", SENTENCES.userInfo],
  ["sc://@h", SENTENCES.userInfo],
  ["sc://h:15002/db;token=s3cret", SENTENCES.pathNotEmpty],
  ["sc://h/?token=s3cret", SENTENCES.pathNotEmpty],
  ["sc://h//;Token=", SENTENCES.pathNotEmpty],
  ["sc://;token=s3cret", SENTENCES.host],
  ["sc://bad_host-:1;TOKEN=s3cret", SENTENCES.host],
  ["sc://h:0;token=s3cret", SENTENCES.port],
  ["sc://h:port;Token=", SENTENCES.port],
  ["sc://h;token=s3cret%zz", SENTENCES.tokenEscape],
];

/** The edges of the rule: a parameter other than token, an @ inside a parameter, and a bare token with no =. */
const KEEPS_THE_BOX: ReadonlyArray<readonly [string, string]> = [
  ["jdbc:sc://h;use_ssl=true;user_id=alice@example.com", SENTENCES.jdbcPrefix],
  ["sc://h//;use_ssl=true", SENTENCES.pathNotEmpty],
  ["sc://bad_host-:1;user_id=alice@example.com", SENTENCES.host],
  ["sc://h:0;user_id=alice@example.com", SENTENCES.port],
  ["sc://h:65536;token", SENTENCES.port],
];

/** Every address the reader takes, for the Host rule below. */
const ACCEPTED = [
  "sc://Spark.Example.Internal:15003",
  "sc://localhost/",
  "sc://10.0.0.7;",
  "sc://h:1/;use_ssl=true;token=abc",
  "sc://spark_connect:15002",
  "sc://xn--bcher-kva.example:65535",
  "sc://h:08080",
  "sc://[::1]:15002",
  "sc://[FD00::7]",
  "sc://[::ffff:127.0.0.1]:15002",
  `sc://${HOST_253}`,
];

describe("Apache Spark's paste reader", () => {
  test("the paste reads sc:// with its parameters, never puts the token in Host, and refuses the six spellings, clearing the box after a token, Databricks or user part refusal", () => {
    const token = `T${crypto.randomUUID()}`;
    expect(read(`sc://spark.example.internal:15003/;use_ssl=true;token=${token};user_id=x`)).toEqual({
      outcome: "read",
      fields: { host: "spark.example.internal", port: "15003", password: token, sslMode: "verify-system" },
      notices: [`Not applied: user_id. ${TAKES}`],
      cautions: [],
    });
    // Spark's grammar lets the slash go, and the host still ends at the first ;, so the token never reaches Host,
    // for every address of this suite that carries one in any spelling.
    const corpus = [
      `sc://h;token=${token}`,
      `sc://h;use_ssl=false;token=${token}`,
      `sc://localhost;token=${token}`,
      `sc://h:1;token=${token};use_ssl=true`,
      `sc://[::1];token=${token}`,
      `sc://h/;Token=${token};token=${token}`,
      `sc://h;user_id=${token};token=${token}`,
      ...ACCEPTED.map((address) => `${address.replace(/;$/, "")};token=${token}`),
      ...CLEARS_THE_BOX.map(([text]) => text.replace("s3cret", token)),
      ...KEEPS_THE_BOX.map(([text]) => text),
    ];
    for (const text of corpus) {
      const reading = pasteReader(text);
      const host = reading.outcome === "read" ? (reading.fields.host ?? "") : "";
      expect({ text, tokenInHost: host.includes(token) || host.includes(";") }).toEqual({ text, tokenInHost: false });
      if (reading.outcome === "refused") expect(reading.sentence).not.toContain(token);
    }
    expect(pasteReader("sc://adb-1.azuredatabricks.net:443/;token=dapi1;x-databricks-cluster-id=0101")).toEqual(
      refusal(SENTENCES.databricks, true),
    );
    expect(pasteReader("jdbc:sc://h:15002")).toEqual(refusal(SENTENCES.jdbcPrefix));
    expect(pasteReader("sc://h:15002/db")).toEqual(refusal(SENTENCES.pathNotEmpty));
    expect(pasteReader("sc://alice@h")).toEqual(refusal(SENTENCES.userInfo, true));
    expect(pasteReader("sc://")).toEqual(refusal(SENTENCES.host));
    expect(pasteReader(`sc://h;token=${token}%zz`)).toEqual(refusal(SENTENCES.tokenEscape, true));
  });

  test("the paste claims sc:// and jdbc:sc://, and the formats name sc://", () => {
    expect(manifestJson.engines[0]?.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["sc://"],
      claims: ["sc://", "jdbc:sc://"],
    });
  });

  test("every reading holds to the SDK's paste reading form", () => {
    for (const text of ["sc://h:1/;use_ssl=true;token=abc;flag", "sc://alice@h", "jdbc:sc://h", "other://h"]) {
      expect(checkFunctionAnswer("/connection/connectionString/paste/reader", pasteReader(text), [text])).toEqual({
        kind: "read",
        answer: pasteReader(text),
      });
    }
  });

  test("a text that starts with neither claimed scheme is not read", () => {
    expect(pasteReader("h:15002")).toEqual({ outcome: "unclaimed" });
  });

  test("reads the host and the port, 15002 when absent, a bare / after the host accepted", () => {
    expect(fields("sc://Spark.Example.Internal:15003")).toEqual({
      host: "spark.example.internal",
      port: "15003",
      sslMode: "disable",
    });
    expect(fields("  sc://localhost/  ")).toEqual({ host: "localhost", port: "15002", sslMode: "disable" });
    expect(fields("sc://10.0.0.7;")).toMatchObject({ host: "10.0.0.7", port: "15002" });
  });

  test("keeps a bracketed IPv6 literal with its brackets", () => {
    expect(fields("sc://[::1]:15002")).toMatchObject({ host: "[::1]", port: "15002" });
    expect(fields("sc://[FD00::7]")).toMatchObject({ host: "[fd00::7]", port: "15002" });
  });

  test("token fills Token; use_ssl=true turns TLS on and use_ssl=false leaves it to the token rule", () => {
    expect(fields("sc://h:1/;use_ssl=true;token=abc")).toEqual({
      host: "h",
      port: "1",
      password: "abc",
      sslMode: "verify-system",
    });
    // Spark's 4.2.0 Python and Scala clients use TLS whenever a token is set and the host is not literally localhost.
    expect(fields("sc://h;use_ssl=false;token=abc")).toEqual({
      host: "h",
      port: "15002",
      password: "abc",
      sslMode: "verify-system",
    });
    expect(fields("sc://localhost;use_ssl=false;token=abc").sslMode).toBe("disable");
    expect(fields("sc://h;use_ssl=false")).toEqual({ host: "h", port: "15002", sslMode: "disable" });
    expect(fields("sc://localhost;use_ssl=true").sslMode).toBe("verify-system");
  });

  test("reads use_ssl=true and use_ssl=false in any case, as Spark's clients do", () => {
    expect(fields("sc://h;use_ssl=TRUE")).toEqual({ host: "h", port: "15002", sslMode: "verify-system" });
    expect(fields("sc://localhost;use_ssl=True;token=a")).toEqual({
      host: "localhost",
      port: "15002",
      password: "a",
      sslMode: "verify-system",
    });
    expect(fields("sc://h;use_ssl=FALSE")).toEqual({ host: "h", port: "15002", sslMode: "disable" });
  });

  test("percent-decodes the token, as Spark's clients do, and keeps its case", () => {
    expect(fields("sc://h;token=a%2Bb%2Fc%3D%3D")).toEqual({
      host: "h",
      port: "15002",
      password: "a+b/c==",
      sslMode: "verify-system",
    });
    expect(fields("sc://h;token=a+b").password).toBe("a+b");
    // An upper-case SC:// reaches the reader with its scheme lower-cased and the token as typed.
    expect(fields("sc://spark.example.internal:15003/;use_ssl=true;token=AbC")).toEqual({
      host: "spark.example.internal",
      port: "15003",
      password: "AbC",
      sslMode: "verify-system",
    });
  });

  test("refuses a token whose percent escape does not decode, clearing the box, filling nothing and never repeating it", () => {
    for (const text of ["sc://h;token=s3cret%zz", "sc://h;token=s3cret%", "sc://h;use_ssl=true;token=s3cret%FF"]) {
      const reading = pasteReader(text);
      expect(reading).toEqual(refusal(SENTENCES.tokenEscape, true));
      expect(JSON.stringify(reading)).not.toContain("s3cret");
    }
  });

  test("a token without use_ssl means TLS, unless the host is literally localhost, as Spark's clients do", () => {
    expect(fields("sc://h;token=abc").sslMode).toBe("verify-system");
    expect(fields("sc://localhost;token=abc").sslMode).toBe("disable");
    expect(fields("sc://127.0.0.1;token=abc").sslMode).toBe("verify-system");
    expect(fields("sc://h;token=").password).toBeUndefined();
    expect(fields("sc://h;token=").sslMode).toBe("disable");
  });

  test("names Spark's own parameters it does not apply, and only counts the others", () => {
    const reading = read(
      "sc://h;user_id=x;user_agent=y;session_id=z;grpc_max_message_size=1;user_id=again;use_ssl=yes;Token=s3cret;flag",
    );
    expect(reading.notices).toEqual([
      `Not applied: user_id, user_agent, session_id, grpc_max_message_size, use_ssl and 2 other parameters. ${TAKES}`,
    ]);
    expect(JSON.stringify(reading)).not.toContain("s3cret");
    expect(JSON.stringify(reading.notices)).not.toContain("Token");
    expect(read("sc://h;mystery=1").notices).toEqual([`Not applied: 1 parameter. ${TAKES}`]);
    expect(read("sc://h;token=a").notices).toEqual([]);
  });

  test("refuses a Databricks Connect address and clears the box, whatever else it holds", () => {
    expect(pasteReader("sc://adb-1.azuredatabricks.net:443/;token=dapi1;x-databricks-cluster-id=0101")).toEqual(
      refusal(SENTENCES.databricks, true),
    );
    expect(pasteReader("sc://u:p@h/path;x-databricks-cluster-id=1")).toEqual(refusal(SENTENCES.databricks, true));
  });

  test("refuses the JDBC form, a path, a bad host and a bad port, filling nothing", () => {
    expect(pasteReader("jdbc:sc://h:15002")).toEqual(refusal(SENTENCES.jdbcPrefix));
    expect(pasteReader("sc://h:15002/db")).toEqual(refusal(SENTENCES.pathNotEmpty));
    expect(pasteReader("sc://h//")).toEqual(refusal(SENTENCES.pathNotEmpty));
    for (const text of [
      "sc://",
      "sc://bad_host-:1",
      "sc://h:1:2",
      "sc://[::1",
      "sc://[::1]x",
      "sc://[fe80::1%eth0]",
      "sc://h.123",
      `sc://${"a".repeat(254)}`,
    ]) {
      expect({ text, reading: pasteReader(text) }).toEqual({ text, reading: refusal(SENTENCES.host) });
    }
    for (const text of ["sc://h:0", "sc://h:65536", "sc://h:port"]) {
      expect({ text, reading: pasteReader(text) }).toEqual({ text, reading: refusal(SENTENCES.port) });
    }
  });

  test.each(CLEARS_THE_BOX)("%s holds a token or a user part: refused, and the box cleared", (text, sentence) => {
    expect(pasteReader(text)).toEqual(refusal(sentence, true));
  });

  test.each(KEEPS_THE_BOX)("%s holds neither a token nor a user part: refused, and the box kept", (text, sentence) => {
    expect(pasteReader(text)).toEqual(refusal(sentence));
  });

  test("no refusal repeats the text it refuses", () => {
    for (const sentence of Object.values(SENTENCES)) {
      expect(sentence).not.toContain("alice");
      expect(sentence).not.toContain("dapi1");
    }
  });
});

/**
 * The reader holds a copy of the SDK's host and port rules, so it stays pure. These tests keep the copy from drifting:
 * everything the reader returns passes the SDK's validators unchanged, and everything they refuse the reader refuses.
 */
describe("the paste reader against the SDK's validateHost and validatePort", () => {
  test.each(ACCEPTED)("%s returns a host and port the provider accepts unchanged", (text) => {
    const { host, port } = fields(text);
    expect(validateHost(host, refuse)).toBe(host as string);
    expect(String(validatePort(port, refuse))).toBe(port as string);
  });

  const REFUSED_BY_VALIDATE_HOST = [
    "[fe80::1%eth0]",
    // Written in IPv6 characters and still no IPv6 address: URL.canParse refuses these, not the character check.
    "[1:2]",
    "[1.2.3.4]",
    "127.1",
    "0x7f",
    "a.0x10",
    "1.2.3.4.5",
    "bücher.example",
    "１２７.0.0.1",
    "-a.example",
    "a..b",
    `${"a".repeat(64)}.example`,
    `${"a.".repeat(127)}a`,
    HOST_254,
    "under score.example",
  ];

  test.each(REFUSED_BY_VALIDATE_HOST)("%s is refused by validateHost and by the reader", (host) => {
    expect(() => validateHost(host, refuse)).toThrow();
    expect(pasteReader(`sc://${host}:1`)).toEqual(refusal(SENTENCES.host));
  });

  test.each(["0", "65536", "000001", "1.5"])("port %s is refused by validatePort and by the reader", (port) => {
    expect(() => validatePort(port, refuse)).toThrow();
    expect(pasteReader(`sc://h:${port}`)).toEqual(refusal(SENTENCES.port));
  });

  test("a trailing dot, which validateHost accepts, is refused by the reader on purpose", () => {
    expect(validateHost("h.example.", refuse)).toBe("h.example.");
    expect(pasteReader("sc://h.example.:1")).toEqual(refusal(SENTENCES.host));
  });
});
