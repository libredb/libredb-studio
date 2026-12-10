/**
 * The Modbus fixture's kit, held to the rules the live check and the boundary capture rest on.
 *
 * `tests/fixtures/docker/compose-service.yml` is what a developer runs, `tests/fixtures/2.3.0/agent-boundary/run.sh` is
 * what recorded the frozen agent boundary capture, and the manifest's compatibility names the image the package was
 * tested against. Several files naming one device is exactly the shape that drifts: the day they name two digests, a
 * check passes on one machine and fails on another for a reason none of the files admits.
 *
 * The compose file is read as text, as the Sparkplug B package reads its own, so the package needs no YAML parser.
 * Each rule is also run against a planted copy carrying one fault, because a rule that reads a file can be written so
 * that it cannot fail, the file renamed or the pattern never matching, and would then be green forever.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };

const PACKAGE = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(PACKAGE, ...relative.split("/")), "utf8");

const COMPOSE = read("tests/fixtures/docker/compose-service.yml");
const README = read("tests/fixtures/docker/README.md");
const BOUNDARY_KIT = read("tests/fixtures/2.3.0/agent-boundary/run.sh");

/** Every `sha256:...` a text names, which is what "they name one digest" is asked about. */
const digestsIn = (text: string): string[] => [...text.matchAll(/sha256:[0-9a-f]{64}/g)].map((found) => found[0]);

/** The one `image:` the compose file's service names. */
function imageOf(text: string): string {
  const images = [...text.matchAll(/^\s+image:\s*(\S+)\s*$/gm)].map((found) => found[1] as string);
  if (images.length !== 1) throw new Error(`the compose file names ${images.length} images, not one`);
  return images[0] as string;
}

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

describe("the kit names one device", () => {
  test("the compose file names a version AND pins it by digest", () => {
    // Both, and each does a different job. The digest is what pins it: the values this fixture answers with ARE the
    // expected outcomes, so a tag that moved would change the device under tests that never mention a version. The
    // tag is what a reader learns the version from.
    expect(imageOf(COMPOSE)).toMatch(/^oitc\/modbus-server:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
  });

  test("the compose file, the README, the boundary kit and the manifest's compatibility name one digest", () => {
    const [tested] = manifest.compatibility[0]?.tested ?? [];
    const digest = tested?.image.digest;
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(imageOf(COMPOSE)).toBe(`${tested?.image.repository}:${tested?.version}@${digest}`);
    expect(new Set(digestsIn(COMPOSE))).toEqual(new Set([digest as string]));
    expect(new Set(digestsIn(README))).toEqual(new Set([digest as string]));
    expect(new Set(digestsIn(BOUNDARY_KIT))).toEqual(new Set([digest as string]));
  });

  test("a planted second digest is caught", () => {
    // One character of one digest is the smallest drift there is.
    const planted = BOUNDARY_KIT.replace(/sha256:32bf/, "sha256:42bf");
    expect(planted).not.toBe(BOUNDARY_KIT);
    expect(new Set(digestsIn(planted))).not.toEqual(new Set(digestsIn(COMPOSE)));
  });
});

describe("the device is reachable only from the machine it runs on", () => {
  test("every published port binds loopback", () => {
    const ports = listOf(COMPOSE, "ports");
    expect(ports.length).toBeGreaterThan(0);
    for (const mapping of ports) expect(mapping).toMatch(/^127\.0\.0\.1:/);
  });

  test("a planted wide binding is caught", () => {
    // Modbus TCP has no authentication of any kind, so a device answering reads to anyone on the network is not a
    // fixture. This is the rule that says so, and this is it failing.
    const planted = COMPOSE.replace('- "127.0.0.1:1502:5020"', '- "1502:5020"');
    expect(planted).not.toBe(COMPOSE);
    expect(listOf(planted, "ports").some((mapping) => !mapping.startsWith("127.0.0.1:"))).toBe(true);
  });

  test("the fixture's own configuration is mounted read-only", () => {
    // A device that could rewrite the tables it serves would answer a later check with what an earlier one wrote.
    expect(listOf(COMPOSE, "volumes")).toEqual(["./modbus_server.json:/app/modbus_server.json:ro"]);
    expect(BOUNDARY_KIT).toContain("/modbus_server.json:/app/modbus_server.json:ro");
  });
});
