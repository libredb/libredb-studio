/**
 * The fixture server kit under tests/fixtures/docker/ and the package's one writer, held to the rules of the Oxia
 * delivery design (SB3-5.1 to SB3-5.3, SB3-5.9).
 *
 * The seed is the Oxia CLI only, inside the Oxia image, so the kit holds no Node package and no lockfile, no
 * certificate, key or token, and no seeded value reaches the server's 64 MiB WAL segment; seed.sh writes each key of a
 * set once, its marker last, after its wipe, and the README's table names every key with its writer. The third block
 * holds `tests/live/oxia-seed-raw.ts`, the one file of the package that writes to an Oxia server: its fixed targets,
 * the marker check before any write, its keys against the README's table, and that no other `tests/live/oxia-*.ts`
 * file names a write, nor keeps state under the system's temporary directory.
 *
 * Moved from Studio's tests/unit/db/oxia/live-environment.test.ts with its titles and assertions kept, their paths now
 * the package's. The compose services themselves are Studio's database-compose.yml, which a package does not read: the
 * titles that read them stay with stage 4's live run, which brings the services up.
 *
 * Each rule is a pure function from the parsed fixtures to a list of findings, so it is proven both ways: the real
 * tree gives none, and a planted copy with one fault gives the finding that names it.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const KIT = "tests/fixtures/docker";
const OXIA_DIR = path.join(PACKAGE, KIT);

interface OxiaFixtures {
  /** tests/fixtures/docker/<name> to its text. */
  readonly files: Readonly<Record<string, string>>;
}

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };

function loadFixtures(): OxiaFixtures {
  const files = Object.fromEntries(
    readdirSync(OXIA_DIR).map((name) => [name, readFileSync(path.join(OXIA_DIR, name), "utf8")]),
  );
  return { files };
}

/** A deep copy with one change, for the planted half of each rule. */
function planted(fixtures: OxiaFixtures, change: (draft: Mutable<OxiaFixtures>) => void): OxiaFixtures {
  const draft = structuredClone(fixtures) as Mutable<OxiaFixtures>;
  change(draft);
  return draft;
}

/** The compose services the README names: the servers, then the one-shots. */
const SERVICES = [
  "oxia",
  "oxia-natural",
  "oxia-natural-blind",
  "oxia-017",
  "oxia-auth",
  "oxia-cluster-coordinator",
  "oxia-cluster-1",
  "oxia-cluster-2",
  "oxia-cluster-3",
  "oxia-seed",
  "oxia-natural-seed",
  "oxia-017-seed",
  "oxia-auth-certs",
];

const WAL_SEGMENT_BYTES = 64 * 1024 * 1024;
const OVER_CAP_BYTES = 17 * 1024 * 1024;

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Rule 14.
function secretFindings(fixtures: OxiaFixtures): string[] {
  const findings: string[] = [];
  for (const [name, text] of Object.entries(fixtures.files)) {
    if (/\.(pem|crt|key|csr|jwt|srl)$/.test(name)) findings.push(`${KIT}/${name} is a certificate, key or token`);
    if (text.includes("-----BEGIN")) findings.push(`${KIT}/${name} holds a PEM block`);
    if (/eyJ[A-Za-z0-9_-]{10,}\./.test(text)) findings.push(`${KIT}/${name} holds a JWT`);
  }
  return findings;
}

const LOCKFILES = new Set([
  "package.json",
  "package-lock.json",
  "bun.lock",
  "bun.lockb",
  "yarn.lock",
  "pnpm-lock.yaml",
]);

// Rule 15.
function nodeFindings(fixtures: OxiaFixtures): string[] {
  return [
    ...Object.keys(fixtures.files)
      .filter((name) => LOCKFILES.has(name))
      .map((name) => `${KIT}/${name} is a Node package file`),
  ];
}

/** Every byte count seed.sh passes to its pattern helper. */
function patternSizes(seed: string): number[] {
  return [...seed.matchAll(/\bpattern (\d+)\b/g)].map((match) => Number(match[1]));
}

// Rule 16.
function walBoundFindings(fixtures: OxiaFixtures): string[] {
  const sizes = patternSizes(fixtures.files["seed.sh"] ?? "");
  const findings = sizes
    .filter((size) => size >= WAL_SEGMENT_BYTES)
    .map((size) => `seed.sh writes a value of ${size} bytes, at or past the server's 64 MiB WAL segment`);
  if (Math.max(...sizes) !== OVER_CAP_BYTES) findings.push(`the largest seeded value is ${Math.max(...sizes)} bytes`);
  return findings;
}

/** Asserts that a rule finds nothing on the real tree. */
function clean(findings: readonly string[]): void {
  expect(findings).toEqual([]);
}

/** Asserts that one finding names every needle. */
function finds(findings: readonly string[], ...needles: string[]): void {
  expect({ findings, named: findings.some((finding) => needles.every((needle) => finding.includes(needle))) }).toEqual({
    findings,
    named: true,
  });
}

const real = loadFixtures();

describe("the files of tests/fixtures/docker", () => {
  test("no certificate, key or token is committed under tests/fixtures/docker", () => {
    clean(secretFindings(real));
    const certificate = planted(real, (draft) => {
      draft.files["ca.crt"] = "";
    });
    finds(secretFindings(certificate), `${KIT}/ca.crt`);
    const token = planted(real, (draft) => {
      draft.files["README.md"] += "\neyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln\n";
    });
    finds(secretFindings(token), "README.md holds a JWT");
    const pem = planted(real, (draft) => {
      draft.files["certs.sh"] += "\n-----BEGIN PRIVATE KEY-----\n";
    });
    finds(secretFindings(pem), "certs.sh holds a PEM block");
  });

  test("tests/fixtures/docker holds no package.json and no lockfile", () => {
    clean(nodeFindings(real));
    const packaged = planted(real, (draft) => {
      draft.files["package.json"] = "{}";
    });
    finds(nodeFindings(packaged), `${KIT}/package.json`);
  });

  test("no seeded value reaches the server's 64 MiB WAL segment", () => {
    clean(walBoundFindings(real));
    expect(Math.max(...patternSizes(real.files["seed.sh"]))).toBe(OVER_CAP_BYTES);
    const reaching = planted(real, (draft) => {
      draft.files["seed.sh"] = draft.files["seed.sh"].replace(`pattern ${OVER_CAP_BYTES}`, "pattern 67108864");
    });
    finds(walBoundFindings(reaching), "67108864 bytes");
  });
});

type SeedSet = "full" | "small" | "blind";
const SETS: readonly SeedSet[] = ["full", "small", "blind"];
const MARKER = "/libredb-fixture/seeded";
const RAW_WRITER = "tests/live/oxia-seed-raw.ts";

interface Write {
  readonly key: string;
  readonly value?: string;
  readonly partition?: string;
  /** The index of the script line that writes it. */
  readonly line: number;
}

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/** The bytes of a printf format with only `\t` and three-digit octal escapes, decoded as UTF-8. */
function printfText(format: string): string {
  const bytes: number[] = [];
  for (const [, octal, tab, plain] of format.matchAll(/\\([0-7]{3})|(\\t)|([^\\]+)/g)) {
    if (octal !== undefined) bytes.push(Number.parseInt(octal, 8));
    else if (tab !== undefined) bytes.push(9);
    else bytes.push(...utf8.encode(plain));
  }
  return strictUtf8.decode(Uint8Array.from(bytes));
}

const QUOTED = String.raw`'([^']*)'|"([^"$\\` + "`" + String.raw`]*)"`;

/** A single-quoted literal, or a double-quoted one with no expansion or escape left in it. */
function literal(single: string | undefined, double: string | undefined): string {
  return single ?? double ?? "";
}

/** One write call of seed.sh, by forms 1 to 3 of the task's line grammar, or undefined. */
function parseWrite(text: string, line: number): Write | undefined {
  const put = new RegExp(`^put (?:${QUOTED}) (?:${QUOTED})$`).exec(text);
  if (put !== null) return { key: literal(put[1], put[2]), value: literal(put[3], put[4]), line };
  const empty = new RegExp(`^put_empty (?:${QUOTED})$`).exec(text);
  if (empty !== null) return { key: literal(empty[1], empty[2]), value: "", line };
  const stdin = /^.+ \| put_stdin '([^']*)'$/.exec(text);
  if (stdin !== null) return { key: stdin[1], line };
  const partitioned = new RegExp(`^put_p (?:${QUOTED}) (?:${QUOTED}) (?:${QUOTED})$`).exec(text);
  if (partitioned !== null)
    return {
      partition: literal(partitioned[1], partitioned[2]),
      key: literal(partitioned[3], partitioned[4]),
      value: literal(partitioned[5], partitioned[6]),
      line,
    };
  const escaped = /^put "\$\(printf '([^'%]*)'\)" '([^']*)'$/.exec(text);
  if (escaped !== null) return { key: printfText(escaped[1]), value: escaped[2], line };
  const long = /^put "\/odd\/long\/\$\(pattern (\d+) \| tr x k\)" '([^']*)'$/.exec(text);
  if (long !== null) return { key: `/odd/long/${"k".repeat(Number(long[1]))}`, value: long[2], line };
  return undefined;
}

/** The lines of a shell function `<name>() { ... }`, without blank lines and comments. */
function functionLines(seed: string, name: string): string[] {
  const found = new RegExp(String.raw`^${name}\(\) \{\n([\s\S]*?)^\}`, "m").exec(seed);
  if (found === null) throw new Error(`seed.sh has no function ${name}`);
  return found[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** Every write of one set, in order, by the line grammar of seed.sh; a line that matches no form throws. */
function writes(seed: string, set: SeedSet): Write[] {
  const found: Write[] = [];
  functionLines(seed, `seed_${set}`).forEach((text, line) => {
    if (text.startsWith("wipe ")) return;
    const loop = /^for i in ([^;]+); do (.+); done$/.exec(text);
    const counted =
      /^i=0; while \[ "\$i" -lt (\d+) \]; do put "\$\(printf -- '([^']*)' "\$i"\)" '([^']*)'; i=\$\(\(i \+ 1\)\); done$/.exec(
        text,
      );
    if (loop !== null) {
      for (const word of loop[1].split(" ")) {
        const write = parseWrite(loop[2].replaceAll("$i", word), line);
        if (write === undefined) throw new Error(`seed.sh: a loop body matches no write form: ${text}`);
        found.push(write);
      }
    } else if (counted !== null) {
      const [, count, format, value] = counted;
      const width = /^(.*)%0(\d)d$/.exec(format);
      if (width === null) throw new Error(`seed.sh: a counted loop with an unread format: ${text}`);
      for (let i = 0; i < Number(count); i++)
        found.push({ key: width[1] + String(i).padStart(Number(width[2]), "0"), value, line });
    } else {
      const write = parseWrite(text, line);
      if (write === undefined) throw new Error(`seed.sh: a line of seed_${set} matches no write form: ${text}`);
      found.push(write);
    }
  });
  return found;
}

/** The distinct keys one set writes, in the order of their first write. */
function seededKeys(seed: string, set: SeedSet): string[] {
  return [...new Set(writes(seed, set).map((write) => write.key))];
}

interface ReadmeRow {
  readonly keys: readonly string[];
  readonly writer: string;
}

interface ReadmeSet {
  readonly stated: { readonly total: number; readonly seed: number; readonly raw: number } | undefined;
  readonly rows: readonly ReadmeRow[];
}

function count(text: string): number {
  return Number(text.replaceAll(",", ""));
}

/** The bytes of a hex list, `00 0a`, as one character each. */
function hexBytes(hex: string): number[] {
  return (hex.replace(/\s/g, "").match(/../g) ?? []).map((byte) => Number.parseInt(byte, 16));
}

/** The keys one key cell of the README's table names. */
function cellKeys(cell: string): string[] {
  const family = /^`([^`]+?)(\d+)` to `([^`]+?)(\d+)`, [\d,]+ keys$/.exec(cell);
  if (family !== null) {
    const [, prefix, first, , last] = family;
    const keys: string[] = [];
    for (let i = Number(first); i <= Number(last); i++) keys.push(prefix + String(i).padStart(first.length, "0"));
    return keys;
  }
  const repeated = /^`([^`]+)` followed by ([\d,]+) `(.)`$/.exec(cell);
  if (repeated !== null) return [repeated[1] + repeated[3].repeat(count(repeated[2]))];
  const withBytes = /^`([^`]+)` followed by the bytes `([0-9a-f ]+)`(?: and `([^`]+)`)?$/.exec(cell);
  if (withBytes !== null) {
    const [, before, hex, after] = withBytes;
    return [
      strictUtf8.decode(Uint8Array.from([...utf8.encode(before), ...hexBytes(hex), ...utf8.encode(after ?? "")])),
    ];
  }
  const plain = /^`([^`]+)`$/.exec(cell);
  if (plain !== null) return [plain[1]];
  throw new Error(`README: a key cell in no form: ${cell}`);
}

/** The table of one set under `## The seeded keys`, and the counts the sentence before it states. */
function readmeSet(readme: string, set: SeedSet): ReadmeSet {
  const heading = `### ${set}\n`;
  const start = readme.indexOf(heading);
  if (start === -1) throw new Error(`README has no section ${heading}`);
  const rest = readme.slice(start + heading.length);
  const end = rest.search(/^##/m);
  const section = end === -1 ? rest : rest.slice(0, end);
  const sentence = new RegExp(
    `^\`${set}\` holds ([\\d,]+) keys: ([\\d,]+) from \`seed\\.sh\` and ([\\d,]+) from \`tests/live/oxia-seed-raw\\.ts\`\\.$`,
    "m",
  ).exec(section);
  const rows = section
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) => {
      const cells = line.split(" | ").map((cell) => cell.replace(/^\| /, "").replace(/ \|$/, ""));
      return { keys: cellKeys(cells[0]), writer: cells[2]?.replaceAll("`", "") ?? "" };
    });
  return {
    stated:
      sentence === null ? undefined : { total: count(sentence[1]), seed: count(sentence[2]), raw: count(sentence[3]) },
    rows,
  };
}

function keysBy(set: ReadmeSet, writer: string): string[] {
  return set.rows.filter((row) => row.writer === writer).flatMap((row) => row.keys);
}

// Rule 17.
function keyTableFindings(fixtures: OxiaFixtures): string[] {
  const findings: string[] = [];
  const seed = fixtures.files["seed.sh"];
  for (const set of SETS) {
    const all = writes(seed, set);
    const lines = new Map<string, Set<number>>();
    for (const write of all) lines.set(write.key, (lines.get(write.key) ?? new Set()).add(write.line));
    for (const [key, where] of lines)
      if (where.size > 1) findings.push(`seed.sh writes ${JSON.stringify(key)} of ${set} on ${where.size} lines`);
    const table = readmeSet(fixtures.files["README.md"], set);
    for (const row of table.rows)
      if (row.writer !== "seed.sh" && row.writer !== RAW_WRITER)
        findings.push(`the ${set} row ${JSON.stringify(row.keys[0])} names the writer ${row.writer}`);
    const seeded = seededKeys(seed, set);
    const listed = keysBy(table, "seed.sh");
    if (!same([...listed].sort(), [...seeded].sort()))
      findings.push(`the README's ${set} table does not name the keys seed.sh writes`);
    const raw = keysBy(table, RAW_WRITER);
    const rows = { total: listed.length + raw.length, seed: listed.length, raw: raw.length };
    if (!same(table.stated, rows))
      findings.push(
        `the README states ${JSON.stringify(table.stated)} for ${set}, its rows hold ${JSON.stringify(rows)}`,
      );
    if (new Set([...listed, ...raw]).size !== rows.total) findings.push(`the README's ${set} table names a key twice`);
  }
  return findings;
}

const BULK_KEYS = Array.from({ length: 20_000 }, (_, i) => `/bulk/key-${String(i).padStart(5, "0")}`);
const NUL_KEYS = ["/nul/a\u0000b", "/nul/\u0000", "a\u0000"];
const RAW_KEYS: Readonly<Record<SeedSet, readonly string[]>> = {
  full: [...NUL_KEYS, ...BULK_KEYS],
  small: NUL_KEYS,
  blind: [],
};

// Rule 18.
function rawKeyFindings(fixtures: OxiaFixtures): string[] {
  return SETS.filter((set) => {
    const raw = keysBy(readmeSet(fixtures.files["README.md"], set), RAW_WRITER);
    return !same([...raw].sort(), [...RAW_KEYS[set]].sort());
  }).map((set) => `the README's ${set} table does not name the raw seeder's keys`);
}

const SPEC_KEYS = [
  // Pulsar subtree with empty parents (OxiaMetadataStore.createParents)
  "/admin",
  "/admin/policies",
  "/admin/policies/public",
  "/admin/policies/public/default",
  "/admin/clusters",
  "/admin/clusters/standalone",
  "/admin/partitioned-topics",
  "/admin/partitioned-topics/public",
  "/admin/partitioned-topics/public/default",
  "/admin/partitioned-topics/public/default/persistent",
  "/admin/partitioned-topics/public/default/persistent/orders",
  "/managed-ledgers",
  "/managed-ledgers/public",
  "/managed-ledgers/public/default",
  "/managed-ledgers/public/default/persistent",
  "/managed-ledgers/public/default/persistent/orders-partition-0",
  "/managed-ledgers/public/default/persistent/orders-partition-1",
  "/managed-ledgers/public/default/persistent/orders-partition-2",
  "/loadbalance",
  "/loadbalance/brokers",
  "/loadbalance/brokers/broker-1:8080",
  "/ledgers",
  "/ledgers/LAYOUT",
  "/ledgers/available",
  "/ledgers/available/bookie-1:3181",
  "/schemas",
  "/schemas/public",
  "/schemas/public/default",
  "/schemas/public/default/orders",
  // the orphan subtree: no parent keys
  "/orphan/a/b/c/leaf-1",
  "/orphan/a/b/c/leaf-2",
  "/orphan/x/y",
  // ordering probes
  "/a",
  "/a/b",
  "/a/b/c",
  "/a/bb",
  "/a/b/",
  "/a/c",
  "/ab",
  "/b",
  "/b/c",
  "/a/b/c/d",
  "/z",
  // keys ending in //
  "/trail//",
  "/trail/x//",
  "/odd//",
  // flat keys
  "config",
  "feature-flag.dark-mode",
  "user:42",
  "zz-last-flat",
  // odd keys
  "/odd/with space",
  "/odd/100%",
  "/odd/tab\tkey",
  '/odd/"quoted"',
  "/odd/back\\slash",
  "/odd/emoji-\u{1F642}",
  "/odd/max-\u{10FFFF}",
  `/odd/long/${"k".repeat(4000)}`,
  // values
  "/values/json",
  "/values/json-int64",
  "/values/text-utf8",
  "/values/text-c0",
  "/values/binary-non-utf8",
  "/values/protobuf-like",
  "/values/empty",
  "/values/text-100KiB",
  "/values/pattern-5MiB",
  "/values/pattern-5MiB-b",
  "/values/over-cap",
  "/versions/counter",
  "/pk/tenant-a/1",
  "/pk/tenant-a/2",
  "/pk/tenant-a/3",
  MARKER,
];
const SMALL_KEYS = [
  "/a",
  "/a/b",
  "/a/b/c",
  "/a/bb",
  "/a/b/",
  "/a/c",
  "/ab",
  "/b",
  "/b/c",
  "/a/b/c/d",
  "/z",
  "/trail//",
  "/trail/x//",
  "/odd//",
  "config",
  "feature-flag.dark-mode",
  "user:42",
  "zz-last-flat",
  "-dash",
  ".dot",
  "!bang",
  MARKER,
];
const BLIND_KEYS = [
  ...Array.from({ length: 600 }, (_, i) => `-k${String(i).padStart(4, "0")}`),
  "-a/b",
  "-a/bb",
  "-a/c",
  ".b/x",
  MARKER,
];
const ORPHAN_PARENTS = ["/orphan", "/orphan/a", "/orphan/a/b", "/orphan/a/b/c", "/orphan/x"];

// Rule 19.
function keyClassFindings(fixtures: OxiaFixtures): string[] {
  const seed = fixtures.files["seed.sh"];
  const full = new Set(seededKeys(seed, "full"));
  const small = new Set(seededKeys(seed, "small"));
  return [
    ...SPEC_KEYS.filter((key) => !full.has(key)).map((key) => `full does not seed ${JSON.stringify(key)}`),
    ...SMALL_KEYS.filter((key) => !small.has(key)).map((key) => `small does not seed ${JSON.stringify(key)}`),
    ...ORPHAN_PARENTS.filter((key) => full.has(key)).map((key) => `full seeds the orphan's parent ${key}`),
    ...(same(seededKeys(seed, "blind"), BLIND_KEYS) ? [] : ["blind is not the blind-spot keyset"]),
  ];
}

// Rule 20.
function markerFindings(fixtures: OxiaFixtures): string[] {
  const findings: string[] = [];
  for (const set of SETS) {
    const all = writes(fixtures.files["seed.sh"], set);
    const last = all.at(-1);
    if (last?.key !== MARKER || last.value !== set) findings.push(`the last write of ${set} is not the marker ${set}`);
    if (all.filter((write) => write.key === MARKER).length !== 1)
      findings.push(`${set} writes the marker more than once`);
  }
  return findings;
}

const WIPES: Readonly<Record<SeedSet, string>> = {
  full: String.raw`wipe "$(printf '/%.0s' $(seq 1 201))~"`,
  small: String.raw`wipe "$(printf '\364\217\277\277')"`,
  blind: String.raw`wipe "$(printf '\364\217\277\277')"`,
};

// Rule 21.
function wipeFindings(fixtures: OxiaFixtures): string[] {
  const seed = fixtures.files["seed.sh"];
  const findings: string[] = [];
  for (const set of SETS) {
    const lines = functionLines(seed, `seed_${set}`);
    if (lines[0] !== WIPES[set]) findings.push(`seed_${set} does not begin with its wipe`);
    // `writes` passes over a wipe line, so a second wipe would delete keys the table still lists.
    if (lines.slice(1).some((line) => line.startsWith("wipe "))) findings.push(`seed_${set} wipes again after a write`);
    for (const key of seededKeys(seed, set).filter((name) => name.startsWith("__oxia/")))
      findings.push(`${set} writes the internal key ${key}`);
  }
  return findings;
}

// Rule 22.
function versionAndPartitionFindings(fixtures: OxiaFixtures): string[] {
  const all = writes(fixtures.files["seed.sh"], "full");
  const findings: string[] = [];
  const counter = all.filter((write) => write.key === "/versions/counter").map((write) => write.value);
  if (!same(counter, ["v1", "v2", "v3", "v4", "v5"]))
    findings.push(`/versions/counter is written ${counter.length} times`);
  for (const write of all.filter((entry) => entry.key.startsWith("/pk/")))
    if (write.partition !== "tenant-a") findings.push(`${write.key} is written without -p tenant-a`);
  return findings;
}

const VERSION_NOTE =
  "An Oxia 0.16 standalone server (measured on 0.16.10) stops sending shard assignments to every client after one request whose authority is not `host:port`, which Studio never sends, until restarted (upstream #1450, about standalone mode only). 0.17.1 is not affected; fixed on main by #1450, in no 0.16 release as of 2026-10-04.";

const HEADINGS = [
  "## The services",
  "## Bringing them up",
  "## The seeded keys",
  "## Healthchecks",
  "## Certificates and tokens",
  "## Server versions",
];
const HOST_PORTS = ["6648", "6658", "6659", "6668", "6671", "6672", "6673", "6678"];
const PROFILES = ["oxia-natural", "oxia-017", "oxia-auth", "oxia-cluster"];

// Rule 24.
function readmeNameFindings(fixtures: OxiaFixtures): string[] {
  const readme = fixtures.files["README.md"];
  const lines = readme.split("\n");
  return [
    ...[...SERVICES, ...HOST_PORTS, ...PROFILES]
      .filter((name) => !readme.includes(`\`${name}\``) && !readme.includes(`:${name}`))
      .map((name) => `the README does not name ${name}`),
    ...HEADINGS.filter((heading) => !lines.includes(heading)).map((heading) => `the README has no ${heading}`),
  ];
}

const VOLUME_FILES = [
  "ca.crt",
  "server.crt",
  "server.key",
  "client.crt",
  "client.key",
  "other-ca.crt",
  "jwt.key",
  "jwt.pub",
  "jwt-wrong.key",
  "token.jwt",
  "token-expired.jwt",
  "token-bad-signature.jwt",
  "token-bad-audience.jwt",
  "token-bad-issuer.jwt",
  ".complete",
];

/** The files certs.sh writes: the literal outputs of openssl, mint and touch, and `<name>.crt` and `.key` of a ca or issue call. */
function certsOutputs(certs: string): Set<string> {
  const outputs = new Set<string>();
  for (const [, name] of certs.matchAll(/(?:-out|-keyout|>|touch|mint) ?([A-Za-z0-9._-]+)(?=\s|$)/gm))
    outputs.add(name);
  for (const [, name] of certs.matchAll(/^(?:ca|issue) ([A-Za-z0-9-]+) /gm)) {
    outputs.add(`${name}.crt`);
    outputs.add(`${name}.key`);
  }
  return outputs;
}

// Rule 25.
function certsFindings(fixtures: OxiaFixtures): string[] {
  const certs = fixtures.files["certs.sh"];
  const outputs = certsOutputs(certs);
  return [
    ...VOLUME_FILES.filter((name) => !outputs.has(name)).map((name) => `certs.sh does not write ${name}`),
    ...(certs.includes("subjectAltName=DNS:localhost,IP:127.0.0.1\n") ? [] : ["certs.sh has another server SAN"]),
    ...(/^set -eu\ncd "\$1"\n\[ -f \.complete \] && \{ .*; exit 0; \}$/m.test(certs)
      ? []
      : ["certs.sh does not begin with the .complete guard"]),
    ...(/^chmod 644 /m.test(certs) ? [] : ["certs.sh leaves a file unreadable to the host-side tools"]),
  ];
}

const WAL_WORDS = ["poison", "corrupt", "restart the shard", "invalid next offset", "segment is full"];

// Rule 26.
function walWordingFindings(fixtures: OxiaFixtures): string[] {
  const findings: string[] = [];
  for (const name of ["README.md", "seed.sh"]) {
    const text = fixtures.files[name];
    if (!text.includes("64 MiB WAL segment")) findings.push(`${name} does not name the 64 MiB WAL segment`);
    for (const word of WAL_WORDS)
      if (text.toLowerCase().includes(word)) findings.push(`${name} words the WAL bound with "${word}"`);
  }
  return findings;
}

describe("the scripts and the README of tests/fixtures/docker", () => {
  test("seed.sh writes each key of a set once, the README's table names the same keys with their writer, and the counts match", () => {
    clean(keyTableFindings(real));
    const fullRows = readmeSet(real.files["README.md"], "full");
    expect(fullRows.stated?.raw).toBe(20_003);
    const dropped = planted(real, (draft) => {
      draft.files["README.md"] = draft.files["README.md"].replace(/^\| `\/z` \|.*\n/m, "");
    });
    finds(keyTableFindings(dropped), "the README's full table does not name the keys seed.sh writes");
    const miscounted = planted(real, (draft) => {
      draft.files["README.md"] = draft.files["README.md"].replace(/^`small` holds (\d+)/m, "`small` holds 999");
    });
    finds(keyTableFindings(miscounted), "the README states", "for small");
    const twice = planted(real, (draft) => {
      draft.files["seed.sh"] = draft.files["seed.sh"].replace(
        "put '/libredb-fixture/seeded' 'blind'",
        "put '-a/b' 'v'\n  put '/libredb-fixture/seeded' 'blind'",
      );
    });
    finds(keyTableFindings(twice), 'seed.sh writes "-a/b" of blind on 2 lines');
    expect(() => writes(real.files["seed.sh"].replace("put '-a/b' 'v'", "put -- '-a/b' 'v'"), "blind")).toThrow(
      "matches no write form",
    );
  });

  test("the README's table names the keys the raw seeder writes", () => {
    clean(rawKeyFindings(real));
    const dropped = planted(real, (draft) => {
      draft.files["README.md"] = draft.files["README.md"].replace(
        "| `a` followed by the bytes `00` |",
        "| `a` followed by the bytes `01` |",
      );
    });
    finds(rawKeyFindings(dropped), "full table does not name the raw seeder's keys");
  });

  test("every key class of SB3-5.2 is seeded", () => {
    clean(keyClassFindings(real));
    const orphaned = planted(real, (draft) => {
      draft.files["seed.sh"] = draft.files["seed.sh"].replace(
        "put '/orphan/x/y'",
        "put_empty '/orphan/x'\n  put '/orphan/x/y'",
      );
    });
    finds(keyClassFindings(orphaned), "full seeds the orphan's parent /orphan/x");
    const noTab = planted(real, (draft) => {
      draft.files["seed.sh"] = draft.files["seed.sh"].replace(String.raw`/odd/tab\tkey`, "/odd/tab-key");
    });
    finds(keyClassFindings(noTab), String.raw`full does not seed "/odd/tab\tkey"`);
  });

  test("the marker is written last in every set, with the set name as its value", () => {
    clean(markerFindings(real));
    const first = planted(real, (draft) => {
      const seed = draft.files["seed.sh"].replace("  put '/libredb-fixture/seeded' 'small'\n", "");
      draft.files["seed.sh"] = seed.replace(
        "seed_small() {\n",
        "seed_small() {\n  put '/libredb-fixture/seeded' 'small'\n",
      );
    });
    finds(markerFindings(first), "the last write of small is not the marker small");
  });

  test("seed.sh wipes before it writes, and never writes under __oxia/", () => {
    clean(wipeFindings(real));
    const late = planted(real, (draft) => {
      draft.files["seed.sh"] = draft.files["seed.sh"].replace(
        "seed_blind() {\n",
        "seed_blind() {\n  put 'early' 'v'\n",
      );
    });
    finds(wipeFindings(late), "seed_blind does not begin with its wipe");
    const again = planted(real, (draft) => {
      draft.files["seed.sh"] = draft.files["seed.sh"].replace(
        "  put '-a/b' 'v'\n",
        `  ${WIPES.blind}\n  put '-a/b' 'v'\n`,
      );
    });
    finds(wipeFindings(again), "seed_blind wipes again after a write");
    const internal = planted(real, (draft) => {
      draft.files["seed.sh"] = draft.files["seed.sh"].replace("put 'config'", "put '__oxia/config'");
    });
    finds(wipeFindings(internal), "full writes the internal key __oxia/config");
  });

  test("/versions/counter is written five times, and the partition-key keys carry -p tenant-a", () => {
    clean(versionAndPartitionFindings(real));
    const fewer = planted(real, (draft) => {
      draft.files["seed.sh"] = draft.files["seed.sh"].replace("for i in 1 2 3 4 5; do", "for i in 1 2 3; do");
    });
    finds(versionAndPartitionFindings(fewer), "/versions/counter is written 3 times");
    const unpartitioned = planted(real, (draft) => {
      draft.files["seed.sh"] = draft.files["seed.sh"].replace("put_p 'tenant-a'", "put_p 'tenant-b'");
    });
    finds(versionAndPartitionFindings(unpartitioned), "/pk/tenant-a/1 is written without -p tenant-a");
  });

  test("the README quotes the 0.16 standalone version note word for word", () => {
    expect(real.files["README.md"]).toContain(VERSION_NOTE);
    expect(real.files["README.md"]).toContain(`${VERSION_NOTE}\nRecommended: 0.17.1.`);
  });

  test("the README names every service, port and profile, and the six headings", () => {
    clean(readmeNameFindings(real));
    const unnamed = planted(real, (draft) => {
      draft.files["README.md"] = draft.files["README.md"].replaceAll("oxia-cluster-coordinator", "the coordinator");
    });
    finds(readmeNameFindings(unnamed), "the README does not name oxia-cluster-coordinator");
    const heading = planted(real, (draft) => {
      draft.files["README.md"] = draft.files["README.md"].replace("## Healthchecks\n", "## Health\n");
    });
    finds(readmeNameFindings(heading), "the README has no ## Healthchecks");
  });

  test("certs.sh writes every file the fixtures and the live tools read, and nothing is world-secret", () => {
    clean(certsFindings(real));
    const noIssuer = planted(real, (draft) => {
      draft.files["certs.sh"] = draft.files["certs.sh"].replace(/^mint token-bad-issuer\.jwt .*\n/m, "");
    });
    finds(certsFindings(noIssuer), "certs.sh does not write token-bad-issuer.jwt");
    const san = planted(real, (draft) => {
      draft.files["certs.sh"] = draft.files["certs.sh"].replace(
        "subjectAltName=DNS:localhost,IP:127.0.0.1\n",
        "subjectAltName=DNS:localhost\n",
      );
    });
    finds(certsFindings(san), "certs.sh has another server SAN");
    const unguarded = planted(real, (draft) => {
      draft.files["certs.sh"] = draft.files["certs.sh"].replace(/^\[ -f \.complete \].*\n/m, "");
    });
    finds(certsFindings(unguarded), "certs.sh does not begin with the .complete guard");
  });

  test("no file under tests/fixtures/docker words the WAL bound beyond its size", () => {
    clean(walWordingFindings(real));
    const worded = planted(real, (draft) => {
      draft.files["README.md"] += `\n${WAL_WORDS[1].toUpperCase()}\n`;
    });
    finds(walWordingFindings(worded), "README.md words the WAL bound", "corrupt");
  });
});

// -- tests/live/oxia-seed-raw.ts, the one writer (SB3-5.3, SB3-5.9) ----------------------------------------------------

const LIVE_DIR = path.join(PACKAGE, "tests/live");
const SEEDER = "oxia-seed-raw.ts";

/** tests/live/oxia-*.ts by file name, and the kit's README: what the writer's rules read. */
interface LiveFiles {
  readonly live: Readonly<Record<string, string>>;
  readonly readme: string;
}

function loadLiveFiles(): LiveFiles {
  const live = Object.fromEntries(
    readdirSync(LIVE_DIR)
      .filter((name) => name.startsWith("oxia-") && name.endsWith(".ts"))
      .map((name) => [name, readFileSync(path.join(LIVE_DIR, name), "utf8")]),
  );
  return { live, readme: real.files["README.md"] };
}

function plantedLive(files: LiveFiles, change: (draft: Mutable<LiveFiles>) => void): LiveFiles {
  const draft = structuredClone(files) as Mutable<LiveFiles>;
  change(draft);
  return draft;
}

/** The seeder's text, or the finding that it is missing. */
function seederText(files: LiveFiles): string | undefined {
  return files.live[SEEDER];
}

/** A file's code with every comment removed, as the TypeScript printer writes it. */
function codeOf(name: string, text: string): string {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  return ts.createPrinter({ removeComments: true }).printFile(source);
}

const SEED_TARGETS: Readonly<Record<string, { readonly marker: SeedSet; readonly bulk: boolean }>> = {
  "127.0.0.1:6648": { marker: "full", bulk: true },
  "127.0.0.1:6658": { marker: "small", bulk: false },
};
const TARGETS_TABLE = /^const TARGETS = \{\n([\s\S]*?)\n\} as const;$/m;
const TARGET_ROW = /^ {2}"([^"]+)": \{ marker: "(\w+)", bulk: (true|false) \},?$/;
const HOST_PORT = /\b(?:\d{1,3}(?:\.\d{1,3}){3}|localhost|\[[0-9a-f:]+\]):\d+\b/gi;
const MISSING_SEEDER = `tests/live/${SEEDER} is missing`;

/** The TARGETS table's rows, or undefined when the file holds no table in that form. */
function targetsTable(text: string): Record<string, { marker: string; bulk: boolean }> | undefined {
  const table = TARGETS_TABLE.exec(text);
  if (table === null) return undefined;
  const rows: Record<string, { marker: string; bulk: boolean }> = {};
  for (const line of table[1].split("\n")) {
    const row = TARGET_ROW.exec(line);
    if (row === null) return undefined;
    rows[row[1]] = { marker: row[2], bulk: row[3] === "true" };
  }
  return rows;
}

// Rule 27.
function seederTargetFindings(files: LiveFiles): string[] {
  const text = seederText(files);
  if (text === undefined) return [MISSING_SEEDER];
  const findings: string[] = [];
  const table = targetsTable(text);
  if (table === undefined) findings.push("the raw seeder holds no TARGETS table in the fixed form");
  else if (!same(table, SEED_TARGETS)) findings.push(`the raw seeder's TARGETS are ${JSON.stringify(table)}`);
  for (const literal of new Set(text.match(HOST_PORT) ?? []))
    if (!Object.hasOwn(SEED_TARGETS, literal)) findings.push(`the raw seeder names the address ${literal}`);
  if (/2664\d/.test(text)) findings.push("the raw seeder names a shared probe port");
  return findings;
}

const REFUSAL_SENTENCE = "is not a compose fixture; this script writes to 127.0.0.1:6648 and 127.0.0.1:6658 only.";
const REFUSAL_BLOCK = /^if \(target === undefined \|\| !Object\.hasOwn\(TARGETS, target\)\) \{\n[\s\S]*?\n\}\n/m;
const CHANNEL = "new grpc.Client(";

// Rule 28.
function seederRefusalFindings(files: LiveFiles): string[] {
  const text = seederText(files);
  if (text === undefined) return [MISSING_SEEDER];
  const block = REFUSAL_BLOCK.exec(text);
  const channel = text.indexOf(CHANNEL);
  if (block === null || !block[0].includes(REFUSAL_SENTENCE) || !block[0].includes("process.exit(2);"))
    return ["the raw seeder does not refuse an unlisted target with exit 2"];
  if (channel === -1) return [`the raw seeder opens no ${CHANNEL}`];
  return block.index < channel ? [] : ["the raw seeder refuses an unlisted target only after it builds a channel"];
}

const MARKER_DECLARATION = `const OXIA_MARKER_KEY = "${MARKER}";`;
const MARKER_COMPARISON = /readRecord\(\s*snapshot,\s*OXIA_MARKER_KEY\s*\)[\s\S]*?!== fixture\.marker/;

// Rule 29.
function seederMarkerFindings(files: LiveFiles): string[] {
  const text = seederText(files);
  if (text === undefined) return [MISSING_SEEDER];
  const code = codeOf(SEEDER, text);
  const findings: string[] = [];
  if (!text.includes(MARKER_DECLARATION)) findings.push(`the raw seeder does not declare ${MARKER_DECLARATION}`);
  const compared = code.search(MARKER_COMPARISON);
  const write = code.search(/\bWrite\b/);
  if (compared === -1) findings.push("the raw seeder does not compare the marker with the fixture's value");
  else if (write !== -1 && write < compared) findings.push("the raw seeder names Write before its marker check");
  else if (writesBeforeMarker(text)) findings.push("the raw seeder writes before its marker check");
  return findings;
}

/**
 * Whether a top-level statement that runs before the marker comparison reaches Write. The functions that send Write
 * are declared below the check and hoisted, so the text order of the name Write proves nothing about when it runs:
 * a writer is a function whose body names Write or calls another writer, and no statement ahead of the one that
 * compares the marker may name a writer.
 */
function writesBeforeMarker(text: string): boolean {
  const source = ts.createSourceFile(SEEDER, codeOf(SEEDER, text), ts.ScriptTarget.Latest, true);
  const functions = source.statements.filter(ts.isFunctionDeclaration);
  const writers = new Set<string>();
  const names = (node: ts.Node): string => node.getText(source);
  const reaches = (body: string): boolean =>
    /\bWrite\b/.test(body) || [...writers].some((name) => new RegExp(`\\b${name}\\b`).test(body));
  for (let grown = true; grown; ) {
    grown = false;
    for (const declared of functions) {
      const name = declared.name?.text;
      if (name !== undefined && !writers.has(name) && reaches(names(declared))) {
        writers.add(name);
        grown = true;
      }
    }
  }
  const run = source.statements.filter((statement) => !ts.isFunctionDeclaration(statement));
  const check = run.findIndex((statement) => /!== fixture\.marker/.test(names(statement)));
  return run.slice(0, check === -1 ? run.length : check + 1).some((statement) => reaches(names(statement)));
}

const WRITE_WORDS = /\bWrite\b|\bWriteStream\b|\bputs\b|\bput\b|delete-range|DeleteRange/;

/**
 * The agent boundary probe writes too, to show what the server does with each call the agent's table refuses, but only
 * to the two throwaway servers its own run.sh starts and removes: it reads both addresses from the environment and names
 * no compose fixture's address or port.
 */
const BOUNDARY_PROBE = "oxia-agent-boundary.ts";
const FIXTURE_ADDRESS = /\b(?:6648|6658|6659|6668|6671|6672|6673|6678)\b/;

// Rule 30.
function writeSurfaceFindings(files: LiveFiles): string[] {
  const probe = files.live[BOUNDARY_PROBE];
  const probeFindings =
    probe !== undefined && FIXTURE_ADDRESS.test(codeOf(BOUNDARY_PROBE, probe))
      ? [`tests/live/${BOUNDARY_PROBE} names a compose fixture's port`]
      : [];
  return [
    ...probeFindings,
    ...Object.entries(files.live)
      .filter(([name, text]) => name !== SEEDER && name !== BOUNDARY_PROBE && WRITE_WORDS.test(codeOf(name, text)))
      .map(([name]) => `tests/live/${name} names a write`),
  ].sort();
}

const NUL_KEYS_DECLARATION = /^const NUL_KEYS = (\[.*\]) as const;$/m;
const BULK_COUNT_DECLARATION = /^const BULK_COUNT = ([\d_]+);$/m;
const BULK_KEY_TEMPLATE = 'const bulkKey = (index: number): string => `/bulk/key-${String(index).padStart(5, "0")}`;';

/** The keys the seeder's text writes to the fixture of one marker. */
function seederKeys(text: string, marker: SeedSet): string[] | undefined {
  const nul = NUL_KEYS_DECLARATION.exec(text);
  const bulk = BULK_COUNT_DECLARATION.exec(text);
  if (nul === null || bulk === null || !text.includes(BULK_KEY_TEMPLATE)) return undefined;
  const nulKeys = JSON.parse(nul[1]) as string[];
  const target = Object.entries(targetsTable(text) ?? {}).find(([, row]) => row.marker === marker)?.[1];
  if (target === undefined) return marker === "blind" ? [] : undefined;
  const bulkKeys = Array.from(
    { length: target.bulk ? Number(bulk[1].replaceAll("_", "")) : 0 },
    (_, i) => `/bulk/key-${String(i).padStart(5, "0")}`,
  );
  return [...nulKeys, ...bulkKeys];
}

// Rule 31.
function seederKeyFindings(files: LiveFiles): string[] {
  const text = seederText(files);
  if (text === undefined) return [MISSING_SEEDER];
  const findings: string[] = [];
  for (const set of SETS) {
    const written = seederKeys(text, set);
    if (written === undefined) {
      findings.push(`the raw seeder's keys for ${set} cannot be read`);
      continue;
    }
    const listed = keysBy(readmeSet(files.readme, set), RAW_WRITER);
    if (!same([...written].sort(), [...listed].sort()))
      findings.push(`the raw seeder writes ${written.length} keys to ${set}, the README names ${listed.length}`);
    if (!same([...written].sort(), [...RAW_KEYS[set]].sort()))
      findings.push(`the raw seeder's keys for ${set} are not the design's`);
  }
  return findings;
}

const VALUE_CONSTANTS: Readonly<Record<string, string>> = { NUL_VALUE: '"nul"', BULK_VALUE: '"v"' };

// Rule 32.
function seederValueFindings(files: LiveFiles): string[] {
  const text = seederText(files);
  if (text === undefined) return [MISSING_SEEDER];
  return Object.entries(VALUE_CONSTANTS)
    .filter(([name, value]) => new RegExp(`^const ${name} = (.+);$`, "m").exec(text)?.[1] !== value)
    .map(([name, value]) => `the raw seeder's ${name} is not ${value}`);
}

const ROUTING_IMPORT = /^import \{[^}]*\bshardFor\b[^}]*\} from "\.\.\/\.\.\/src\/routing";$/m;

// Rule 33.
function seederRoutingFindings(files: LiveFiles): string[] {
  const text = seederText(files);
  if (text === undefined) return [MISSING_SEEDER];
  const findings: string[] = [];
  if (!ROUTING_IMPORT.test(text))
    findings.push("the raw seeder does not import shardFor from the package's src/routing");
  if (!/routing cross-check/.test(text) || !/process\.exit\(1\)/.test(text))
    findings.push("the raw seeder holds no routing cross-check that exits 1");
  return findings;
}

/** The temporary directory by its API, its variable, or a literal path to it. */
const TEMPORARY_WORDS = /\btmpdir\b|\bTMPDIR\b|\bmkdtemp(?:Sync)?\b|["'`](?:\/var)?\/tmp\b/;

// Rule 34.
function repositoryStateFindings(files: LiveFiles): string[] {
  return Object.entries(files.live)
    .filter(([name, text]) => TEMPORARY_WORDS.test(codeOf(name, text)))
    .map(([name]) => `tests/live/${name} keeps state under the system's temporary directory`)
    .sort();
}

const liveFiles = loadLiveFiles();

describe("tests/live/oxia-seed-raw.ts, the one writer", () => {
  test("the raw seeder writes to the two fixture addresses and nowhere else", () => {
    clean(seederTargetFindings(liveFiles));
    const probe = plantedLive(liveFiles, (draft) => {
      draft.live[SEEDER] = draft.live[SEEDER].replace(
        '  "127.0.0.1:6658": { marker: "small", bulk: false },\n',
        '  "127.0.0.1:6658": { marker: "small", bulk: false },\n  "127.0.0.1:26640": { marker: "full", bulk: false },\n',
      );
    });
    finds(seederTargetFindings(probe), "the raw seeder's TARGETS are");
    finds(seederTargetFindings(probe), "the raw seeder names the address 127.0.0.1:26640");
    finds(seederTargetFindings(probe), "the raw seeder names a shared probe port");
  });

  test("it refuses a target outside the table before any socket", () => {
    clean(seederRefusalFindings(liveFiles));
    const moved = plantedLive(liveFiles, (draft) => {
      const text = draft.live[SEEDER];
      const block = (REFUSAL_BLOCK.exec(text) as RegExpExecArray)[0];
      draft.live[SEEDER] = `${text.replace(block, "")}\n${block}`;
    });
    finds(seederRefusalFindings(moved), "refuses an unlisted target only after it builds a channel");
  });

  test("it reads the marker before any write and refuses a server that is not the seeded fixture", () => {
    clean(seederMarkerFindings(liveFiles));
    const unchecked = plantedLive(liveFiles, (draft) => {
      draft.live[SEEDER] = draft.live[SEEDER].replace("!== fixture.marker", "!== undefined");
    });
    finds(seederMarkerFindings(unchecked), "does not compare the marker with the fixture's value");
    // The write call itself moved above the check: the function that sends Write is still declared below it.
    const early = plantedLive(liveFiles, (draft) => {
      const call = "let written = await seedKeys(snapshot, NUL_KEYS, NUL_VALUE);\n";
      const text = draft.live[SEEDER];
      expect(text).toContain(call);
      draft.live[SEEDER] = text
        .replace(call, "")
        .replace("const marker = await readRecord(", `${call}const marker = await readRecord(`);
    });
    finds(seederMarkerFindings(early), "the raw seeder writes before its marker check");
  });

  test("the write surface is one file", () => {
    clean(writeSurfaceFindings(liveFiles));
    expect(Object.keys(liveFiles.live)).toContain(SEEDER);
    expect(WRITE_WORDS.test(codeOf(SEEDER, liveFiles.live[SEEDER]))).toBe(true);
    const harness = plantedLive(liveFiles, (draft) => {
      draft.live["oxia-evidence.ts"] = `${draft.live["oxia-evidence.ts"] ?? ""}\nclient.Write(request);\n`;
    });
    finds(writeSurfaceFindings(harness), "tests/live/oxia-evidence.ts names a write");
    expect(Object.keys(liveFiles.live)).toContain(BOUNDARY_PROBE);
    const aimed = plantedLive(liveFiles, (draft) => {
      draft.live[BOUNDARY_PROBE] = `${draft.live[BOUNDARY_PROBE]}\nconst target = "127.0.0.1:6648";\n`;
    });
    finds(writeSurfaceFindings(aimed), "tests/live/oxia-agent-boundary.ts names a compose fixture's port");
    const commented = plantedLive(liveFiles, (draft) => {
      draft.live["oxia-evidence.ts"] = `${draft.live["oxia-evidence.ts"] ?? ""}\n// never a Write\n`;
    });
    clean(writeSurfaceFindings(commented));
  });

  test("no live file keeps state outside the repository: the fixtures README is the harness's provenance store", () => {
    clean(repositoryStateFindings(liveFiles));
    const temporary = plantedLive(liveFiles, (draft) => {
      draft.live["oxia-evidence.ts"] =
        `import { tmpdir } from "node:os";\nconst kept = path.join(tmpdir(), "x.json");\n${draft.live["oxia-evidence.ts"] ?? ""}`;
    });
    finds(
      repositoryStateFindings(temporary),
      "tests/live/oxia-evidence.ts keeps state under the system's temporary directory",
    );
    const literal = plantedLive(liveFiles, (draft) => {
      draft.live["oxia-evidence.ts"] =
        `${draft.live["oxia-evidence.ts"] ?? ""}\nwriteFileSync("/tmp/oxia-evidence/provenance.json", "{}");\n`;
    });
    finds(
      repositoryStateFindings(literal),
      "tests/live/oxia-evidence.ts keeps state under the system's temporary directory",
    );
    const commented = plantedLive(liveFiles, (draft) => {
      draft.live["oxia-evidence.ts"] = `${draft.live["oxia-evidence.ts"] ?? ""}\n// never tmpdir\n`;
    });
    clean(repositoryStateFindings(commented));
  });

  test("the keys it writes are the README's rows for it, and the counts match", () => {
    clean(seederKeyFindings(liveFiles));
    const dropped = plantedLive(liveFiles, (draft) => {
      draft.live[SEEDER] = draft.live[SEEDER].replace(', "a\\u0000"] as const;', "] as const;");
    });
    finds(seederKeyFindings(dropped), "the raw seeder writes 20002 keys to full, the README names 20003");
    finds(seederKeyFindings(dropped), "the raw seeder writes 2 keys to small, the README names 3");
  });

  test("no value it writes reaches the server's 64 MiB WAL segment", () => {
    clean(seederValueFindings(liveFiles));
    const large = plantedLive(liveFiles, (draft) => {
      draft.live[SEEDER] = draft.live[SEEDER].replace(
        'const BULK_VALUE = "v";',
        'const BULK_VALUE = "x".repeat(67108864);',
      );
    });
    finds(seederValueFindings(large), 'the raw seeder\'s BULK_VALUE is not "v"');
  });

  test("it routes with the package's own routing module and checks it against keys the CLI wrote", () => {
    clean(seederRoutingFindings(liveFiles));
    const unrouted = plantedLive(liveFiles, (draft) => {
      draft.live[SEEDER] = draft.live[SEEDER].replace(ROUTING_IMPORT, "");
    });
    finds(seederRoutingFindings(unrouted), "does not import shardFor from the package's src/routing");
  });
});

const read = (relative: string): string => readFileSync(path.join(PACKAGE, relative), "utf8");
/**
 * Prose is one sentence per line, so a sentence that spans lines is compared with its line breaks read as spaces.
 * A placeholder outside a code span is written `\<n\>`, since a bare `<n>` is an HTML tag a renderer hides, and is
 * compared as the sentence writes it.
 */
const flat = (text: string): string => text.replace(/\s*\n\s*/g, " ").replace(/\\([<>])/g, "$1");
/** Whether line `at` of `lines` is inside a fenced block. */
const inFence = (lines: readonly string[], at: number): boolean =>
  lines.slice(0, at).filter((line) => line.startsWith("```")).length % 2 === 1;
/** The section under the heading line `heading`, up to the next heading of its level or above. */
function sectionOf(text: string, heading: string): string {
  const lines = text.split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) throw new Error(`no heading ${heading}`);
  const level = heading.indexOf(" ");
  const end = lines.findIndex(
    (line, at) => at > start && /^#{1,6} /.test(line) && line.indexOf(" ") <= level && !inFence(lines, at),
  );
  return lines.slice(start, end < 0 ? lines.length : end).join("\n");
}

describe("the fixtures README", () => {
  test("the fixtures README holds the version note and the digests of its two server versions", () => {
    const fixtureReadme = read(`${KIT}/README.md`);
    expect(flat(fixtureReadme)).toContain(VERSION_NOTE);
    const digests = flat(sectionOf(fixtureReadme, "## Server versions")).match(/sha256:[0-9a-f]{64}/g) ?? [];
    expect(digests).toHaveLength(2);
  });

  test("the fixtures README holds the version note word for word", () => {
    expect(flat(read(`${KIT}/README.md`))).toContain(VERSION_NOTE);
  });
});
