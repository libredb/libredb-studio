/**
 * Qdrant's live fixtures in `database-compose.yml`, held to the rules the vector-family design sets for them (its
 * section 7) under the etcd fixtures' rules: every image pinned by tag and by digest, every published port on a
 * loopback address, every container bounded in CPU and memory with no swap past it, every container named
 * libredb-<service>, and every key generated into a volume by a one-shot and never committed.
 *
 * The scripts of `docker/qdrant` are held to the same section, and every command in its README names the compose
 * project and the services it starts, because `up` with no service names starts the whole fleet of this file.
 *
 * Qdrant's cases moved out of the shared vector live-environment test, which the move deleted, with their describe
 * paths, titles and assertions kept; the compose readers and the README checks it read are copied, only what these
 * cases read. The seeds' platform rule stays shared, over every service that installs by hash, in
 * tests/unit/db/vector/seed-requirements.test.ts. Qdrant's switch removes tests/unit/db/qdrant/ whole and names these
 * titles in its case table.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const COMPOSE_TEXT = readFileSync(path.join(ROOT, "database-compose.yml"), "utf8");

interface ComposeService {
  readonly image?: string;
  readonly container_name?: string;
  readonly profiles?: readonly string[];
  readonly restart?: string;
  readonly command?: readonly string[];
  readonly entrypoint?: readonly string[];
  readonly environment?: Readonly<Record<string, string>>;
  readonly ports?: readonly string[];
  readonly volumes?: readonly string[];
  readonly extra_hosts?: readonly string[];
  readonly security_opt?: readonly string[];
  readonly healthcheck?: { readonly test?: readonly string[] };
  readonly depends_on?: Readonly<Record<string, { readonly condition: string }>>;
  readonly deploy?: { readonly resources?: { readonly limits?: { readonly cpus?: string; readonly memory?: string } } };
  readonly memswap_limit?: string;
}

// `merge: true` because the file shares settings through `<<:` merge keys.
const compose = parseYaml(COMPOSE_TEXT, { merge: true }) as {
  readonly services: Readonly<Record<string, ComposeService>>;
  readonly volumes: Readonly<Record<string, unknown>>;
};

function service(name: string): ComposeService {
  const found = compose.services[name];
  if (found === undefined) throw new Error(`database-compose.yml has no service ${name}`);
  return found;
}

const script = (file: string): string => readFileSync(path.join(ROOT, "docker", file), "utf8");

const OPENSSL_IMAGE = "alpine/openssl:3.5.8@sha256:3f25da71f70eba788067daac3f3df03bd1de7a7c52ed89fa93b94ad2c92d986b";

function limits(name: string): { cpus?: string; memory?: string; swap?: string } {
  const bound = service(name).deploy?.resources?.limits;
  return { cpus: bound?.cpus, memory: bound?.memory, swap: service(name).memswap_limit };
}

const QDRANT_IMAGE =
  "ghcr.io/qdrant/qdrant/qdrant:v1.19.1@sha256:808d42530f48a2b88abe960165ffe81e9ec71f505d72e6404145444e0e085822";

/** The Qdrant servers: profile, published port, the local.yaml it reads, and its health probe. */
const QDRANT_SERVERS: Readonly<
  Record<
    string,
    { readonly profile?: string; readonly port: string; readonly config?: string; readonly probe: "http" | "tcp" }
  >
> = {
  qdrant: { port: "127.0.0.1:6333:6333", probe: "http" },
  "qdrant-auth": { profile: "qdrant-auth", port: "127.0.0.1:6343:6333", config: "auth", probe: "http" },
  "qdrant-tls": { profile: "qdrant-tls", port: "127.0.0.1:6353:6333", config: "tls", probe: "tcp" },
  "qdrant-mtls": { profile: "qdrant-tls", port: "127.0.0.1:6363:6333", config: "mtls", probe: "tcp" },
};

describe("the Qdrant servers in database-compose.yml", () => {
  test("each runs Qdrant 1.19.1 pinned by digest, named libredb-<service>, behind the profile the design names", () => {
    for (const [name, expected] of Object.entries(QDRANT_SERVERS)) {
      expect({
        name,
        image: service(name).image,
        container: service(name).container_name,
        profiles: service(name).profiles,
      }).toEqual({
        name,
        image: QDRANT_IMAGE,
        container: `libredb-${name}`,
        profiles: expected.profile === undefined ? undefined : [expected.profile],
      });
      expect(service(name).restart).toBe("unless-stopped");
    }
  });

  test("each publishes REST alone on loopback, never gRPC 6334 or the internal 6335, and has no data volume", () => {
    for (const [name, expected] of Object.entries(QDRANT_SERVERS)) {
      expect({ name, ports: service(name).ports }).toEqual({ name, ports: [expected.port] });
      expect(service(name).volumes ?? []).toEqual(expected.config === undefined ? [] : ["qdrant-keys:/keys:ro"]);
    }
  });

  test("each turns telemetry off, and none takes a key or a TLS setting from its environment", () => {
    for (const name of Object.keys(QDRANT_SERVERS)) {
      expect(service(name).environment?.QDRANT__TELEMETRY_DISABLED).toBe("true");
      for (const key of Object.keys(service(name).environment ?? {})) {
        expect({ name, key, keyOrTls: /^QDRANT__(SERVICE|TLS)__/.test(key) }).toEqual({ name, key, keyOrTls: false });
      }
    }
  });

  test("each keyed server reads its own generated local.yaml and waits for qdrant-keys", () => {
    for (const [name, expected] of Object.entries(QDRANT_SERVERS)) {
      if (expected.config === undefined) {
        expect(service(name).entrypoint).toBeUndefined();
        continue;
      }
      expect(service(name).entrypoint).toEqual([
        "bash",
        "-c",
        `cp /keys/${expected.config}/local.yaml /qdrant/config/local.yaml && exec ./entrypoint.sh`,
      ]);
      expect(service(name).depends_on).toEqual({ "qdrant-keys": { condition: "service_completed_successfully" } });
    }
  });

  test("qdrant-auth points its inference address at the harness listener, and says only that it must receive nothing", () => {
    expect(service("qdrant-auth").environment?.QDRANT__INFERENCE__ADDRESS).toBe(
      "http://host.docker.internal:18904/infer",
    );
    expect(service("qdrant-auth").extra_hosts).toEqual(["host.docker.internal:host-gateway"]);
    expect(COMPOSE_TEXT).toContain(
      "      # inference listener must receive nothing\n      QDRANT__INFERENCE__ADDRESS:",
    );
    expect(COMPOSE_TEXT.match(/inference/gi)).toHaveLength(2);
    for (const name of ["qdrant", "qdrant-tls", "qdrant-mtls"]) {
      expect(service(name).environment?.QDRANT__INFERENCE__ADDRESS).toBeUndefined();
    }
  });

  test("each has a health probe its transport allows, and is bounded to 2 CPUs and 2 GiB with no swap", () => {
    for (const [name, expected] of Object.entries(QDRANT_SERVERS)) {
      const probe = service(name).healthcheck?.test ?? [];
      expect(probe.slice(0, 3)).toEqual(["CMD", "bash", "-c"]);
      expect(probe[3]).toContain(expected.probe === "http" ? "GET /readyz" : "</dev/tcp/127.0.0.1/6333");
      expect(limits(name)).toEqual({ cpus: "2", memory: "2G", swap: "2G" });
    }
  });

  test("qdrant-keys is a bounded one-shot in the pinned openssl image, behind both keyed profiles", () => {
    expect(service("qdrant-keys")).toMatchObject({
      image: OPENSSL_IMAGE,
      container_name: "libredb-qdrant-keys",
      profiles: ["qdrant-auth", "qdrant-tls"],
      restart: "no",
      entrypoint: ["sh", "/qdrant-scripts/keys.sh", "/keys"],
      volumes: ["qdrant-keys:/keys", "./docker/qdrant:/qdrant-scripts:ro"],
    });
    expect(service("qdrant-keys").ports).toBeUndefined();
    expect(limits("qdrant-keys")).toEqual({ cpus: "0.5", memory: "64M", swap: "64M" });
    expect(compose.volumes).toHaveProperty("qdrant-keys");
  });
});

describe("docker/qdrant/keys.sh", () => {
  const keys = script("qdrant/keys.sh");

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

const QDRANT_SEED_IMAGE = "python:3.14-slim@sha256:0741d101873c12ab927e6f8653feb8862b9bd58771177acb1b885b95141f91b4";
const QDRANT_SERVICES = ["qdrant", "qdrant-seed", "qdrant-keys", "qdrant-auth", "qdrant-tls", "qdrant-mtls"];

describe("the Qdrant seed", () => {
  test("qdrant-seed is a one-shot in the pinned Python image that waits for a healthy qdrant and installs by hash", () => {
    const seed = service("qdrant-seed");
    expect(seed).toMatchObject({
      image: QDRANT_SEED_IMAGE,
      container_name: "libredb-qdrant-seed",
      restart: "no",
      depends_on: { qdrant: { condition: "service_healthy" } },
      command: ["--url", "http://qdrant:6333"],
    });
    expect(seed.profiles).toBeUndefined();
    expect(seed.ports).toBeUndefined();
    expect(seed.volumes).toEqual(["./docker/qdrant:/seed:ro", "qdrant-keys:/keys:ro"]);
    // The file writes $$@, which compose reads as the shell's $@: the arguments of `run ... qdrant-seed <arguments>`.
    expect(seed.entrypoint?.[2]).toBe(
      'pip install --quiet --no-cache-dir --require-hashes -r /seed/requirements.txt 1>&2 && exec python /seed/seed.py "$$@"',
    );
    expect(limits("qdrant-seed")).toEqual({ cpus: "1", memory: "1G", swap: "1G" });
  });

  test("seed.py creates the research's collections and aliases and the two the fixtures add, from fixed seeds", () => {
    const seed = script("qdrant/seed.py");
    expect(seed).toContain(
      'COLLECTIONS = ["docs", "small_dtypes", "plain", "scratch", "empty_novec", "edge_values", "payload_spread"]',
    );
    expect(seed).toContain('ALIASES = {"docs_alias": "docs", "plain_alias": "plain"}');
    for (const seedValue of ["20261002", "default_rng(7)", "default_rng(11)", "20261003"])
      expect(seed).toContain(seedValue);
    expect(seed).not.toMatch(/api_key\s*=\s*"/);
  });

  test("docker/qdrant/README.md names every service, and every command names the project and its services", () => {
    const readme = script("qdrant/README.md");
    for (const name of QDRANT_SERVICES) expect(readme).toContain(`\`${name}\``);
    expectCommandsNameProjectAndServices(readme, QDRANT_SERVICES);
    expectCopiesIntoAPrivateDirectory(readme);
  });
});
