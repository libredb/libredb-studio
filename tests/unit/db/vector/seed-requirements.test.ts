/**
 * The vector seeds' shared install rules (vector-family spec 7.1 and 7.2): docker/lock-requirements.sh downloads the
 * wheels it hashes as linux/amd64, and every seed one-shot of database-compose.yml that installs by hash runs as that
 * platform, so `pip install --require-hashes` finds a wheel for every line. Each seed's own pins are held by its
 * engine's tests, tests/unit/db/<engine>/seed-requirements.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

const ROOT = path.resolve(import.meta.dir, "../../../..");

/** A service's entrypoint and command are a list or, in compose's shell form, one string. */
interface ComposeService {
  readonly entrypoint?: string | readonly string[];
  readonly command?: string | readonly string[];
  readonly platform?: string;
}

/** Every word list of an entrypoint or a command, a shell-form string as one entry. */
const parts = (value: string | readonly string[] | undefined): readonly string[] =>
  typeof value === "string" ? [value] : (value ?? []);

describe("docker/lock-requirements.sh", () => {
  test("downloads the wheels as linux/amd64, the platform the seed one-shots run as", () => {
    const lock = readFileSync(path.join(ROOT, "docker/lock-requirements.sh"), "utf8");
    expect(lock).toMatch(/^docker run --rm --platform linux\/amd64 /m);
  });
});

describe("the seeds' platform", () => {
  test("every seed one-shot that installs by hash runs as linux/amd64, the platform of every wheel its requirements.txt hashes", () => {
    // `merge: true` because the file shares settings through `<<:` merge keys.
    const compose = parseYaml(readFileSync(path.join(ROOT, "database-compose.yml"), "utf8"), { merge: true }) as {
      readonly services: Readonly<Record<string, ComposeService>>;
    };
    const installing = Object.entries(compose.services).filter(([, service]) =>
      [...parts(service.entrypoint), ...parts(service.command)].some((part) => part.includes("--require-hashes")),
    );
    expect(installing.length).toBeGreaterThan(0);
    for (const [name, service] of installing) {
      expect({ name, platform: service.platform }).toEqual({ name, platform: "linux/amd64" });
    }
  });
});
