/**
 * Snowflake's paste reader, `pasteReader` in src/paste.ts, which Studio calls on its server for a pasted
 * `jdbc:snowflake://`, `snowflake://` or `https://` text, trimmed and with its scheme lower-cased. The cases are the
 * legacy reader's suite (tests/unit/lib/connection-string-parser.test.ts, "parseConnectionString: Snowflake URLs,
 * decomposed into fields and never kept", and its case-insensitive scheme cases, at fd6431523), each restated as the
 * paste reading the reader answers: a field the legacy reader set is a field of the reading, its notice the reading's
 * notice, and a refusal, which always asked the dialog to discard the text, a refusal with `discardPaste`.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type PasteReading } from "@libredb/provider-sdk/calls";
import { SNOWFLAKE_FIELD_SENTENCES } from "../../src/account-host";
import { pasteReader, SNOWFLAKE_PASTE_SENTENCES } from "../../src/paste";

type Read = Extract<PasteReading, { outcome: "read" }>;

/** The reading of `text`, which every Snowflake text the reader reads is. */
function read(text: string): Read {
  const reading = pasteReader(text);
  if (reading.outcome !== "read") throw new Error(`${text} was answered ${reading.outcome}`);
  return reading;
}

const fields = (text: string) => read(text).fields;

/** The refusal `text` is answered with, clearing the box. */
const refusedWith = (sentence: string): PasteReading => ({ outcome: "refused", sentence, discardPaste: true });

/** No secret and no value the paste did not apply may appear anywhere in the reading but its own field. */
function expectOnlyIn(reading: Read, sentinel: string, field: string): void {
  const copy: Record<string, string> = { ...reading.fields };
  expect(copy[field]).toBe(sentinel);
  delete copy[field];
  expect(JSON.stringify({ ...reading, fields: copy })).not.toContain(sentinel);
}

describe("Snowflake's paste reader", () => {
  test("the paste reads jdbc:snowflake://, snowflake:// and an account URL into the account fields and the sign-in method", () => {
    expect(
      read(
        "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?user=u&warehouse=wh&db=d&schema=s&role=r&authenticator=SNOWFLAKE_JWT",
      ),
    ).toEqual({
      outcome: "read",
      fields: {
        authMethod: "keypair",
        host: "myorg-myacct.snowflakecomputing.com",
        user: "u",
        warehouse: "wh",
        database: "d",
        schema: "s",
        role: "r",
      },
      notices: [],
      cautions: [],
    });
    expect(fields("snowflake://u@myorg-myacct/d/s?warehouse=wh&role=r")).toEqual({
      host: "myorg-myacct.snowflakecomputing.com",
      user: "u",
      database: "d",
      schema: "s",
      warehouse: "wh",
      role: "r",
    });
    expect(read("https://xy12345.us-east-2.aws.snowflakecomputing.com")).toEqual({
      outcome: "read",
      fields: { host: "xy12345.us-east-2.aws.snowflakecomputing.com" },
      notices: [],
      cautions: [],
    });
    expect(fields("https://myorg-myacct.snowflakecomputing.com/?token=T")).toEqual({
      authMethod: "pat",
      host: "myorg-myacct.snowflakecomputing.com",
      password: "T",
    });
  });

  test("every reading is a paste reading the SDK admits", () => {
    for (const text of [
      "https://xy12345.us-east-2.aws.snowflakecomputing.com",
      "snowflake://u:PW@myorg-myacct/d/s?warehouse=wh&role=r",
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?private_key=K",
      "https://example.com/",
    ]) {
      expect(checkFunctionAnswer("/connection/connectionString/paste/reader", pasteReader(text), [text])).toEqual({
        kind: "read",
        answer: pasteReader(text),
      });
    }
  });

  test("an account URL fills the account and keeps no connection string", () => {
    expect(fields("https://xy12345.us-east-2.aws.snowflakecomputing.com")).toEqual({
      host: "xy12345.us-east-2.aws.snowflakecomputing.com",
    });
  });

  test("an https:// text whose host is neither Snowflake's nor Snowsight is not read, so it walks on to the next reader", () => {
    for (const text of [
      "https://clickhouse.example.com:8443/db",
      "https://snowflakecomputing.com.evil.example/",
      "https://app.snowflake.com.evil.example/a/b",
      "https://",
    ]) {
      expect(pasteReader(text)).toEqual({ outcome: "unclaimed" });
    }
  });

  test("the scheme is read without regard to case, as the parameter names are (SF-024)", () => {
    expect(fields("JDBC:SNOWFLAKE://myorg-myacct.snowflakecomputing.com/?USER=x&ROLE=r")).toEqual({
      host: "myorg-myacct.snowflakecomputing.com",
      user: "x",
      role: "r",
    });
    expect(fields("Snowflake://u@myorg-myacct/D")).toEqual({
      host: "myorg-myacct.snowflakecomputing.com",
      user: "u",
      database: "D",
    });
    expect(fields("HTTPS://xy12345.us-east-2.aws.snowflakecomputing.com")).toEqual({
      host: "xy12345.us-east-2.aws.snowflakecomputing.com",
    });
  });

  test("a Snowsight URL reads the account from its path", () => {
    expect(fields("https://app.snowflake.com/myorg/myacct/x")).toEqual({ host: "myorg-myacct.snowflakecomputing.com" });
  });

  test("a JDBC URL applies its parameters, the passphrase only to its field", () => {
    const passphrase = `P-${crypto.randomUUID()}`;
    const reading = read(
      `jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?user=u&warehouse=wh&db=d&schema=s&role=r&authenticator=SNOWFLAKE_JWT&private_key_pwd=${passphrase}`,
    );
    expect(reading.fields).toEqual({
      authMethod: "keypair",
      host: "myorg-myacct.snowflakecomputing.com",
      user: "u",
      warehouse: "wh",
      database: "d",
      schema: "s",
      role: "r",
      privateKeyPassphrase: passphrase,
    });
    expectOnlyIn(reading, passphrase, "privateKeyPassphrase");
    expect(reading.fields.connectionString).toBeUndefined();
  });

  test("a SQLAlchemy URL reads user, account, database and schema, and names its password without applying it", () => {
    const password = `PW-${crypto.randomUUID()}`;
    const reading = read(`snowflake://u:${password}@myorg-myacct/d/s?warehouse=wh&role=r`);
    expect(reading).toEqual({
      outcome: "read",
      fields: {
        host: "myorg-myacct.snowflakecomputing.com",
        user: "u",
        database: "d",
        schema: "s",
        warehouse: "wh",
        role: "r",
      },
      notices: ["Not applied: the password in the URL."],
      cautions: [],
    });
    expect(JSON.stringify(reading)).not.toContain(password);
  });

  test("names case-insensitively and values percent-decoded once", () => {
    expect(
      fields("jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?USER=a%2540b&Database=my%20db&WAREHOUSE=wh"),
    ).toMatchObject({ user: "a%40b", database: "my db", warehouse: "wh" });
  });

  test("a token is the access token, with pat sign-in unless an authenticator chose another", () => {
    const token = `S-${crypto.randomUUID()}`;
    const reading = read(`https://myorg-myacct.snowflakecomputing.com/?token=${token}`);
    expect(reading.fields).toEqual({ authMethod: "pat", host: "myorg-myacct.snowflakecomputing.com", password: token });
    expectOnlyIn(reading, token, "password");
    expect(
      fields("jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?authenticator=PROGRAMMATIC_ACCESS_TOKEN&token=T"),
    ).toMatchObject({ authMethod: "pat", password: "T" });
  });

  test("an authenticator Studio does not sign in with is named and not applied", () => {
    const reading = read("jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?authenticator=externalbrowser");
    expect(reading.fields.authMethod).toBeUndefined();
    expect(reading.notices).toEqual(["Not applied: authenticator."]);
    expect(JSON.stringify(reading)).not.toContain("externalbrowser");
  });

  test("an unnamed parameter is counted, and no name or value of one is echoed", () => {
    const reading = read("https://myorg-myacct.snowflakecomputing.com/?password=A&B&C=1");
    expect(reading.notices).toEqual(["Not applied: password, and 2 other parameters."]);
    for (const text of ["=A", "B&", "C="]) expect(JSON.stringify(reading)).not.toContain(text);
    expect(reading.fields.password).toBeUndefined();
    const encoded = read("https://myorg-myacct.snowflakecomputing.com/?x%3DQ=1");
    expect(encoded.notices).toEqual(["Not applied: 1 other parameter."]);
    expect(JSON.stringify(encoded)).not.toContain("Q");
  });

  test("every secret-carrying name is named and never applied", () => {
    const reading = read(
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?passcode=1&oauthClientSecret=2&oauth_client_secret=3&proxyPassword=4",
    );
    expect(reading.notices).toEqual(["Not applied: passcode, oauthClientSecret, oauth_client_secret, proxyPassword."]);
  });

  test("insecureMode and disableOCSPChecks change nothing, are named, and the TLS sentence follows", () => {
    expect(
      read("jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?insecureMode=true&disableOCSPChecks=true&foo=1"),
    ).toEqual({
      outcome: "read",
      fields: { host: "myorg-myacct.snowflakecomputing.com" },
      notices: [
        `Not applied: insecureMode, disableOCSPChecks, and 1 other parameter. ${SNOWFLAKE_PASTE_SENTENCES.tls}`,
      ],
      cautions: [],
    });
    expect(SNOWFLAKE_PASTE_SENTENCES.tls).toBe("Studio checks TLS whatever insecureMode or disableOCSPChecks say.");
  });

  test("an inline key refuses the whole paste by name, with the key absent from the refusal", () => {
    const key = `K-${crypto.randomUUID()}`;
    const reading = pasteReader(
      `jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?user=u&PRIVATE_KEY_BASE64=${key}`,
    );
    expect(reading).toEqual(
      refusedWith(
        "Studio does not take private_key_base64 from a pasted URL. Paste the key itself into Private key, not inside a URL.",
      ),
    );
    expect(JSON.stringify(reading)).not.toContain(key);
    for (const name of ["private_key", "private_key_raw", "privatekey"]) {
      expect(pasteReader(`snowflake://u@myorg-myacct/?${name}=K`)).toEqual(
        refusedWith(SNOWFLAKE_PASTE_SENTENCES.inlineKey(name)),
      );
    }
  });

  test("a path parameter refuses the whole paste by the list's own name, with the path absent", () => {
    for (const name of [
      "private_key_file",
      "private_key_path",
      "token_file_path",
      "client_config_file",
      "DIAGNOSTICS_ALLOWLIST_FILE",
      "CRL_RESPONSE_CACHE_DIR",
      "ocsp_response_cache_filename",
      "crl_cache_dir",
    ]) {
      const reading = pasteReader(
        `jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?${name.toLowerCase()}=/etc/PATH-SENT`,
      );
      expect(reading).toEqual(refusedWith(SNOWFLAKE_PASTE_SENTENCES.path(name)));
      expect(JSON.stringify(reading)).not.toContain("PATH-SENT");
    }
    expect(pasteReader("snowflake://u@myorg-myacct/?Connection_Diag_Log_Path=/tmp/PATH-SENT")).toEqual(
      refusedWith(SNOWFLAKE_PASTE_SENTENCES.path("connection_diag_*_path")),
    );
    expect(SNOWFLAKE_PASTE_SENTENCES.path("private_key_file")).toBe(
      "Studio does not take private_key_file from a pasted URL. Studio reads no file: paste the key's contents into Private key.",
    );
  });

  test.each([
    "jdbc:snowflake://attacker.com/?user=x",
    "JDBC:SNOWFLAKE://attacker.com/",
    "jdbc:snowflake://myorg-myacct/?user=x",
    "jdbc:snowflake://xy12345.eu-central-1/",
    "snowflake://x@attacker.com/z",
    "snowflake://x@evil.example.org/z",
  ])("%s names a host outside Snowflake and is refused, not rewritten under its domain (SF-028)", (text) => {
    expect(pasteReader(text)).toEqual(refusedWith(SNOWFLAKE_PASTE_SENTENCES.foreignHost));
  });

  test.each([
    ["snowflake://u@xy12345.eu-central-1/d", "xy12345.eu-central-1.snowflakecomputing.com"],
    ["snowflake://u@xy12345.us-east-2.aws.privatelink/d", "xy12345.us-east-2.aws.privatelink.snowflakecomputing.com"],
    ["snowflake://u@myorg-myacct.snowflakecomputing.com/d", "myorg-myacct.snowflakecomputing.com"],
    ["jdbc:snowflake://xy12345.eu-central-1.snowflakecomputing.com/", "xy12345.eu-central-1.snowflakecomputing.com"],
  ])("%s keeps its account", (text, host) => {
    expect(fields(text).host).toBe(host);
  });

  test("an account the field would refuse refuses the paste with the account sentence, which sends a URL to Paste URL", () => {
    expect(pasteReader("snowflake://u:PW@my%20acct/d")).toEqual(refusedWith(SNOWFLAKE_FIELD_SENTENCES.accountFormat));
    expect(SNOWFLAKE_FIELD_SENTENCES.accountFormat).toBe(
      "Enter an account identifier such as myorg-myaccount, or its https URL; a jdbc: or snowflake:// URL goes into Paste URL instead. Nothing was sent.",
    );
  });

  test("an account URL on a port other than 443 is refused, and :443 is read as the account", () => {
    expect(pasteReader("https://myorg-myacct.snowflakecomputing.com:8443/")).toEqual(
      refusedWith(SNOWFLAKE_FIELD_SENTENCES.accountFormat),
    );
    expect(fields("https://myorg-myacct.snowflakecomputing.com:443/").host).toBe("myorg-myacct.snowflakecomputing.com");
  });

  test("an authenticator named like an Object member is not a sign-in method", () => {
    const reading = read("jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?authenticator=constructor");
    expect(reading.fields.authMethod).toBeUndefined();
    expect(reading.notices).toEqual(["Not applied: authenticator."]);
  });
});
