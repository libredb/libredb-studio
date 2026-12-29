/**
 * The connection string and the TLS setting of each PostgreSQL connection Studio opens for itself: the storage pool,
 * the governance pool and the governance listener. docs/STORAGE.md (PostgreSQL) states what each `sslmode` gives.
 *
 * pg merges the query keys of a connection string over the options it is given, and a pg release can change what it
 * makes of a TLS key. So Studio alone decides: it reads `sslmode`, `sslrootcert`, `sslcert` and `sslkey` itself,
 * removes them from the string pg gets, refuses every other TLS key, and always sets `ssl` and `sslnegotiation`, so
 * neither `PGSSLMODE` nor `PGSSLNEGOTIATION` is read. A key that names an option the caller sets beside the URL is
 * refused too, since pg would read the string's value over that option, and an empty value as none at all. Every other
 * key reaches pg exactly as written: a string that would end in a blank or control character once those four keys are
 * out, which URL parsing drops, is refused.
 *
 * Studio reads no `PGHOST`, which pg reads for a string that names no host, and pg reads a string with no scheme
 * against a base of its own. So a string that names no host, starts with neither a scheme such as `postgresql://` nor
 * `/`, or holds only those four keys is refused; a unix socket directory in `host=` names a host, and so does a string
 * that starts with `/`, such as `/var/run/postgresql studio`, which pg reads as a socket directory and a database,
 * with no keys.
 *
 * Without `sslmode`, the host pg connects to decides, read with pg's own parser from the string pg gets: a local host
 * gets no TLS, any other host TLS without checks. `127.` makes a host local only in an IPv4 address written in full.
 *
 * Studio first removes what URL parsing removes from its input: leading and trailing control characters and blanks,
 * and every tab and line break. It reads that string and hands pg the same, so a value read from a file with a trailing
 * line break reads as written, and Studio and pg read one string. A URL of only blanks and control characters is
 * refused as empty.
 *
 * A refusal names the variable and the fix, and never quotes the URL, which carries the password: it quotes a key only
 * when it is written in ASCII letters and `_` and its lower case is a TLS key name below, or when it is the name of an
 * option the caller sets, and an `sslmode` value only when its lower case is one of the six modes, `allow` or `prefer`.
 */
import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import type { ConnectionOptions } from "node:tls";
import type { ClientConfig } from "pg";
import { parse } from "pg-connection-string";
import { readCertificateFile } from "@/lib/db/trust-material";

/** The string pg may parse, with no TLS key in it, the one `ssl` option Studio decided and pg's TLS negotiation. */
export interface PgConnection {
  readonly connectionString: string;
  readonly ssl: false | ConnectionOptions;
  readonly sslnegotiation: NonNullable<ClientConfig["sslnegotiation"]>;
}

/** The options a caller sets beside the URL: none may name what pgConnection decides itself. */
type OwnOptions = Readonly<Record<string, unknown>> & { readonly [K in keyof PgConnection]?: never };

const MODES = new Set(["disable", "require", "verify-ca", "verify-full", "verify-system", "no-verify"]);
const MODES_SENTENCE = "use disable, require, verify-ca, verify-full, verify-system or no-verify";
/** The modes that check the certificate against the trust `sslrootcert` names when it is set. */
const ROOTCERT_MODES = new Set<string | undefined>(["require", "verify-ca", "verify-full"]);
const FILE_KEYS = ["sslrootcert", "sslcert", "sslkey"] as const;
const READ_KEYS = new Set<string>(["sslmode", ...FILE_KEYS]);
const TLS_KEYS_SENTENCE = "TLS is set with sslmode, sslrootcert, sslcert and sslkey only";
const NO_HOST =
  "names no host, and Studio reads no PGHOST: write the host in the URL, such as postgresql://studio@db.example.com/studio, or a unix socket directory as ?host=/var/run/postgresql";
const ONLY_TLS_KEYS =
  "holds only sslmode, sslrootcert, sslcert and sslkey, so it names no host, and Studio reads no PGHOST: write the host, user and database before them, such as postgresql://studio@db.example.com/studio?sslmode=verify-full";
const ENDS_IN_BLANK =
  "would end in a blank or control character once Studio takes out sslmode, sslrootcert, sslcert and sslkey, and URL parsing drops what ends a string: remove it or percent-encode it";
/** A URL scheme, as URL parsing reads one: without it, the string is read against a base. */
const SCHEME = /^[A-Za-z][A-Za-z\d+.-]*:/;
/** The TLS key names a refusal may quote, in lower case: any other key could hold part of the password or host. */
const KNOWN_TLS_KEYS = new Set([
  "ssl",
  "sslmode",
  "sslcert",
  "sslkey",
  "sslrootcert",
  "sslpassword",
  "sslcrl",
  "sslcrldir",
  "sslsni",
  "sslcompression",
  "sslcertmode",
  "sslnegotiation",
  "ssl_min_protocol_version",
  "ssl_max_protocol_version",
  "requiressl",
  "uselibpqcompat",
]);
/** The `sslmode` values a refusal may quote, in lower case. */
const KNOWN_MODES = new Set([...MODES, "allow", "prefer"]);

const LOCAL_HOSTS = new Set([
  "localhost",
  "::1",
  "[::1]",
  "host.docker.internal",
  "docker.for.mac.localhost",
  "docker.for.win.localhost",
  "gateway.docker.internal",
]);

/** A key pg, or a later pg, reads as a TLS setting. */
function isTlsKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.startsWith("ssl") || lower === "uselibpqcompat" || lower === "requiressl";
}

/** A loopback name, an IPv4 loopback address written in full, or a unix socket directory. */
function isLocalHost(host: string): boolean {
  const name = host.toLowerCase();
  return LOCAL_HOSTS.has(name) || (isIPv4(name) && name.startsWith("127.")) || name.startsWith("/");
}

/** A key a refusal may quote: written in ASCII letters and `_`, with a known TLS key name as its lower case. */
function isQuotableKey(key: string): boolean {
  return /^[A-Za-z_]+$/.test(key) && KNOWN_TLS_KEYS.has(key.toLowerCase());
}

/**
 * Where the query of `url` lies, as pg reads it: from the first `?` to the first `#` after it. pg reads a string that
 * starts with `/` as a socket directory and a database, with no query, and a `#` before any `?` starts the fragment.
 */
function querySpan(url: string): { start: number; end: number } | undefined {
  if (url.startsWith("/")) return undefined;
  const question = url.indexOf("?");
  const hash = url.indexOf("#");
  if (question === -1 || (hash !== -1 && hash < question)) return undefined;
  return { start: question + 1, end: hash === -1 ? url.length : hash };
}

/** What URL parsing removes from its input: leading and trailing C0 controls and spaces, every tab and line break. */
function asUrlParsingReads(url: string): string {
  let start = 0;
  let end = url.length;
  while (start < end && url.charCodeAt(start) <= 0x20) start += 1;
  while (end > start && url.charCodeAt(end - 1) <= 0x20) end -= 1;
  return url.slice(start, end).replace(/[\t\n\r]/g, "");
}

export function pgConnection<O extends OwnOptions>(variable: string, written: string, options: O): O & PgConnection {
  const refuse = (reason: string): never => {
    throw new Error(`${variable} ${reason}`);
  };
  const url = asUrlParsingReads(written);
  if (url === "") refuse("is empty");

  // Each `&`-separated part of the query, decoded as URL parsing decodes it; the parts Studio reads are taken out.
  const span = querySpan(url);
  const read = new Map<string, string>();
  const kept: string[] = [];
  for (const part of span === undefined ? [] : url.slice(span.start, span.end).split("&")) {
    // The leading `&` keeps a `?` at the start of the part in the key, where URL parsing keeps it.
    const [entry] = new URLSearchParams(`&${part}`);
    if (entry !== undefined && READ_KEYS.has(entry[0])) {
      if (read.has(entry[0])) refuse(`sets ${entry[0]} more than once`);
      read.set(entry[0], entry[1]);
      continue;
    }
    if (entry !== undefined && isTlsKey(entry[0])) {
      const shown = isQuotableKey(entry[0]) ? entry[0] : "a TLS key";
      refuse(`sets ${shown}, which Studio does not take: ${TLS_KEYS_SENTENCE}`);
    }
    kept.push(part);
  }

  const mode = read.get("sslmode");
  if (mode !== undefined && !MODES.has(mode)) {
    const shown = KNOWN_MODES.has(mode.toLowerCase()) ? `sslmode=${mode}` : "an sslmode value";
    refuse(`sets ${shown}, which Studio does not take: ${MODES_SENTENCE}`);
  }
  const withoutMode = FILE_KEYS.find((key) => mode === undefined && read.has(key));
  if (withoutMode !== undefined) refuse(`sets ${withoutMode} without sslmode: add sslmode=verify-full`);
  const [rootcert, cert, key] = FILE_KEYS.map((name) => read.get(name));
  if (cert !== undefined && key === undefined) refuse("sets sslcert without sslkey");
  if (key !== undefined && cert === undefined) refuse("sets sslkey without sslcert");
  if (rootcert !== undefined && !ROOTCERT_MODES.has(mode)) {
    const reason = mode === "verify-system" ? "takes no sslrootcert" : "checks no certificate";
    refuse(`sets sslrootcert with sslmode=${mode}, which ${reason}`);
  }
  if (cert !== undefined && mode === "disable") refuse("sets sslcert with sslmode=disable, which opens no TLS");

  const query = kept.join("&");
  const connectionString =
    span === undefined || read.size === 0
      ? url
      : `${url.slice(0, span.start - 1)}${query === "" ? "" : `?${query}`}${url.slice(span.end)}`;
  if (connectionString === "") refuse(ONLY_TLS_KEYS);

  // pg's own reading of the string it gets: the host it connects to, and the proof that pg reads no TLS key in it.
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(connectionString);
  } catch {
    return refuse("is not a connection string pg can read");
  }
  if (Object.keys(parsed).some(isTlsKey)) refuse(`holds a TLS key Studio cannot read: ${TLS_KEYS_SENTENCE}`);
  // An option Studio sets itself: pg reads the string's value over it, and an empty value as none at all.
  const own = Object.keys(parsed).find((key) => Object.hasOwn(options, key));
  if (own !== undefined) refuse(`sets ${own}, which Studio sets itself: remove it from the URL`);
  // URL parsing drops what ends the string, which Studio's taking its keys out can leave there.
  if (connectionString.charCodeAt(connectionString.length - 1) <= 0x20) refuse(ENDS_IN_BLANK);
  // pg reads a string with no scheme against a base of its own, `postgres://base`, and one that names no host as PGHOST
  // or localhost; Studio reads neither, so the host is the one the string names.
  const host = SCHEME.test(connectionString) || connectionString.startsWith("/") ? parsed.host : undefined;
  if (!host) return refuse(NO_HOST);

  const sslnegotiation = "postgres";
  if (mode === undefined) {
    const ssl = isLocalHost(host) ? false : { rejectUnauthorized: false };
    return { ...options, connectionString, ssl, sslnegotiation };
  }
  if (mode === "disable") return { ...options, connectionString, ssl: false, sslnegotiation };
  const files: ConnectionOptions = {};
  if (rootcert !== undefined) files.ca = [...certificateFile(refuse, "sslrootcert", rootcert)];
  if (cert !== undefined) files.cert = certificateFile(refuse, "sslcert", cert).join("\n");
  if (key !== undefined) files.key = privateKeyFile(refuse, key);
  return { ...options, connectionString, ssl: { rejectUnauthorized: mode !== "no-verify", ...files }, sslnegotiation };
}

/** The certificate blocks of the file a file key names, read and refused as the NODE_EXTRA_CA_CERTS file is. */
function certificateFile(refuse: (reason: string) => never, name: string, path: string): readonly string[] {
  if (path === "") refuse(`names an ${name} file Studio does not take: the value is empty`);
  const setting = readCertificateFile(path);
  if ("invalid" in setting) return refuse(`names an ${name} file Studio does not take: ${setting.invalid.reason}`);
  return setting.material.certificates;
}

/** The PEM private key of the file `sslkey` names, refused when it cannot be read or holds none. */
function privateKeyFile(refuse: (reason: string) => never, path: string): string {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    return refuse(`names an sslkey file Studio does not take: the file cannot be read (${code})`);
  }
  try {
    createPrivateKey(content);
  } catch {
    refuse(
      "names an sslkey file Studio does not take: the file holds no PEM private key Studio can read without a passphrase",
    );
  }
  return content;
}
