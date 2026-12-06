/**
 * The fixture server kit under tests/fixtures/docker/ (vector-family spec 7.1 and 7.2), which Studio's
 * database-compose.yml mounts into its milvus services: certs.sh generates the CA and every certificate mutual TLS is
 * measured with into a volume once, seed.py creates the research's objects in two databases and names root's
 * documented default once, the README names every service and every command names the compose project and its
 * services, and the seed installs exactly the packages its requirements.in pins, from a requirements.txt Studio's
 * docker/lock-requirements.sh generated for the seed's pinned image, each with one wheel hash.
 *
 * Moved from Studio's tests/unit/db/milvus/live-environment.test.ts and seed-requirements.test.ts with their titles and
 * assertions kept, their paths now the package's; the README readers are copied. The services themselves are Studio's
 * file, which a package does not read: stage 4's live run brings them up.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const DOCKER = path.resolve(import.meta.dir, "../fixtures/docker");

const script = (file: string): string => readFileSync(path.join(DOCKER, file), "utf8");

const MILVUS_SERVICES = ["milvus", "milvus-seed", "milvus-certs", "milvus-tls", "milvus-mtls"];

describe("tests/fixtures/docker/certs.sh", () => {
  const certs = script("certs.sh");

  test("generates the CA, the server certificate and the client variants mutual TLS is measured with", () => {
    for (const file of ["server", "client", "client-serverauth", "client-expired"]) {
      expect(certs).toMatch(new RegExp(`^issue ${file} `, "m"));
    }
    expect(certs).toContain("openssl genrsa -out client-mismatched.key 2048");
    expect(certs).toContain("-not_before 20250101000000Z -not_after 20250102000000Z");
  });

  test("names the server for every way a client reaches it, and gives each certificate one usage", () => {
    expect(certs).toContain("subjectAltName=DNS:localhost,IP:127.0.0.1,DNS:milvus-tls,DNS:milvus-mtls");
    expect(certs.match(/extendedKeyUsage=clientAuth/g)).toHaveLength(2);
    expect(certs.match(/extendedKeyUsage=serverAuth/g)).toHaveLength(2);
  });

  test("runs once, behind a marker, and leaves every file readable by the server's uid 999", () => {
    expect(certs).toContain('[ -f .complete ] && { echo "certificates already in $1"; exit 0; }');
    expect(certs).toContain("chmod 644 ./*");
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

describe("the Milvus seed", () => {
  test("seed.py creates the research's objects and the ones the fixtures add, in two databases", () => {
    const seed = script("seed.py");
    for (const name of [
      "docs_int64",
      "docs_varchar",
      "fts",
      "unloaded_big",
      "scratch",
      "edge_values",
      "pk_partitioned",
      "large_topk",
      "shadowed",
      "wide_768",
      "emb_list",
      "notes",
    ]) {
      expect(seed).toContain(`"${name}", "`);
    }
    expect(seed).toContain('"probe_db", "notes"');
    expect(seed).toContain('properties={"query_mode": "large_topk"}');
    expect(seed).toContain("num_partitions=1024");
    expect(seed).toContain('c.add_collection_field(spec.name, field_name="zeta"');
    // An embedding list: a struct array whose vector subfield is indexed with a MAX_SIM metric.
    expect(seed).toContain("element_type=DataType.STRUCT");
    expect(seed).toContain('"chunks[emb]": ("HNSW", "MAX_SIM_COSINE"');
  });

  test("seed.py names root's documented default once, and generates every other password", () => {
    const seed = script("seed.py");
    expect(seed.match(/root:Milvus/g)).toHaveLength(1);
    expect(seed).toContain('ROOT_TOKEN = "root:Milvus"');
    expect(seed).toContain("secrets.token_hex(16)");
    expect(seed).not.toMatch(/password\s*=\s*"/i);
  });

  test("tests/fixtures/docker/README.md names every service, and every command names the project and its services", () => {
    const readme = script("README.md");
    for (const name of MILVUS_SERVICES) expect(readme).toContain(`\`${name}\``);
    expectCommandsNameProjectAndServices(readme, MILVUS_SERVICES);
    expectCopiesIntoAPrivateDirectory(readme);
  });
});

const image = "python:3.12-slim@sha256:dddfd7e07f9d15aeeca61529320492139d21cac7f0070c00609243e51e4e0016";
const pinned: readonly string[] = ["pymilvus==3.0.2", "numpy==2.5.3", "ml-dtypes==0.6.0"];
const count = 17;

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

describe("the milvus seed's packages", () => {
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
