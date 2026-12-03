/**
 * The NETCONF fixture's kit, held to the rules the live check and the frozen captures rest on.
 *
 * `tests/fixtures/docker/Dockerfile` builds Netopeer2 from four source tarballs, `tests/fixtures/docker/SHA256SUMS`
 * holds their sums, `tests/fixtures/docker/compose-service.yml` is what a developer runs, `ci-step.yml` is the CI
 * step's text kept beside them, the README says what the fixture answers, and the manifest's compatibility note names
 * the release the package was tested against. The fixture is built rather than pulled, so what is pinned is each base
 * image's digest and each source tarball's sum: the day two of these files disagree, a check passes on one machine and
 * fails on another for a reason none of the files admits.
 *
 * The compose file and the shell scripts are read as text, so the package needs no YAML parser. Each rule that
 * compares files is also run against a planted copy carrying one fault, because a rule that reads a file can be
 * written so that it cannot fail, the file renamed or the pattern never matching, and would then be green forever. No
 * title reads a file mode: Windows reports no execute bit, and the image's own `chmod` makes the setup script
 * executable whatever the checkout's mode.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };

const PACKAGE = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(PACKAGE, ...relative.split("/")), "utf8");

const DOCKERFILE = read("tests/fixtures/docker/Dockerfile");
const SUMS = read("tests/fixtures/docker/SHA256SUMS");
const COMPOSE = read("tests/fixtures/docker/compose-service.yml");
const README = read("tests/fixtures/docker/README.md");
const CI_STEP = read("tests/fixtures/docker/ci-step.yml");
const VERIFY = read("tests/fixtures/docker/verify.sh");
const RUN = read("tests/fixtures/2.8.7/agent-boundary/run.sh");

const IMAGE = "libredb-fixture/netconf:2.8.7";

/** The `FROM` lines' base digests, in order. */
const basesOf = (dockerfile: string): string[] =>
  [...dockerfile.matchAll(/^FROM (\S+)/gm)].map((found) => found[1] as string);

/** The four tarballs the Dockerfile fetches, named at its ARG versions. */
function fetchedTarballs(dockerfile: string): string[] {
  const args = new Map([...dockerfile.matchAll(/^ARG (\w+)=(\S+)$/gm)].map((found) => [found[1], found[2]]));
  return [...dockerfile.matchAll(/-o (\S+\.tar\.gz)/g)].map((found) =>
    (found[1] as string).replace(/\$\{(\w+)\}/g, (_, name: string) => {
      const value = args.get(name);
      if (value === undefined) throw new Error(`the Dockerfile fetches with an ARG it does not declare: ${name}`);
      return value;
    }),
  );
}

/** The file names SHA256SUMS holds a sum for. */
const summed = (sums: string): string[] =>
  sums
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const found = /^[0-9a-f]{64} {2}(\S+)$/.exec(line);
      if (found === null) throw new Error(`SHA256SUMS holds a line that is not a sum: ${line}`);
      return found[1] as string;
    });

/** The quoted or plain items of the list a `key:` line opens, comments between them skipped. */
function listOf(text: string, key: string): string[] {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `${key}:`);
  if (start === -1) throw new Error(`the compose file has no ${key} list`);
  const items: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) continue;
    if (!trimmed.startsWith("- ")) break;
    items.push(trimmed.slice(2).replace(/^"(.*)"$/, "$1"));
  }
  return items;
}

/**
 * Every value a text writes for one of the fixture's three credential variables that is not read from elsewhere:
 * `NAME=value`, `NAME="value"` or `NAME: value`, where a value that starts with `$` is a reference to the environment
 * or to a value generated at run time, and anything else is a literal.
 */
function literalCredentials(text: string): string[] {
  const written = /LIBREDB_NETCONF_(?:RO_PASSWORD|ROOT_PASSWORD|KEY_PASSPHRASE)(?:=|: )"?([^"\s]*)/g;
  return [...text.matchAll(written)]
    .map((found) => found[1] as string)
    .filter((value) => value !== "" && !value.startsWith("$"));
}

describe("the NETCONF fixture's pin", () => {
  test("both stages of the Dockerfile pin their base by digest, not by tag alone", () => {
    const bases = basesOf(DOCKERFILE);
    expect(bases).toHaveLength(2);
    for (const base of bases) expect(base).toMatch(/^debian:trixie-slim@sha256:[0-9a-f]{64}$/);
    // One base for both stages: the build stage's libraries are copied into the server stage.
    expect(new Set(bases).size).toBe(1);
  });

  test("a planted tag-only base is caught", () => {
    const planted = DOCKERFILE.replace(
      /^FROM debian:trixie-slim@sha256:[0-9a-f]{64} AS server$/m,
      "FROM debian:trixie-slim AS server",
    );
    expect(planted).not.toBe(DOCKERFILE);
    expect(basesOf(planted).every((base) => /@sha256:[0-9a-f]{64}$/.test(base))).toBe(false);
  });

  test("SHA256SUMS names exactly the four tarballs the Dockerfile fetches at its ARG versions, and the build checks them before it unpacks anything", () => {
    const fetched = fetchedTarballs(DOCKERFILE);
    expect(fetched.sort()).toEqual([
      "libnetconf2-4.4.10.tar.gz",
      "libyang-5.8.6.tar.gz",
      "netopeer2-2.8.7.tar.gz",
      "sysrepo-5.1.0.tar.gz",
    ]);
    expect(summed(SUMS).sort()).toEqual(fetched.sort());
    // The check runs in the step that fetches, so no later step unpacks a tarball that was not checked.
    const check = DOCKERFILE.indexOf("sha256sum -c SHA256SUMS");
    const firstUnpack = DOCKERFILE.indexOf("tar xzf");
    expect(check).toBeGreaterThan(-1);
    expect(firstUnpack).toBeGreaterThan(check);
    expect(DOCKERFILE).toMatch(/^COPY SHA256SUMS \.$/m);
  });

  test("a planted fifth sum or a version the sums do not name is caught", () => {
    const fifth = `${SUMS}${"0".repeat(64)}  libssh-0.11.0.tar.gz\n`;
    expect(summed(fifth).sort()).not.toEqual(fetchedTarballs(DOCKERFILE).sort());
    const moved = DOCKERFILE.replace("ARG NETOPEER2=2.8.7", "ARG NETOPEER2=2.8.8");
    expect(moved).not.toBe(DOCKERFILE);
    expect(summed(SUMS).sort()).not.toEqual(fetchedTarballs(moved).sort());
  });

  test("the compose file builds the image the README, the CI step's tag and the manifest's compatibility note name", () => {
    const notes = (manifest.compatibility[0]?.notes ?? []).join("\n");
    expect(notes).toContain("Netopeer2 2.8.7");
    expect(DOCKERFILE).toMatch(/^ARG NETOPEER2=2\.8\.7$/m);
    expect(COMPOSE).toMatch(/^\s+image: libredb-fixture\/netconf:2\.8\.7$/m);
    expect(COMPOSE).toMatch(/^\s+build: \{ context: \. \}$/m);
    expect(README).toContain(IMAGE);
    expect(CI_STEP).toContain(IMAGE);
    expect(VERIFY).toContain(IMAGE);
    expect(RUN).toContain(IMAGE);
    for (const text of [COMPOSE, README, CI_STEP, VERIFY, RUN]) {
      const tags = new Set([...text.matchAll(/libredb-fixture\/netconf:(\S+?)["'`\s]/g)].map((found) => found[1]));
      expect([...tags]).toEqual(["2.8.7"]);
    }
  });
});

describe("the fixture is reachable only from the machine it runs on", () => {
  test("the compose file publishes the fixture to loopback only", () => {
    // A fixture that binds every interface is a device on the network of whoever runs the suite.
    const ports = listOf(COMPOSE, "ports");
    expect(ports).toEqual(["127.0.0.1:1830:830"]);
    for (const mapping of ports) expect(mapping).toMatch(/^127\.0\.0\.1:/);
  });

  test("a planted wide binding is caught", () => {
    const planted = COMPOSE.replace('- "127.0.0.1:1830:830"', '- "0.0.0.0:1830:830"');
    expect(planted).not.toBe(COMPOSE);
    expect(listOf(planted, "ports").some((mapping) => !mapping.startsWith("127.0.0.1:"))).toBe(true);
  });
});

describe("the fixture's credentials", () => {
  test("no file of the kit carries a password: every account's secret comes from the environment", () => {
    // setup.sh refuses to start without the three values, so each file that starts the fixture supplies them: the
    // compose file from the caller's environment, the scripts from values generated for the run.
    for (const [name, text] of [
      ["compose-service.yml", COMPOSE],
      ["verify.sh", VERIFY],
      ["run.sh", RUN],
      ["README.md", README],
      ["ci-step.yml", CI_STEP],
    ] as const) {
      expect({ name, literals: literalCredentials(text) }).toEqual({ name, literals: [] });
    }
    expect(COMPOSE).toMatch(/LIBREDB_NETCONF_RO_PASSWORD: "\$\{LIBREDB_NETCONF_RO_PASSWORD:\?/);
    expect(VERIFY).toContain("openssl rand -hex 16");
    expect(RUN).toContain("openssl rand -hex 16");
  });

  test("a planted literal password is caught", () => {
    const planted = `${VERIFY}\n  -e LIBREDB_NETCONF_RO_PASSWORD=planted-value \\\n`;
    expect(literalCredentials(planted)).toEqual(["planted-value"]);
  });
});
