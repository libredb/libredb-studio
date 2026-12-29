import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, Pool } from "pg";
import { parse } from "pg-connection-string";
import { type PgConnection, pgConnection } from "@/lib/pg-ssl";
import { loadTlsFixtures } from "../../helpers/tls-fixtures";

/**
 * Studio alone decides the TLS of its own PostgreSQL connections (docs/STORAGE.md, PostgreSQL): pgConnection reads
 * the TLS keys of the URL, refuses what Studio does not take, and hands pg a string with no TLS key, so pg's own reading
 * of those keys, which a pg release can change, never applies.
 */
const VARIABLE = "STORAGE_POSTGRES_URL";
const PASSWORD = "s3cr3t-pw";
const ROOT = join(import.meta.dir, "..", "..", "..");
const FIXTURES = join(import.meta.dir, "..", "..", "fixtures", "tls");
const CA_FILE = join(FIXTURES, "ca.crt");
const CLIENT_CERT_FILE = join(FIXTURES, "client.crt");
const NOT_PEM_FILE = join(FIXTURES, "README.md");
const TLS = loadTlsFixtures();

const OFF: PgConnection["ssl"] = false;
const UNCHECKED = { rejectUnauthorized: false };
const CHECKED = { rejectUnauthorized: true };

let dir: string;
let keyFile: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "libredb-pg-ssl-"));
  keyFile = join(dir, "client.key");
  writeFileSync(keyFile, TLS.client.key);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const at = (host: string, query = ""): string =>
  `postgresql://studio:${PASSWORD}@${host}:5432/app${query === "" ? "" : `?${query}`}`;

/** The refusal pgConnection throws for `url`, with `options` beside it. */
function refusal(url: string, options: Readonly<Record<string, unknown>> = {}): string {
  try {
    pgConnection(VARIABLE, url, options);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`expected a refusal for ${url}`);
}

/** What pg reads from a connection string, without the keys Studio reads itself and the `ssl` they would set. */
function pgReads(url: string): Record<string, unknown> {
  const read: Record<string, unknown> = { ...parse(url) };
  for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey", "ssl"]) delete read[key];
  return read;
}

describe("pgConnection", () => {
  test("each sslmode gives its one ssl option, on a local and on a remote host", () => {
    const cases: Array<[string, PgConnection["ssl"]]> = [
      ["sslmode=disable", OFF],
      ["sslmode=require", CHECKED],
      ["sslmode=verify-ca", CHECKED],
      ["sslmode=verify-full", CHECKED],
      ["sslmode=verify-system", CHECKED],
      ["sslmode=no-verify", UNCHECKED],
    ];
    for (const host of ["localhost", "db.example.com"]) {
      for (const [query, ssl] of cases) {
        const url = at(host, query);
        expect({ url, ssl: pgConnection(VARIABLE, url, {}).ssl }).toEqual({ url, ssl });
      }
    }
  });

  test("without sslmode, the host pg connects to decides: no TLS for a local one, TLS without checks for any other", () => {
    const local = [
      at("localhost"),
      at("LOCALHOST"),
      at("127.0.0.1"),
      at("127.10.20.30"),
      at("[::1]"),
      // URL parsing writes an IPv6 address in its shortest form.
      at("[0:0:0:0:0:0:0:1]"),
      at("host.docker.internal"),
      at("docker.for.mac.localhost"),
      at("docker.for.win.localhost"),
      at("gateway.docker.internal"),
      // The host key wins over the authority, as pg reads it.
      at("db.example.com", "host=localhost"),
      at("db.example.com", "host=::1"),
      at("db.example.com", "host=[::1]"),
      // A unix socket, in each form pg reads one.
      "postgresql://studio@/app?host=/var/run/postgresql",
      "postgresql://studio@localhost/app?host=%2Fvar%2Frun%2Fpostgresql",
      `socket://studio:${PASSWORD}@/var/run/postgresql?db=app`,
      "/var/run/postgresql app",
    ];
    for (const url of local) expect({ url, ssl: pgConnection(VARIABLE, url, {}).ssl }).toEqual({ url, ssl: OFF });

    const remote = [
      at("db.example.com"),
      at("10.0.0.5"),
      at("postgres"),
      at("128.0.0.1"),
      at("localhost.example.com"),
      at("[2001:db8::1]"),
      at("[::ffff:127.0.0.1]"),
      // 127. counts as local only in an IPv4 address written in full.
      at("127.db.example.com"),
      at("127.1"),
      at("127.000.000.001"),
      at("db.example.com", "host=127.1"),
      // The authority says localhost, but pg connects to the host key: it is not sent in plaintext.
      at("localhost", "host=db.example.com"),
    ];
    for (const url of remote)
      expect({ url, ssl: pgConnection(VARIABLE, url, {}).ssl }).toEqual({ url, ssl: UNCHECKED });
  });

  test("the string pg gets holds no TLS key, and pg reads every other key of it exactly as from the original URL", () => {
    const urls = [
      `postgresql://us%40er:p%23ss%2Fw%3Ard%20x@db.example.com:6543/my%20db?sslmode=verify-full&options=-c%20search_path%3Dstudio%2Cpublic&application_name=a+b`,
      "postgres://u:p@[::1]:5432/app?sslmode=disable&connect_timeout=5",
      "postgresql://u:p@localhost/app?host=%2Fvar%2Frun%2Fpostgresql&sslmode=disable",
      "postgresql:///app?host=/var/run/postgresql&sslmode=disable",
      "postgresql://studio@/app?sslmode=disable&host=/var/run/postgresql&application_name=studio",
      "socket://studio:pw@/var/run/postgresql?db=app&sslmode=disable&encoding=utf8",
      "postgresql://u:p@db.example.com/app?sslmode=require&options=--search_path%3D%22my%20schema%22",
      "postgresql://u:p w@db.example.com/app?application_name=with space&sslmode=require&x=%zz",
      "postgresql://u:p@db.example.com/app?&sslmode=require&&statement_timeout=0&",
      "postgresql://u:p@db.example.com/app?sslmode=require#fragment",
      `postgresql://u:p@db.example.com/app?sslmode=verify-full&sslrootcert=${CA_FILE}&sslcert=${CLIENT_CERT_FILE}&sslkey=${keyFile}`,
    ];
    for (const url of urls) {
      const { connectionString } = pgConnection(VARIABLE, url, {});
      const read = parse(connectionString) as Record<string, unknown>;
      const tlsKeys = Object.keys(read).filter((key) => key.startsWith("ssl") || key === "uselibpqcompat");
      expect({ url, tlsKeys }).toEqual({ url, tlsKeys: [] });
      expect({ url, read: pgReads(connectionString) }).toEqual({ url, read: pgReads(url) });
    }
  });

  test("a URL with no TLS key reaches pg exactly as written", () => {
    for (const url of [
      at("localhost"),
      at("db.example.com", "application_name=studio&statement_timeout=0"),
      "postgresql://studio@/app?host=/var/run/postgresql",
      "/var/run/postgresql app",
      // pg reads no query in a string that starts with `/`, nor after a `#`, so neither holds a TLS key for pg.
      "/var/run/postgresql?sslmode=disable app",
      at("db.example.com#fragment?sslmode=disable"),
    ]) {
      expect(pgConnection(VARIABLE, url, {}).connectionString).toBe(url);
    }
  });

  test("sslmode=prefer is refused with the variable and the values Studio takes, never the URL", () => {
    expect(refusal(at("db.example.com", "sslmode=prefer"))).toBe(
      "STORAGE_POSTGRES_URL sets sslmode=prefer, which Studio does not take: use disable, require, verify-ca, verify-full, verify-system or no-verify",
    );
  });

  test("every TLS setting Studio does not take is refused naming the variable, never the password", () => {
    const refused: Array<[string, string]> = [
      ["sslmode=allow", "sets sslmode=allow, which Studio does not take"],
      ["sslmode=prefer", "sets sslmode=prefer, which Studio does not take"],
      ["sslmode=Require", "sets sslmode=Require, which Studio does not take"],
      ["sslmode=DISABLE", "sets sslmode=DISABLE, which Studio does not take"],
      ["sslmode=", "sets an sslmode value, which Studio does not take"],
      ["ssl=true", "sets ssl, which Studio does not take"],
      ["ssl=false", "sets ssl, which Studio does not take"],
      ["ssl=0", "sets ssl, which Studio does not take"],
      ["ssl=no-verify", "sets ssl, which Studio does not take"],
      ["sslmode=require&uselibpqcompat=true", "sets uselibpqcompat, which Studio does not take"],
      ["requiressl=1", "sets requiressl, which Studio does not take"],
      ["sslmode=require&sslnegotiation=direct", "sets sslnegotiation, which Studio does not take"],
      ["sslmode=require&sslpassword=x", "sets sslpassword, which Studio does not take"],
      ["sslmode=require&sslcrl=/x", "sets sslcrl, which Studio does not take"],
      ["sslmode=require&sslsni=0", "sets sslsni, which Studio does not take"],
      ["SSLMODE=require", "sets SSLMODE, which Studio does not take"],
      ["ssl%6Dode=allow", "sets sslmode=allow, which Studio does not take"],
      ["sslmode=require&sslmode=disable", "sets sslmode more than once"],
      [`sslmode=require&sslrootcert=${CA_FILE}&sslrootcert=${CA_FILE}`, "sets sslrootcert more than once"],
      [`sslmode=require&sslcert=${CLIENT_CERT_FILE}`, "sets sslcert without sslkey"],
      ["sslmode=require&sslkey=/x", "sets sslkey without sslcert"],
      [`sslmode=disable&sslrootcert=${CA_FILE}`, "sets sslrootcert with sslmode=disable"],
      [`sslmode=no-verify&sslrootcert=${CA_FILE}`, "sets sslrootcert with sslmode=no-verify"],
      [`sslmode=verify-system&sslrootcert=${CA_FILE}`, "sets sslrootcert with sslmode=verify-system"],
      [`sslmode=disable&sslcert=${CLIENT_CERT_FILE}&sslkey=/x`, "sets sslcert with sslmode=disable"],
      [`sslrootcert=${CA_FILE}`, "sets sslrootcert without sslmode"],
      [`sslcert=${CLIENT_CERT_FILE}&sslkey=/x`, "sets sslcert without sslmode"],
    ];
    for (const [query, reason] of refused) {
      const message = refusal(at("db.example.com", query));
      expect({ query, message }).toEqual({ query, message: expect.stringContaining(`${VARIABLE} ${reason}`) });
      expect(message).not.toContain(PASSWORD);
    }
  });

  test("a URL is read as URL parsing reads it, and pg gets that same string", () => {
    // URL parsing drops leading and trailing blanks and control characters, and every tab and line break.
    const cases: Array<[string, string]> = [
      [`${at("db.example.com", "sslmode=require")}\n`, at("db.example.com", "sslmode=require")],
      [`${at("db.example.com", "sslmode=verify-full")}\r\n`, at("db.example.com", "sslmode=verify-full")],
      [`${at("db.example.com", "sslmode=require")} `, at("db.example.com", "sslmode=require")],
      [
        `${at("db.example.com", "application_name=x&sslmode=no-verify")}\n`,
        at("db.example.com", "application_name=x&sslmode=no-verify"),
      ],
      [at("db.example.com", "ssl\tmode=disable"), at("db.example.com", "sslmode=disable")],
      [" /var/run/postgresql app", "/var/run/postgresql app"],
    ];
    for (const [url, normalised] of cases) {
      const connection = pgConnection(VARIABLE, url, {});
      expect({ url, connection }).toEqual({ url, connection: pgConnection(VARIABLE, normalised, {}) });
      expect({ url, read: pgReads(connection.connectionString) }).toEqual({ url, read: pgReads(normalised) });
    }
  });

  test("a refusal quotes a key only when it is written in ASCII and its lower case is a known TLS key name, and an sslmode value only when its lower case is a mode, allow or prefer", () => {
    const tlsKey = `${VARIABLE} sets a TLS key, which Studio does not take: TLS is set with sslmode, sslrootcert, sslcert and sslkey only`;
    const refused: Array<[string, string]> = [
      ["postgresql://u:hunter?sslTail@db.example.com/app", tlsKey],
      ["postgresql://u:hunter?sslTail=x@db.example.com/app", tlsKey],
      ["postgresql://u:hunter?sslTail&x@db.example.com/app", tlsKey],
      ["postgresql://u:hunter?sslTail#x@db.example.com/app", tlsKey],
      // KELVIN SIGN lower-cases to k, so this key's lower case is sslkey: it is not written so, and not quoted.
      ["postgresql://u:hunter@db.example.com/app?ssl\u212Aey=x", tlsKey],
      [
        "postgresql://u:pw@db.example.com/app?sslmode=prefer@hunter2",
        `${VARIABLE} sets an sslmode value, which Studio does not take: use disable, require, verify-ca, verify-full, verify-system or no-verify`,
      ],
      [
        "postgresql://u:pw?sslmode=Hunter2&x@db.example.com/app",
        `${VARIABLE} sets an sslmode value, which Studio does not take: use disable, require, verify-ca, verify-full, verify-system or no-verify`,
      ],
    ];
    for (const [url, message] of refused) {
      expect({ url, message: refusal(url) }).toEqual({ url, message });
      expect(refusal(url).toLowerCase()).not.toContain("hunter");
      expect(refusal(url)).not.toContain("db.example.com");
    }

    const named: Array<[string, string]> = [
      ["SSLMODE=require", "sets SSLMODE, which"],
      ["sslmode=Require", "sets sslmode=Require, which"],
      ["sslmode=prefer", "sets sslmode=prefer, which"],
    ];
    for (const [query, reason] of named) {
      expect(refusal(at("db.example.com", query))).toStartWith(`${VARIABLE} ${reason}`);
    }
  });

  test("a URL that holds nothing once read as URL parsing reads it is refused as empty", () => {
    for (const url of ["", "\n", " \t\r\n"]) {
      expect({ url, message: refusal(url) }).toEqual({ url, message: `${VARIABLE} is empty` });
    }
  });

  test("a TLS key pg would read once Studio takes its own key out is refused", () => {
    // URL parsing drops a control character that ends the string, which ends it once Studio's key is taken out.
    for (const query of [
      "uselibpqcompat\u0000&sslmode=require",
      "requiressl\u001f&sslmode=disable",
      "application_name=x&useLibpqCompat\u000b&sslmode=no-verify",
    ]) {
      expect({ query, message: refusal(at("db.example.com", query)) }).toEqual({
        query,
        message: `${VARIABLE} holds a TLS key Studio cannot read: TLS is set with sslmode, sslrootcert, sslcert and sslkey only`,
      });
    }
  });

  test("a URL that names no host is refused, since Studio reads no PGHOST, and a socket directory in host= is a host", () => {
    const noHost = `${VARIABLE} names no host, and Studio reads no PGHOST: write the host in the URL, such as postgresql://studio@db.example.com/studio, or a unix socket directory as ?host=/var/run/postgresql`;
    for (const url of [
      "postgresql:///studio",
      "postgresql://studio@/studio",
      `postgresql://studio:${PASSWORD}@/studio?sslmode=verify-full`,
      "postgres:///studio?application_name=x&sslmode=disable",
      // URL parsing reads `studio:` as the scheme, so the string names no host.
      `studio:${PASSWORD}@db.example.com:5432/studio`,
      // No scheme of its own, so pg reads it against a base of its own and dials that base's host.
      "studio",
      "?application_name=studio",
      "?sslmode=disable#x",
    ]) {
      expect({ url, message: refusal(url) }).toEqual({ url, message: noHost });
    }
    expect(pgConnection(VARIABLE, "postgresql:///studio?host=/var/run/postgresql", {}).ssl).toBe(OFF);
    expect(pgConnection(VARIABLE, "postgresql:///studio?host=db.example.com", {}).ssl).toEqual(UNCHECKED);
  });

  test("a URL scheme is read as URL parsing reads one: a letter, then letters, digits, +, . or -, then a colon", () => {
    const noHost = `${VARIABLE} names no host, and Studio reads no PGHOST: write the host in the URL, such as postgresql://studio@db.example.com/studio, or a unix socket directory as ?host=/var/run/postgresql`;
    // A colon that a character no scheme holds comes before, or a string that starts with a digit, has no scheme: pg
    // reads the string against a base of its own and dials that base's host.
    for (const url of ["studio?application_name=a:b", "my_db:5432/studio", "1db.example.com:5432/studio"]) {
      expect({ url, message: refusal(url) }).toEqual({ url, message: noHost });
    }
    // A scheme in upper case, one of a single letter, one with a digit, +, . or - after its first letter, and one that a
    // single slash follows, are schemes.
    expect(pgConnection(VARIABLE, "POSTGRESQL://studio@db.example.com/studio", {}).ssl).toEqual(UNCHECKED);
    expect(pgConnection(VARIABLE, "x://studio@db.example.com/studio", {}).ssl).toEqual(UNCHECKED);
    expect(pgConnection(VARIABLE, "pg2+tls.v-1://studio@db.example.com/studio", {}).ssl).toEqual(UNCHECKED);
    expect(pgConnection(VARIABLE, "socket:/var/run/postgresql?db=studio", {}).ssl).toBe(OFF);
  });

  test("a URL of only Studio's TLS keys is refused as naming no host, since Studio reads no PGHOST", () => {
    const onlyTlsKeys = `${VARIABLE} holds only sslmode, sslrootcert, sslcert and sslkey, so it names no host, and Studio reads no PGHOST: write the host, user and database before them, such as postgresql://studio@db.example.com/studio?sslmode=verify-full`;
    for (const url of [
      "?sslmode=disable",
      "?sslmode=require",
      "?sslmode=verify-full&",
      `?sslmode=verify-full&sslrootcert=${CA_FILE}`,
      "?sslmode=no-verify\n",
    ]) {
      expect({ url, message: refusal(url) }).toEqual({ url, message: onlyTlsKeys });
    }
  });

  test("a URL that would end in a blank or control character once Studio takes its keys out is refused", () => {
    const endsInBlank = `${VARIABLE} would end in a blank or control character once Studio takes out sslmode, sslrootcert, sslcert and sslkey, and URL parsing drops what ends a string: remove it or percent-encode it`;
    for (const url of [
      at("db.example.com", "foo\u000b&sslmode=require"),
      at("db.example.com", "password=abc\u0001&sslmode=require"),
      at("db.example.com", "host=db2.internal\u0000&sslmode=require"),
      at("db.example.com", "application_name=x &sslmode=require"),
      // pg keeps the control character here, because the space makes it encode the string first: refused all the same.
      at("db.example.com", "application_name=a b&password=abc\u0001&sslmode=require"),
      `postgresql://studio:${PASSWORD}@db.example.com:5432/app\u0001?sslmode=require`,
    ]) {
      const message = refusal(url);
      expect({ url, message }).toEqual({ url, message: endsInBlank });
      expect(message).not.toContain(PASSWORD);
    }
    // Nothing ends the string: a key that keeps the control character, or a fragment after it.
    const kept = at("db.example.com", "password=abc\u0001&x=1");
    expect(pgConnection(VARIABLE, kept, {}).connectionString).toBe(kept);
    const beforeFragment = pgConnection(
      VARIABLE,
      `${at("db.example.com", "password=abc\u0001&sslmode=require")}#f`,
      {},
    );
    expect(parse(beforeFragment.connectionString).password).toBe("abc\u0001");
  });

  test("pg reads no PGSSLNEGOTIATION, because Studio sets sslnegotiation beside ssl", () => {
    const before = process.env.PGSSLNEGOTIATION;
    process.env.PGSSLNEGOTIATION = "direct";
    try {
      for (const url of [at("localhost"), at("db.example.com", "sslmode=verify-full")]) {
        const client = new Client({ ...pgConnection(VARIABLE, url, {}) });
        const { sslnegotiation } = (client as unknown as { connectionParameters: { sslnegotiation?: string } })
          .connectionParameters;
        expect({ url, sslnegotiation }).toEqual({ url, sslnegotiation: "postgres" });
      }
    } finally {
      if (before === undefined) delete process.env.PGSSLNEGOTIATION;
      else process.env.PGSSLNEGOTIATION = before;
    }
  });

  test("sslrootcert with verify-system is refused because that mode takes no sslrootcert", () => {
    expect(refusal(at("db.example.com", `sslmode=verify-system&sslrootcert=${CA_FILE}`))).toBe(
      "STORAGE_POSTGRES_URL sets sslrootcert with sslmode=verify-system, which takes no sslrootcert",
    );
  });

  test("a string pg cannot parse is refused naming the variable, never the password", () => {
    const message = refusal(`postgresql://studio:${PASSWORD}@db.example.com:notaport/app`);
    expect(message).toBe("STORAGE_POSTGRES_URL is not a connection string pg can read");
  });

  test("sslrootcert, sslcert and sslkey are read by Studio into ca, cert and key", () => {
    const { ssl } = pgConnection(
      VARIABLE,
      at("db.example.com", `sslmode=verify-full&sslrootcert=${CA_FILE}&sslcert=${CLIENT_CERT_FILE}&sslkey=${keyFile}`),
      {},
    );
    expect(ssl).toEqual({
      rejectUnauthorized: true,
      ca: [TLS.ca.trim()],
      cert: TLS.client.cert.trim(),
      key: TLS.client.key,
    });

    // no-verify still presents a client certificate.
    expect(
      pgConnection(
        VARIABLE,
        at("db.example.com", `sslmode=no-verify&sslcert=${CLIENT_CERT_FILE}&sslkey=${keyFile}`),
        {},
      ).ssl,
    ).toEqual({ rejectUnauthorized: false, cert: TLS.client.cert.trim(), key: TLS.client.key });
  });

  test("a file key naming a missing, empty or non-PEM file is refused with the reason, never the password", () => {
    const missing = join(dir, "missing.crt");
    const refused: Array<[string, string]> = [
      [
        `sslmode=verify-full&sslrootcert=${missing}`,
        "names an sslrootcert file Studio does not take: the file cannot be read (ENOENT)",
      ],
      [`sslmode=verify-full&sslrootcert=`, "names an sslrootcert file Studio does not take: the value is empty"],
      [
        `sslmode=verify-full&sslrootcert=${NOT_PEM_FILE}`,
        "names an sslrootcert file Studio does not take: the file holds no -----BEGIN CERTIFICATE----- block",
      ],
      [
        `sslmode=verify-full&sslcert=${NOT_PEM_FILE}&sslkey=${keyFile}`,
        "names an sslcert file Studio does not take: the file holds no -----BEGIN CERTIFICATE----- block",
      ],
      [
        `sslmode=verify-full&sslcert=${CLIENT_CERT_FILE}&sslkey=${missing}`,
        "names an sslkey file Studio does not take: the file cannot be read (ENOENT)",
      ],
      [
        `sslmode=verify-full&sslcert=${CLIENT_CERT_FILE}&sslkey=${CLIENT_CERT_FILE}`,
        "names an sslkey file Studio does not take: the file holds no PEM private key Studio can read without a passphrase",
      ],
    ];
    for (const [query, reason] of refused) {
      const message = refusal(at("db.example.com", query));
      expect({ query, message }).toEqual({ query, message: `${VARIABLE} ${reason}` });
      expect(message).not.toContain(PASSWORD);
    }
  });
});

/** Every option Studio sets on one of its own connections, as the governance pool, the listener and the storage pool do. */
const OWN = {
  max: 4,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  query_timeout: 15000,
  statement_timeout: 10000,
  keepAlive: true,
  application_name: "studio-own",
} as const;

describe("the options Studio sets beside the URL", () => {
  const ownRefusal = (key: string): string =>
    `${VARIABLE} sets ${key}, which Studio sets itself: remove it from the URL`;

  test("a query key that names an option Studio sets is refused naming the variable and the key, never the URL", () => {
    for (const key of Object.keys(OWN)) {
      for (const query of [`${key}=1`, `${key}=`, `x=1&${key}=1`, `${key}=1&sslmode=require`]) {
        const message = refusal(at("db.example.com", query), OWN);
        expect({ query, message }).toEqual({ query, message: ownRefusal(key) });
        expect(message).not.toContain(PASSWORD);
        expect(message).not.toContain("db.example.com");
      }
    }
    // pg decodes the key, and URL parsing drops the control character that ends the string once sslmode is out.
    expect(refusal(at("db.example.com", "statement%5Ftimeout=0"), OWN)).toBe(ownRefusal("statement_timeout"));
    expect(refusal(at("db.example.com", "statement_timeout\u0000&sslmode=require"), OWN)).toBe(
      ownRefusal("statement_timeout"),
    );
    // The first such key in the URL is the one named.
    expect(refusal(at("db.example.com", "query_timeout=1&max=2"), OWN)).toBe(ownRefusal("query_timeout"));
  });

  test("a key Studio does not set for that connection reaches pg as written", () => {
    const storage = at("db.example.com", "application_name=x&statement_timeout=0");
    expect(pgConnection(VARIABLE, storage, { max: 5, idleTimeoutMillis: 30000 }).connectionString).toBe(storage);

    // pg matches a key by its exact name, so another letter case changes nothing Studio sets.
    const otherCase = at("db.example.com", "Statement_Timeout=0");
    const config = pgConnection(VARIABLE, otherCase, OWN);
    expect(config.connectionString).toBe(otherCase);
    const { statement_timeout } = (
      new Client(config) as unknown as { connectionParameters: { statement_timeout?: unknown } }
    ).connectionParameters;
    expect(statement_timeout).toBe(10000);

    // pg reads no query in a string that starts with `/`.
    const socket = "/var/run/postgresql?max=1 app";
    expect(pgConnection(VARIABLE, socket, OWN).connectionString).toBe(socket);
  });

  test("pgConnection returns the options beside the connection it decided", () => {
    expect(pgConnection(VARIABLE, at("db.example.com", "sslmode=verify-full"), OWN)).toEqual({
      ...OWN,
      connectionString: at("db.example.com"),
      ssl: CHECKED,
      sslnegotiation: "postgres",
    });
  });

  test("pg ends with each option Studio sets, whatever other key the URL holds", () => {
    const query = [
      "fallback_application_name=x",
      "options=-c%20statement_timeout%3D0",
      "lock_timeout=1",
      "idle_in_transaction_session_timeout=1",
      "connect_timeout=1",
      "keepalives=0",
      "poolSize=1",
      "min=1",
      "maxUses=1",
      "maxLifetimeSeconds=1",
      "allowExitOnIdle=true",
      "client_encoding=latin1",
      "binary=true",
    ].join("&");
    const config = pgConnection(VARIABLE, at("db.example.com", query), OWN);
    // Neither constructor opens a connection.
    const { options } = new Pool(config) as unknown as { options: Record<string, unknown> };
    expect({
      max: options.max,
      idleTimeoutMillis: options.idleTimeoutMillis,
      connectionTimeoutMillis: options.connectionTimeoutMillis,
      keepAlive: options.keepAlive,
    }).toEqual({ max: 4, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, keepAlive: true });
    const parameters = (new Client(config) as unknown as { connectionParameters: Record<string, unknown> })
      .connectionParameters;
    expect({
      application_name: parameters.application_name,
      statement_timeout: parameters.statement_timeout,
      query_timeout: parameters.query_timeout,
    }).toEqual({ application_name: "studio-own", statement_timeout: 10000, query_timeout: 15000 });
  });
});

describe("the variables pg reads for what the URL leaves out", () => {
  /** The variables with an effect on a connection Studio opens, as docs/STORAGE.md lists them. */
  const PG_VARIABLES = [
    "PGUSER",
    "PGPASSWORD",
    "PGPASSFILE",
    "PGPASS_NO_DEESCAPE",
    "PGDATABASE",
    "PGPORT",
    "PGOPTIONS",
    "PGREPLICATION",
    "PGAPPNAME",
  ];
  /** Read by pg with no effect on the JavaScript client: the startup packet always says UTF8, `binary` comes from the
   * config, and the connect timeout feeds only the native client. */
  const READ_WITHOUT_EFFECT = ["PGBINARY", "PGCLIENT_ENCODING", "PGCONNECT_TIMEOUT"];
  const BARE = "postgresql://db.example.com";

  /** Runs `run` with no `PG` variable but those of `values`, and puts the environment back after it. */
  async function withPgEnvironment(values: Record<string, string>, run: () => Promise<void> | void): Promise<void> {
    const saved = Object.entries(process.env).filter(([name]) => name.startsWith("PG"));
    for (const [name] of saved) delete process.env[name];
    Object.assign(process.env, values);
    try {
      await run();
    } finally {
      for (const name of Object.keys(process.env)) if (name.startsWith("PG")) delete process.env[name];
      for (const [name, value] of saved) process.env[name] = value;
    }
  }

  interface PgClientInternals {
    connectionParameters: { user?: string; database?: string; port?: number; host?: string; password?: string | null };
    getStartupConf(): Record<string, string>;
    /** pg's connect-time step that reads the password file when no password is set (node_modules/pg/lib/client.js). */
    _getPassword(callback: () => void): void;
  }
  const clientOf = (config: object): PgClientInternals => new Client(config) as unknown as PgClientInternals;
  const passwordOf = async (client: PgClientInternals): Promise<string | null | undefined> => {
    await new Promise<void>((resolve) => client._getPassword(resolve));
    return client.connectionParameters.password;
  };
  // The password the variables give, generated so no test value is written as a literal.
  const secret = randomUUID();
  const partsOf = (client: PgClientInternals) => {
    const { user, database, port, host, password } = client.connectionParameters;
    return { user, database, port, host, password };
  };

  test("pg reads these variables for a part the URL leaves out, and never for a part it gives a value", async () => {
    await withPgEnvironment(
      {
        PGUSER: "envuser",
        PGDATABASE: "envdb",
        PGPORT: "7777",
        PGPASSWORD: secret,
        PGHOST: "envhost",
        PGOPTIONS: "-c lock_timeout=1",
        PGREPLICATION: "database",
        PGAPPNAME: "envapp",
      },
      () => {
        const bare = clientOf(pgConnection(VARIABLE, BARE, {}));
        expect(partsOf(bare)).toEqual({
          user: "envuser",
          database: "envdb",
          port: 7777,
          host: "db.example.com",
          password: secret,
        });
        expect(bare.getStartupConf()).toMatchObject({
          options: "-c lock_timeout=1",
          replication: "database",
          application_name: "envapp",
        });

        const written = clientOf(
          pgConnection(
            VARIABLE,
            "postgresql://u:p@db.example.com:6543/app?options=-c%20x%3D1&replication=false&application_name=fromurl",
            {},
          ),
        );
        expect(partsOf(written)).toEqual({
          user: "u",
          database: "app",
          port: 6543,
          host: "db.example.com",
          password: "p",
        });
        expect(written.getStartupConf()).toMatchObject({
          options: "-c x=1",
          replication: "false",
          application_name: "fromurl",
        });

        const named = clientOf(pgConnection(VARIABLE, BARE, { application_name: "studio-own" }));
        expect(named.getStartupConf().application_name).toBe("studio-own");
      },
    );

    // An empty value counts as none.
    await withPgEnvironment(
      {
        PGUSER: "envuser",
        PGDATABASE: "envdb",
        PGPASSWORD: secret,
        PGOPTIONS: "-c lock_timeout=1",
        PGREPLICATION: "database",
        PGAPPNAME: "envapp",
      },
      () => {
        const empty = clientOf(
          pgConnection(VARIABLE, "postgresql://:@db.example.com/?options=&replication=&application_name=", {}),
        );
        expect(partsOf(empty)).toMatchObject({ user: "envuser", database: "envdb", password: secret });
        expect(empty.getStartupConf()).toMatchObject({
          options: "-c lock_timeout=1",
          replication: "database",
          application_name: "envapp",
        });
      },
    );

    // Without PGDATABASE, the database is the user's name.
    await withPgEnvironment({ PGUSER: "envuser" }, () => {
      expect(partsOf(clientOf(pgConnection(VARIABLE, BARE, {}))).database).toBe("envuser");
    });

    // Without a password in the URL or PGPASSWORD, pg reads the file PGPASSFILE names when it connects.
    const passFile = join(dir, "pgpass");
    writeFileSync(passFile, "db.example.com:*:*:*:from-file\n");
    chmodSync(passFile, 0o600);
    await withPgEnvironment({ PGPASSFILE: passFile }, async () => {
      const client = clientOf(pgConnection(VARIABLE, "postgresql://u@db.example.com/app", {}));
      expect(await passwordOf(client)).toBe("from-file");
    });

    // It takes the backslash escapes out of the file's fields unless PGPASS_NO_DEESCAPE is set, even to an empty value.
    writeFileSync(passFile, String.raw`db.example.com:*:*:*:from\\file` + "\n");
    for (const [extra, password] of [
      [{}, String.raw`from\file`],
      [{ PGPASS_NO_DEESCAPE: "" }, String.raw`from\\file`],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each run sets the environment of the process.
      await withPgEnvironment({ PGPASSFILE: passFile, ...extra }, async () => {
        const client = clientOf(pgConnection(VARIABLE, "postgresql://u@db.example.com/app", {}));
        expect(await passwordOf(client)).toBe(password);
      });
    }
  });

  // A drift guard over pg's own reads, not over Studio's code: it fails when a pg upgrade reads a new variable, which
  // the lists above and docs/STORAGE.md then have to name.
  test("drift guard: pg reads no other PG variable for these connections, with or without a password file", async () => {
    const original = process.env;
    const read = new Set<string>();
    const record = (name: string | symbol): void => {
      if (typeof name === "string" && name.startsWith("PG")) read.add(name);
    };
    // One password file that does not exist and one of one line, so a file in the home directory of whoever runs the test
    // is never read, and pg's reading of a file's lines is recorded too.
    const oneLineFile = join(dir, "one-line-pgpass");
    writeFileSync(oneLineFile, "db.example.com:*:*:*:from-file\n");
    chmodSync(oneLineFile, 0o600);
    for (const [passFile, password] of [
      [join(dir, "absent-pgpass"), null],
      [oneLineFile, "from-file"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each run sets the environment of the process.
      await withPgEnvironment({ PGPASSFILE: passFile }, async () => {
        process.env = new Proxy(original, {
          get(target, name) {
            record(name);
            return Reflect.get(target, name);
          },
          has(target, name) {
            record(name);
            return Reflect.has(target, name);
          },
          getOwnPropertyDescriptor(target, name) {
            record(name);
            return Reflect.getOwnPropertyDescriptor(target, name);
          },
        });
        try {
          for (const options of [{}, OWN]) {
            const config = pgConnection(VARIABLE, BARE, options);
            const pool = new Pool(config) as unknown as { options: object };
            for (const client of [clientOf(config), clientOf(pool.options)]) {
              // oxlint-disable-next-line no-await-in-loop -- each client reads the password file in turn.
              expect((await passwordOf(client)) ?? null).toBe(password);
            }
          }
        } finally {
          process.env = original;
        }
      });
    }
    expect(process.env).toBe(original);
    expect([...read].sort()).toEqual([...PG_VARIABLES, ...READ_WITHOUT_EFFECT].sort());
  });

  test("docs/STORAGE.md names each of them", () => {
    const document = readFileSync(join(ROOT, "docs", "STORAGE.md"), "utf8");
    for (const name of [...PG_VARIABLES, "~/.pgpass"]) {
      expect({ name, named: document.includes(`\`${name}\``) }).toEqual({ name, named: true });
    }
  });
});

describe("the parser Studio reads the URL with", () => {
  test("is the copy pg runs, and the server build loads one module instance of it for both", () => {
    const fromRoot = createRequire(join(ROOT, "package.json"));
    const fromPg = createRequire(fromRoot.resolve("pg"));
    expect(realpathSync(fromRoot.resolve("pg-connection-string"))).toBe(
      realpathSync(fromPg.resolve("pg-connection-string")),
    );

    const externals = /serverExternalPackages:\s*\[([^\]]*)\]/.exec(
      readFileSync(join(ROOT, "next.config.ts"), "utf8"),
    )?.[1];
    expect(externals).toContain('"pg"');
    expect(externals).toContain('"pg-connection-string"');
  });
});
