/**
 * The fixture server kit under tests/fixtures/docker/ (vector-family spec 7.1 and 7.2), which Studio's
 * database-compose.yml mounts into its qdrant services: keys.sh generates every key and certificate into a volume
 * once, seed.py creates the research's collections from fixed seeds and takes no key, the README names every service
 * and every command names the compose project and its services, and the seed installs exactly the packages its
 * requirements.in pins, from a requirements.txt Studio's docker/lock-requirements.sh generated for the seed's pinned
 * image, each with one wheel hash.
 *
 * Moved from Studio's tests/unit/db/qdrant/live-environment.test.ts and seed-requirements.test.ts with their titles and
 * assertions kept, their paths now the package's; the README readers are copied. The services themselves are Studio's
 * file, which a package does not read: stage 4's live run brings them up.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const DOCKER = path.resolve(import.meta.dir, "../fixtures/docker");

const script = (file: string): string => readFileSync(path.join(DOCKER, file), "utf8");

const QDRANT_SERVICES = ["qdrant", "qdrant-seed", "qdrant-keys", "qdrant-auth", "qdrant-tls", "qdrant-mtls"];

describe("tests/fixtures/docker/keys.sh", () => {
  const keys = script("keys.sh");

  test("generates an admin and a read-only key of 32 random bytes for each keyed server", () => {
    expect(keys).toContain("for server in auth tls mtls; do");
    expect(keys).toContain('openssl rand -hex 32 >"$server/admin.key"');
    expect(keys).toContain('openssl rand -hex 32 >"$server/read-only.key"');
  });

  test("writes JWT RBAC into the auth server's local.yaml, and TLS, verifying the client on mtls, into the others", () => {
    expect(keys).toContain("  jwt_rbac: true");
    expect(keys).toContain("  enable_tls: true");
    expect(keys).toContain('verify_https_client_certificate: $([ "$server" = mtls ] && echo true || echo false)');
    expect(keys).toContain("subjectAltName=DNS:localhost,IP:127.0.0.1,DNS:qdrant-tls,DNS:qdrant-mtls");
    expect(keys).toContain("extendedKeyUsage=clientAuth");
  });

  test("runs once, behind a marker", () => {
    expect(keys).toContain('[ -f .complete ] && { echo "keys already in $1"; exit 0; }');
  });
});

/** Every `docker compose` command of a README's sh blocks, its continuation lines joined. */
function composeCommands(readme: string): string[] {
  return [...readme.matchAll(/```sh\n([\s\S]*?)```/g)]
    .flatMap((block) => block[1].replace(/\\\n\s*/g, " ").split("\n"))
    .map((line) => line.trim())
    .filter((line) => line.startsWith("docker compose"));
}

/** The services a compose command names after its verb: every word for up and rm, the first for run. */
function namedServices(command: string): string[] {
  const words = command.split(/\s+/);
  const verb = words.findIndex((word) => word === "up" || word === "run" || word === "rm");
  if (verb === -1) return [];
  const rest = words.slice(verb + 1).filter((word) => !word.startsWith("-"));
  return words[verb] === "run" ? rest.slice(0, 1) : rest;
}

function expectCommandsNameProjectAndServices(readme: string, services: readonly string[]): void {
  const commands = composeCommands(readme);
  expect(commands.length).toBeGreaterThan(0);
  for (const command of commands) {
    expect({ command, project: command.includes("-p libredb-studio -f database-compose.yml") }).toEqual({
      command,
      project: true,
    });
    const named = namedServices(command);
    expect({ command, names: named.length > 0 }).toEqual({ command, names: true });
    for (const name of named)
      expect({ command, name, known: services.includes(name) }).toEqual({ command, name, known: true });
  }
}

/**
 * Every `docker cp` of a README copies keys or passwords out of a volume, so its destination is a path under a
 * directory the same block made with `mktemp -d`: fresh, so the copy never nests into an earlier one, and readable by
 * its owner alone.
 */
function expectCopiesIntoAPrivateDirectory(readme: string): void {
  const blocks = readme.split("```").filter((_block, index) => index % 2 === 1);
  const copies = blocks.filter((block) => block.includes("docker cp"));
  expect(copies.length).toBeGreaterThan(0);
  for (const block of copies) {
    const lines = block.split("\n").filter((line) => line.trim() !== "" && line.trim() !== "sh");
    expect({ block, first: lines[0] }).toEqual({ block, first: "dir=$(mktemp -d)" });
    for (const line of lines.filter((entry) => entry.startsWith("docker cp"))) {
      expect(line).toMatch(/^docker cp libredb-[a-z-]+:\/[a-z]+ "\$dir\/[a-z-]+"$/);
    }
  }
}

describe("the Qdrant seed", () => {
  test("seed.py creates the research's collections and aliases and the two the fixtures add, from fixed seeds", () => {
    const seed = script("seed.py");
    expect(seed).toContain(
      'COLLECTIONS = ["docs", "small_dtypes", "plain", "scratch", "empty_novec", "edge_values", "payload_spread"]',
    );
    expect(seed).toContain('ALIASES = {"docs_alias": "docs", "plain_alias": "plain"}');
    for (const seedValue of ["20261002", "default_rng(7)", "default_rng(11)", "20261003"])
      expect(seed).toContain(seedValue);
    expect(seed).not.toMatch(/api_key\s*=\s*"/);
  });

  test("tests/fixtures/docker/README.md names every service, and every command names the project and its services", () => {
    const readme = script("README.md");
    for (const name of QDRANT_SERVICES) expect(readme).toContain(`\`${name}\``);
    expectCommandsNameProjectAndServices(readme, QDRANT_SERVICES);
    expectCopiesIntoAPrivateDirectory(readme);
  });
});

const image = "python:3.14-slim@sha256:0741d101873c12ab927e6f8653feb8862b9bd58771177acb1b885b95141f91b4";
const pinned: readonly string[] = ["qdrant-client==1.19.1", "numpy==2.5.3"];
const count = 20;

/** A package name as pip compares it: lower case, every run of "-", "_" and "." one "-". */
const normalise = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, "-");

function pins(file: string): string[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.startsWith("#"))
    .map((line) => {
      const match = /^([A-Za-z0-9_.-]+)==(\S+)/.exec(line);
      if (match === null) throw new Error(`${file}: "${line}" is not one pinned package`);
      return `${normalise(match[1])}==${match[2]}`;
    })
    .sort();
}

describe("the qdrant seed's packages", () => {
  const directory = DOCKER;

  test("requirements.in pins every package once, the seed's own versions among them", () => {
    const all = pins(path.join(directory, "requirements.in"));
    expect(all).toHaveLength(count);
    expect(new Set(all.map((pin) => pin.split("==")[0])).size).toBe(count);
    for (const pin of pinned) expect(all).toContain(pin);
  });

  test("requirements.txt is generated for the seed's image and holds the same pins, each with one wheel hash", () => {
    const lines = readFileSync(path.join(directory, "requirements.txt"), "utf8").trimEnd().split("\n");
    expect(lines[0]).toBe(
      `# Generated by docker/lock-requirements.sh from requirements.in for ${image}; never edit by hand.`,
    );
    for (const line of lines.slice(1)) expect(line).toMatch(/^[A-Za-z0-9_.]+==\S+ --hash=sha256:[0-9a-f]{64}$/);
    expect(pins(path.join(directory, "requirements.txt"))).toEqual(pins(path.join(directory, "requirements.in")));
  });
});
