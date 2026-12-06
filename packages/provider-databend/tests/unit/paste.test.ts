/**
 * Databend's paste reader, `pasteReader` in src/paste.ts, which Studio calls on its server for a pasted BendSQL DSN or
 * one of the spellings it refuses by name, trimmed and with its scheme lower-cased. The cases are the legacy reader's
 * suite (tests/unit/lib/connection-string-parser.test.ts, "parseConnectionString: databend:// DSNs", and its
 * case-insensitive scheme cases, at fd6431523), each restated as the paste reading the reader answers: a field the
 * legacy reader set is a field of the reading; the members the legacy dialog drew as one warning (`ignoredParameters`,
 * `unnamedParameters` and `cautions`) are the reading's cautions, the not-applied sentence first; its notice is the
 * reading's notice. A text with an upper-case scheme is written here as Studio hands it, the scheme lower-cased and
 * the rest as typed.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type PasteReading } from "@libredb/provider-sdk/calls";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { pasteReader } from "../../src/paste";

/**
 * The reader's sentences, written out here as the legacy suite held them: the refusals, one per spelling, which fill
 * no field; the notices of the two sslmode values that verify; the two TLS cautions; and the not-applied sentence.
 */
const DATABEND_DSN_REFUSALS = Object.freeze({
  fragment: "The DSN contains #, which ends a URL: percent-encode it as %23, or type the password in its own field.",
  userinfo:
    "The DSN has an @ after a / or ?, which end the address part of a URL: percent-encode a /, ? or @ in the user or password as %2F, %3F or %40, or type the password in its own field, and an @ in the path or a parameter as %40.",
  signIn:
    "Token and key-pair sign-in are not supported in this version: paste a DSN that signs in with a SQL user and password, or fill the fields.",
  flight: "Flight SQL (port 8900) is not supported: paste the HTTP DSN, databend://, for port 8000 or 443.",
  jdbc: "This is a JDBC URL, which reads TLS and ports differently (TLS off and port 8000 by default). Paste the databend:// DSN from Connect, or fill the fields.",
  shellExport: "Paste the DSN itself: the databend:// text inside the quotes.",
});
const DATABEND_SSLMODE_NOTICES = Object.freeze({
  require: "sslmode=require in a Databend DSN verifies the certificate, as BendSQL does, so SSL mode is verify-system.",
  enable: "sslmode=enable in a Databend DSN verifies the certificate, as BendSQL does, so SSL mode is verify-system.",
});
const DATABEND_DSN_CAUTIONS = Object.freeze({
  caFile:
    "Studio reads no CA file path from a DSN, so tls_ca_file was not applied: paste the certificate's contents into the CA field under SSL / TLS.",
  sslmode:
    "The value of sslmode is not a Databend DSN mode (BendSQL reads disable, require and enable), so SSL mode was left as it was: choose one under SSL / TLS.",
});
const TAKES =
  "Studio's Databend connection takes host, port, user, password, database, warehouse and TLS; the other fields were filled in.";
/** The not-applied sentence of `names` and `unnamed` other parameters, as the legacy suite spelled each case. */
function databendNotAppliedNotice(names: readonly string[], unnamed = 0): string {
  const counted = `${unnamed} ${names.length > 0 ? "other " : ""}parameter${unnamed === 1 ? "" : "s"}`;
  const listed = [names.join(", "), unnamed > 0 ? counted : ""].filter(Boolean).join(" and ");
  return `Not applied: ${listed}. ${TAKES}`;
}

type Read = Extract<PasteReading, { outcome: "read" }>;

/** The reading of `text`, which every DSN the reader can split is. */
function read(text: string): Read {
  const reading = pasteReader(text);
  if (reading.outcome !== "read") throw new Error(`${text} was answered ${reading.outcome}`);
  return reading;
}

const fields = (text: string) => read(text).fields;

/** The refusal of `key`, which leaves the text in the box to be corrected. */
const refusal = (key: keyof typeof DATABEND_DSN_REFUSALS): PasteReading => ({
  outcome: "refused",
  sentence: DATABEND_DSN_REFUSALS[key],
  discardPaste: false,
});

describe("Databend's paste reader", () => {
  test("the paste fills Warehouse, reads sslmode by BendSQL's rules, lists the parameters it did not apply and refuses the six spellings by their own sentences", () => {
    expect(
      read(
        "databend://cloudapp:p%40ss@tn3ftqihs.gw.aws-us-east-2.default.databend.com:443/default?warehouse=small-xy2t",
      ),
    ).toEqual({
      outcome: "read",
      fields: {
        host: "tn3ftqihs.gw.aws-us-east-2.default.databend.com",
        port: "443",
        user: "cloudapp",
        password: "p@ss",
        database: "default",
        warehouse: "small-xy2t",
        sslMode: "verify-system",
      },
      notices: [],
      cautions: [],
    });
    expect(read("databend://u:p@host/db?sslmode=require")).toMatchObject({
      fields: { sslMode: "verify-system", port: "443" },
      notices: [DATABEND_SSLMODE_NOTICES.require],
    });
    expect(read("databend://u:p@host/db?sslmode=disable").fields).toMatchObject({ sslMode: "disable", port: "80" });
    expect(read("databend://u:p@host/db?role=r&tenant=t&x=1").cautions).toEqual([
      databendNotAppliedNotice(["role", "tenant"], 1),
    ]);
    expect(pasteReader("databend://root:pa#ss@host:443/db")).toEqual(refusal("fragment"));
    expect(pasteReader("databend://root:p@ss/x@db.example.com:8000/default")).toEqual(refusal("userinfo"));
    expect(pasteReader("databend://u:p@host/db?access_token=x")).toEqual(refusal("signIn"));
    expect(pasteReader("databend+flight://root:@localhost:8900/db")).toEqual(refusal("flight"));
    expect(pasteReader("jdbc:databend://host:443/db?ssl=true")).toEqual(refusal("jdbc"));
    expect(pasteReader("BENDSQL_DSN=databend://root:pw@host:8000/db")).toEqual(refusal("shellExport"));
  });

  test("the claims are the three REST schemes and the spellings refused by name, and the formats name the three schemes", () => {
    const [engine] = manifestJson.engines;
    expect(engine?.connection.connectionString.paste).toEqual({
      reader: "pasteReader",
      catchAll: false,
      formats: ["databend://", "databend+http://", "databend+https://"],
      claims: [
        "databend://",
        "databend+http://",
        "databend+https://",
        "databend+flight://",
        "databend+grpc://",
        "jdbc:databend://",
        "bendsql_dsn=",
        "export bendsql_dsn=",
      ],
    });
  });

  test("every reading holds to the SDK's paste reading form", () => {
    for (const text of [
      "databend://u:p@host/db?sslmode=verify-ca&tls_ca_file=/ca.pem&role=r",
      "databend://u:p@host/db#x",
      "databend://u:p@host:99999/db",
      "databend+http://root:@localhost:8000/default",
    ]) {
      expect(checkFunctionAnswer("/connection/connectionString/paste/reader", pasteReader(text), [text])).toEqual({
        kind: "read",
        answer: pasteReader(text),
      });
    }
  });

  test("a reading fills no consent to a password without TLS, so the dialog leaves the box as it was", () => {
    for (const dsn of [
      "databend://u:p@host/db",
      "databend+http://u:p@host:8000/db",
      "databend+https://u:p@host/db?sslmode=disable",
      "databend://u:p@host/db?sslmode=verify-full",
    ]) {
      expect({ dsn, consent: Object.hasOwn(fields(dsn), "allowInsecureAuth") }).toEqual({ dsn, consent: false });
    }
  });

  test("TLS is on unless sslmode=disable, as BendSQL reads the DSN", () => {
    expect(fields("databend://root:@localhost:8000/default").sslMode).toBe("verify-system");
    expect(fields("databend://root:@localhost:8000/?sslmode=disable")).toEqual({
      host: "localhost",
      port: "8000",
      user: "root",
      sslMode: "disable",
    });
  });

  test("databend+http:// is plaintext and databend+https:// is TLS", () => {
    expect(fields("databend+http://root:@localhost:8000/default")).toMatchObject({ sslMode: "disable", port: "8000" });
    expect(fields("databend+https://root:@db.example.com/default").sslMode).toBe("verify-system");
  });

  test("a DSN without a port gets 443 with TLS and 80 without, never the form's 8000", () => {
    expect(manifestJson.engines[0]?.connection.defaults).toMatchObject({ port: 8000 });
    expect(fields("databend://u:p@host/db").port).toBe("443");
    expect(fields("databend+https://u:p@host/db").port).toBe("443");
    expect(fields("databend://u:p@host/db?sslmode=disable").port).toBe("80");
    expect(fields("databend+http://u:p@host/db").port).toBe("80");
  });

  test("an empty host reads as localhost", () => {
    expect(fields("databend:///db?sslmode=disable").host).toBe("localhost");
  });

  test("user and password are percent-decoded, and a broken escape is kept as written", () => {
    expect(fields("databend://us%40er:p%3Aw%2Fd@host/db")).toMatchObject({ user: "us@er", password: "p:w/d" });
    expect(fields("databend://u:100%25%zz@host/db").password).toBe("100%25%zz");
  });

  test("the database path is percent-decoded, and a broken escape is kept as written", () => {
    expect(fields("databend://u:p@host/my%20db").database).toBe("my db");
    expect(fields("databend://u:p@host/caf%C3%A9").database).toBe("caf\u00e9");
    expect(fields("databend://u:p@host/%E5%9C%A8").database).toBe("\u5728");
    expect(fields("databend://u:p@host/my%ZZdb").database).toBe("my%ZZdb");
  });

  test("a # anywhere is refused, because it ends the URL", () => {
    expect(pasteReader("databend://root:pa#ss@host:443/db")).toEqual(refusal("fragment"));
    expect(DATABEND_DSN_REFUSALS.fragment).toBe(
      "The DSN contains #, which ends a URL: percent-encode it as %23, or type the password in its own field.",
    );
  });

  test.each([
    "databend://cloudapp:2024/Secret-Tail@tenant.gw.aws-us-east-2.default.databend.com:443/default?warehouse=w1",
    "databend://cloudapp:2024?Secret-Tail@tenant.gw.aws-us-east-2.default.databend.com:443/default",
    "databend://cloudapp:/Secret-Tail@tenant.gw.aws-us-east-2.default.databend.com:443/default",
    "databend://cloudapp:Secret/Tail@tenant.gw.aws-us-east-2.default.databend.com:443/default",
    "databend://cloudapp:Secret?Tail@tenant.gw.aws-us-east-2.default.databend.com:443/default",
    "databend://cloud/app:Secret-Tail@tenant.gw.aws-us-east-2.default.databend.com:443/default",
  ])(
    "a / or ? before the sign-in's @ is refused, since the URL parser would read the rest as the path: %s",
    (input) => {
      const reading = pasteReader(input);
      expect(reading).toEqual(refusal("userinfo"));
      expect(JSON.stringify(reading)).not.toContain("Tail");
    },
  );

  // The same text is the other reading when the @ is the path's or a parameter's, so the sentence names both.
  test.each([
    "databend://db.example.com:8000/default?role=analyst@corp",
    "databend://db.example.com:8000/default?tls_ca_file=/home/jane@corp.example/ca.pem",
    "databend://db.example.com:8000/team@corp",
  ])("an @ past the address part of a DSN with no sign-in is refused, naming both readings: %s", (input) => {
    expect(pasteReader(input)).toEqual(refusal("userinfo"));
    expect(DATABEND_DSN_REFUSALS.userinfo).toBe(
      "The DSN has an @ after a / or ?, which end the address part of a URL: percent-encode a /, ? or @ in the user or password as %2F, %3F or %40, or type the password in its own field, and an @ in the path or a parameter as %40.",
    );
  });

  // A password may hold an unencoded @ before its / or ?, so an @ in the address part does not settle which @ signs in:
  // `root:p@ss/x@host` would read host `ss` and put the rest of the password in Database.
  test.each([
    "databend://root:p@ss/x@db.example.com:8000/default",
    "databend://root:p@ss?x@db.example.com:8000/default",
    "databend://root:pw@db.example.com:8000/default?role=analyst@corp",
    "databend://root@db.example.com:8000/default?tls_ca_file=/home/jane@corp.example/ca.pem",
    "databend://root@db.example.com:8000/team@corp",
  ])("an @ past the address part is refused even when the address part holds one: %s", (input) => {
    const reading = pasteReader(input);
    expect(reading).toEqual(refusal("userinfo"));
    expect(JSON.stringify(reading)).not.toContain("ss/x");
  });

  test("percent-encoded, an @ of the password, the path or a parameter reads one way only", () => {
    expect(fields("databend://root:p%40ss%2Fx@db.example.com:8000/default")).toMatchObject({
      user: "root",
      password: "p@ss/x",
      host: "db.example.com",
      database: "default",
    });
    expect(read("databend://root:pw@db.example.com:8000/default?role=analyst%40corp").cautions).toEqual([
      databendNotAppliedNotice(["role"]),
    ]);
    expect(pasteReader("databend://root@db.example.com:8000/team%40corp").outcome).toBe("read");
    expect(read("databend://db.example.com:8000/default?role=analyst%40corp").cautions).toEqual([
      databendNotAppliedNotice(["role"]),
    ]);
  });

  test("a percent-encoded / or ? in the sign-in, and an @ only before the path, still parse", () => {
    expect(fields("databend://cloudapp:2024%2FSecret%3FTail@host:443/default?warehouse=w1")).toMatchObject({
      user: "cloudapp",
      password: "2024/Secret?Tail",
      host: "host",
      database: "default",
    });
    expect(pasteReader("databend://root@host:8000/default?sslmode=disable").outcome).toBe("read");
    expect(pasteReader("databend:///default?sslmode=disable").outcome).toBe("read");
  });

  test("tls_ca_file is not applied: a caution says Studio reads no CA path and where the certificate goes", () => {
    const reading = read("databend://u:p@host/db?tls_ca_file=/etc/databend/ca.pem");
    expect(reading.cautions).toEqual([DATABEND_DSN_CAUTIONS.caFile]);
    expect(reading.fields.sslMode).toBe("verify-system");
    // Named, never valued: the path stays in the reader.
    expect(JSON.stringify(reading)).not.toContain("/etc/databend/ca.pem");
    expect(DATABEND_DSN_CAUTIONS.caFile).toBe(
      "Studio reads no CA file path from a DSN, so tls_ca_file was not applied: paste the certificate's contents into the CA field under SSL / TLS.",
    );
  });

  test("an sslmode BendSQL does not read gets Databend's own caution, naming the parameter but not its value", () => {
    const reading = read("databend://u:p@host/db?sslmode=verify-full");
    expect(reading.cautions).toEqual([DATABEND_DSN_CAUTIONS.sslmode]);
    expect(reading.fields.sslMode).toBeUndefined();
    expect(JSON.stringify(reading.cautions)).not.toContain("verify-full");
    expect(DATABEND_DSN_CAUTIONS.sslmode).toBe(
      "The value of sslmode is not a Databend DSN mode (BendSQL reads disable, require and enable), so SSL mode was left as it was: choose one under SSL / TLS.",
    );
    expect(read("databend://u:p@host/db?sslmode=verify-ca&tls_ca_file=/ca.pem").cautions).toEqual([
      DATABEND_DSN_CAUTIONS.sslmode,
      DATABEND_DSN_CAUTIONS.caFile,
    ]);
    expect(read("databend://u:p@host/db?sslmode=require").cautions).toEqual([]);
  });

  test("the not-applied sentence comes first, then the TLS cautions, as the legacy dialog's one warning drew them", () => {
    expect(read("databend://u:p@host/db?role=r&sslmode=verify-ca&tls_ca_file=/ca.pem").cautions).toEqual([
      databendNotAppliedNotice(["role"]),
      DATABEND_DSN_CAUTIONS.sslmode,
      DATABEND_DSN_CAUTIONS.caFile,
    ]);
  });

  test.each([
    ["tn3ftqihs--eric.gw.aws-us-east-2.default.databend.com", "eric"],
    ["tnf34b0rm--elt-wh-medium.gw.aliyun-cn-beijing.default.databend.cn", "elt-wh-medium"],
    ["Tenant--MyWH.GW.aws-us-east-2.default.Databend.COM.", "MyWH"],
  ])("an older Databend Cloud host, %s, fills Warehouse from the host when the DSN has no warehouse=", (host, name) => {
    const reading = read(`databend://cloudapp@${host}:443/default`);
    expect(reading.fields.host).toBe(host);
    expect(reading.fields.warehouse).toBe(name);
    expect(reading.cautions).toEqual([]);
  });

  test("warehouse= wins over the host's, and a host that is not an older Cloud host fills no Warehouse", () => {
    const named = "databend://cloudapp@tn3ftqihs--eric.gw.aws-us-east-2.default.databend.com:443/default";
    expect(fields(`${named}?warehouse=small-xy2t`).warehouse).toBe("small-xy2t");
    expect(fields(`${named}?warehouse=`).warehouse).toBe("eric");
    for (const host of [
      "tn3ftqihs.gw.aws-us-east-2.default.databend.com",
      "tn3ftqihs--eric.ch.aws-us-east-2.default.databend.com",
      "--eric.gw.aws-us-east-2.default.databend.com",
      "tn3ftqihs--.gw.aws-us-east-2.default.databend.com",
      "tn3ftqihs--e_ric.gw.aws-us-east-2.default.databend.com",
      "tn3ftqihs--eric.gw.aws-us-east-2.default.databend.com.example.net",
      "db--internal.example.com",
      // Counted as Databend Cloud's for billing, but the older form is shown under databend.com and databend.cn only.
      "tn3ftqihs--eric.gw.aws-us-east-2.default.tidbcloud.com",
    ]) {
      const filled = Object.hasOwn(fields(`databend://cloudapp@${host}:443/default`), "warehouse");
      expect({ host, filled }).toEqual({ host, filled: false });
    }
  });

  test("sslmode=require and sslmode=enable verify the certificate, with a notice saying so (X34)", () => {
    expect(read("databend://u:p@host/db?sslmode=require")).toMatchObject({
      fields: { sslMode: "verify-system" },
      notices: [DATABEND_SSLMODE_NOTICES.require],
    });
    expect(DATABEND_SSLMODE_NOTICES.require).toBe(
      "sslmode=require in a Databend DSN verifies the certificate, as BendSQL does, so SSL mode is verify-system.",
    );
    expect(read("databend://u:p@host/db?sslmode=enable")).toMatchObject({
      fields: { sslMode: "verify-system" },
      notices: [DATABEND_SSLMODE_NOTICES.enable],
    });
    expect(read("databend://u:p@host/db").notices).toEqual([]);
    expect(read("databend://u:p@host/db?sslmode=disable").notices).toEqual([]);
  });

  test("an sslmode BendSQL refuses sets no mode and is reported, with the port the scheme's: 80 for +http, else 443", () => {
    const reading = read("databend://u:p@host/db?sslmode=verify-full");
    expect(reading.fields.sslMode).toBeUndefined();
    expect(reading.cautions).toEqual([DATABEND_DSN_CAUTIONS.sslmode]);
    expect(reading.fields.port).toBe("443");
    const plain = read("databend+http://u:p@host/db?sslmode=verify-full");
    expect(plain.fields.sslMode).toBeUndefined();
    expect(plain.cautions).toEqual([DATABEND_DSN_CAUTIONS.sslmode]);
    expect(plain.fields.port).toBe("80");
    expect(fields("databend+https://u:p@host/db?sslmode=verify-full").port).toBe("443");
    // The DSN's own port wins over either default.
    expect(fields("databend+http://u:p@host:8000/db?sslmode=verify-full").port).toBe("8000");
  });

  test("BendSQL's own parameters are named once each, in order, and never valued; any other is counted", () => {
    const reading = read(
      "databend://u:p@host/db?role=analyst_secret&enable_dphyp=1&warehouse=w1&tenant=t9&role=again&sslmode=disable",
    );
    expect(reading.cautions).toEqual([databendNotAppliedNotice(["role", "tenant"], 1)]);
    expect(reading.fields.warehouse).toBe("w1");
    const text = JSON.stringify(reading);
    for (const value of ["analyst_secret", "again", "t9", "enable_dphyp"]) expect(text).not.toContain(value);
    expect(read("databend://u:p@host/db?warehouse=w1").cautions).toEqual([]);
  });

  test.each([
    // An unencoded & inside the password parameter's value: the rest of the value reads as a name of its own.
    ["password=SENTINELA&SENTINELB", 2],
    // A bare token, with no name=, is no parameter BendSQL names.
    ["warehouse=w&SENTINELBARETOKEN", 1],
    // A recognised name with no =, which can be the tail of a value split at an &, is counted too.
    ["role", 1],
    ["x=1&x=2&&SENTINELC", 2],
  ])("a paste of %s names nothing from it and counts %d", (query, count) => {
    const reading = read(`databend://u:p@host/db?${query}`);
    expect(reading.cautions).toEqual([databendNotAppliedNotice([], count)]);
    expect(JSON.stringify(reading)).not.toContain("SENTINEL");
  });

  test("every parameter BendSQL reads by name and Studio does not apply is named", () => {
    const names = [
      "wait_time_secs",
      "max_rows_in_buffer",
      "max_rows_per_page",
      "connect_timeout",
      "page_request_timeout_secs",
      "presign",
      "tenant",
      "role",
      "login",
      "session_token",
      "body_format",
      "query_result_format",
      "retry_count",
      "retry_delay_secs",
    ];
    expect(read(`databend://u:p@host/db?${names.map((name) => `${name}=1`).join("&")}`).cautions).toEqual([
      databendNotAppliedNotice(names),
    ]);
    // Percent-encoded, a name reads as the URL parser decodes it.
    expect(read("databend://u:p@host/db?rol%65=r").cautions).toEqual([databendNotAppliedNotice(["role"])]);
  });

  test("a repeated applied parameter takes its last value, as BendSQL's query_pairs loop does", () => {
    expect(fields("databend://u:p@host/db?sslmode=disable&sslmode=require")).toMatchObject({
      sslMode: "verify-system",
      port: "443",
    });
    expect(fields("databend://u:p@host/db?sslmode=require&sslmode=disable")).toMatchObject({
      sslMode: "disable",
      port: "80",
    });
    expect(fields("databend://u:p@host/db?warehouse=a&warehouse=b").warehouse).toBe("b");
    // BendSQL refuses the DSN at an sslmode it cannot read, wherever it stands.
    const refused = read("databend://u:p@host/db?sslmode=bogus&sslmode=disable");
    expect(refused.fields.sslMode).toBeUndefined();
    expect(refused.cautions).toEqual([DATABEND_DSN_CAUTIONS.sslmode]);
  });

  test("an IPv6 host and a password holding a raw @ or : are read as the URL parser splits them", () => {
    expect(fields("databend://u:p@[::1]:8000/db")).toMatchObject({ host: "[::1]", port: "8000" });
    // The last @ ends the credentials and the first : ends the user.
    expect(fields("databend://u:p@ss@host/db")).toMatchObject({ user: "u", password: "p@ss", host: "host" });
    expect(fields("databend://u:a:b@host/db")).toMatchObject({ user: "u", password: "a:b", host: "host" });
  });

  test("the not-applied sentence names the parameters, counts the rest and says what the connection takes", () => {
    expect(read("databend://u:p@host/db?role=1&tenant=1").cautions).toEqual([`Not applied: role, tenant. ${TAKES}`]);
    expect(read("databend://u:p@host/db?role=1&x=1").cautions).toEqual([
      `Not applied: role and 1 other parameter. ${TAKES}`,
    ]);
    expect(read("databend://u:p@host/db?role=1&tenant=1&x=1&y=1&z=1").cautions).toEqual([
      `Not applied: role, tenant and 3 other parameters. ${TAKES}`,
    ]);
    expect(read("databend://u:p@host/db?x=1").cautions).toEqual([`Not applied: 1 parameter. ${TAKES}`]);
    expect(read("databend://u:p@host/db?x=1&y=1").cautions).toEqual([`Not applied: 2 parameters. ${TAKES}`]);
  });

  test("an empty warehouse= fills nothing", () => {
    expect(fields("databend://u:p@host/db?warehouse=").warehouse).toBeUndefined();
  });

  test.each(["access_token", "access_token_file", "private_key_file", "private_key_passphrase_file"])(
    "%s refuses the paste and never echoes its value",
    (name) => {
      const value = crypto.randomUUID();
      const reading = pasteReader(`databend://u:p@host/db?warehouse=w&${name}=${value}`);
      expect(reading).toEqual(refusal("signIn"));
      expect(JSON.stringify(reading)).not.toContain(value);
    },
  );

  test.each([
    ["databend+flight://root:@localhost:8900/db", "flight"],
    ["databend+grpc://root:@localhost:8900/db", "flight"],
    ["jdbc:databend://host:443/db?ssl=true", "jdbc"],
    ['export BENDSQL_DSN="databend://root:pw@host:8000/db"', "shellExport"],
    ["BENDSQL_DSN=databend://root:pw@host:8000/db", "shellExport"],
  ] as const)("%s is refused with its own sentence", (input, key) => {
    expect(pasteReader(input)).toEqual(refusal(key));
  });

  test("each refusal sentence is its own", () => {
    const sentences = Object.values(DATABEND_DSN_REFUSALS);
    expect(new Set(sentences).size).toBe(sentences.length);
    expect(DATABEND_DSN_REFUSALS.flight).toBe(
      "Flight SQL (port 8900) is not supported: paste the HTTP DSN, databend://, for port 8000 or 443.",
    );
    expect(DATABEND_DSN_REFUSALS.shellExport).toBe("Paste the DSN itself: the databend:// text inside the quotes.");
  });

  test("a DSN the URL parser rejects is not read", () => {
    expect(pasteReader("databend://u:p@host:99999/db")).toEqual({ outcome: "unclaimed" });
  });

  test.each([
    ["databend", "443", "verify-system"],
    ["databend+https", "443", "verify-system"],
    ["databend+http", "80", "disable"],
  ] as const)(
    "reads %s:// handed with its scheme lower-cased, the rest as typed, with its TLS and port defaults",
    (scheme, port, sslMode) => {
      expect(fields(`${scheme}://User:PaSS@Host/MyDB?warehouse=MyWH`)).toEqual({
        host: "Host",
        port,
        user: "User",
        password: "PaSS",
        database: "MyDB",
        warehouse: "MyWH",
        sslMode,
      });
    },
  );

  test.each(['export BENDSQL_DSN="DATABEND://User:PaSS@Host/MyDB"', "BENDSQL_DSN=DATABEND://User:PaSS@Host/MyDB"])(
    "keeps the shell-export refusal for %s",
    (input) => {
      expect(pasteReader(input)).toEqual(refusal("shellExport"));
    },
  );

  test("a shell line not spelled as BendSQL's upper-case variable is not read", () => {
    expect(pasteReader("bendsql_dsn=databend://root:pw@host:8000/db")).toEqual({ outcome: "unclaimed" });
  });
});
