/**
 * The seeds' install rules: docker/lock-requirements.sh downloads the wheels it hashes as linux/amd64, and every seed
 * one-shot of database-compose.yml that installs by hash runs as that platform, so `pip install --require-hashes` finds
 * a wheel for every line. Studio runs these seeds from its own docker/ folders, so this file also holds each
 * docker/<seed>/requirements.txt to its requirements.in: the same pins, each with one wheel hash, generated for the
 * image of the compose service that installs it.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

const ROOT = path.resolve(import.meta.dir, "../../../..");

/** A service's entrypoint and command are a list or, in compose's shell form, one string. */
interface ComposeService {
  readonly image?: string;
  readonly volumes?: readonly (string | { readonly source?: string; readonly target?: string })[];
  readonly entrypoint?: string | readonly string[];
  readonly command?: string | readonly string[];
  readonly platform?: string;
}

/** Every word list of an entrypoint or a command, a shell-form string as one entry. */
const parts = (value: string | readonly string[] | undefined): readonly string[] =>
  typeof value === "string" ? [value] : (value ?? []);

// `merge: true` because the file shares settings through `<<:` merge keys.
const compose = parseYaml(readFileSync(path.join(ROOT, "database-compose.yml"), "utf8"), { merge: true }) as {
  readonly services: Readonly<Record<string, ComposeService>>;
};

/** A package name as pip compares it: lower case, every run of "-", "_" and "." one "-". */
const normalise = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, "-");

/** Every `name==version` line of a requirements file, the name normalised, sorted; any other line throws. */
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

/** Every folder under docker/ that holds a requirements.in. */
const seeds = readdirSync(path.join(ROOT, "docker"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => readdirSync(path.join(ROOT, "docker", name)).includes("requirements.in"))
  .sort();

/** The compose services that mount docker/<seed> and install its requirements.txt by hash. */
function installers(seed: string): (readonly [string, ComposeService])[] {
  return Object.entries(compose.services).filter(([, service]) =>
    (service.volumes ?? []).some((volume) => {
      // A volume is compose's short form, "source:target[:mode]", or its long form, an object.
      const [source, target] = typeof volume === "string" ? volume.split(":") : [volume.source, volume.target];
      return (
        source === `./docker/${seed}` &&
        [...parts(service.entrypoint), ...parts(service.command)].some((part) =>
          part.includes(`--require-hashes -r ${target}/requirements.txt`),
        )
      );
    }),
  );
}

describe("docker/lock-requirements.sh", () => {
  test("downloads the wheels as linux/amd64, the platform the seed one-shots run as", () => {
    const lock = readFileSync(path.join(ROOT, "docker/lock-requirements.sh"), "utf8");
    expect(lock).toMatch(/^docker run --rm --platform linux\/amd64 /m);
  });
});

describe("the seeds' platform", () => {
  test("every seed one-shot that installs by hash runs as linux/amd64, the platform of every wheel its requirements.txt hashes", () => {
    const installing = Object.entries(compose.services).filter(([, service]) =>
      [...parts(service.entrypoint), ...parts(service.command)].some((part) => part.includes("--require-hashes")),
    );
    expect(installing.length).toBeGreaterThan(0);
    for (const [name, service] of installing) {
      expect({ name, platform: service.platform }).toEqual({ name, platform: "linux/amd64" });
    }
  });
});

describe("each seed's requirements.txt", () => {
  test("a folder under docker/ holds a requirements.in", () => {
    expect(seeds.length).toBeGreaterThan(0);
  });

  test("every compose service that installs by hash installs the requirements.txt of one of those folders", () => {
    const held = new Set(seeds.flatMap((seed) => installers(seed).map(([name]) => name)));
    const installing = Object.entries(compose.services)
      .filter(([, service]) =>
        [...parts(service.entrypoint), ...parts(service.command)].some((part) => part.includes("--require-hashes")),
      )
      .map(([name]) => name);
    expect(installing.filter((name) => !held.has(name))).toEqual([]);
  });

  test.each(seeds)(
    "docker/%s/requirements.txt is generated for its seed's image and holds the pins of its requirements.in, each with one wheel hash",
    (seed) => {
      const services = installers(seed);
      expect(services.map(([name]) => name)).toHaveLength(1);
      const [, service] = services[0];
      const file = path.join(ROOT, "docker", seed, "requirements.txt");
      const lines = readFileSync(file, "utf8").trimEnd().split("\n");
      expect(lines[0]).toBe(
        `# Generated by docker/lock-requirements.sh from requirements.in for ${service.image}; never edit by hand.`,
      );
      for (const line of lines.slice(1)) expect(line).toMatch(/^[A-Za-z0-9_.]+==\S+ --hash=sha256:[0-9a-f]{64}$/);
      const source = pins(path.join(ROOT, "docker", seed, "requirements.in"));
      expect(new Set(source.map((pin) => pin.split("==")[0])).size).toBe(source.length);
      expect(pins(file)).toEqual(source);
    },
  );
});
