/**
 * The SNMP fixture's kit, held to the rules the live checks and the frozen captures rest on.
 *
 * `tests/fixtures/docker/Dockerfile` builds the agent, `tests/fixtures/docker/compose-service.yml` is what a developer
 * runs, the README says what the agent answers, and the manifest's compatibility note names the image the package was
 * tested against. The fixture is built rather than pulled, so what is pinned is the base image's digest and the two
 * Net-SNMP packages' versions. Several files naming one base is exactly the shape that drifts: the day they name two
 * digests, a check passes on one machine and fails on another for a reason none of the files admits.
 *
 * The `SNMP live check` step of `.github/workflows/ci.yml` carries the same digest and checks it against this
 * Dockerfile with its own grep before it builds, so the CI half needs no reader here.
 *
 * The compose file is read as text, as the Modbus package reads its own, so the package needs no YAML parser. Each
 * rule that compares files is also run against a planted copy carrying one fault, because a rule that reads a file can
 * be written so that it cannot fail, the file renamed or the pattern never matching, and would then be green forever.
 * No title reads a file mode: Windows reports no execute bit, and the image's own `chmod` makes the pass script
 * executable whatever the checkout's mode.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };

const PACKAGE = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(PACKAGE, ...relative.split("/")), "utf8");

const DOCKERFILE = read("tests/fixtures/docker/Dockerfile");
const COMPOSE = read("tests/fixtures/docker/compose-service.yml");
const README = read("tests/fixtures/docker/README.md");

/** Every `sha256:...` a text names, which is what "they name one digest" is asked about. */
const digestsIn = (text: string): string[] => [...text.matchAll(/sha256:[0-9a-f]{64}/g)].map((found) => found[0]);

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

describe("the SNMP fixture's pin", () => {
  test("the Dockerfile pins its base by digest, not by tag alone", () => {
    const from = /^FROM debian:trixie-slim@(sha256:[0-9a-f]{64})$/m.exec(DOCKERFILE);
    expect(from?.[1]).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  test("the two Net-SNMP packages are pinned to an exact version", () => {
    // Pinned in one place only, so there is nothing to compare: the assertion is that the pin
    // exists at all, because `apt-get install snmpd` takes whatever the archive holds that day.
    expect(DOCKERFILE).toMatch(/snmpd=\d+\.\d+\.\d+\+dfsg-\d+\+deb\d+u\d+/);
    expect(DOCKERFILE).toMatch(/snmp=\d+\.\d+\.\d+\+dfsg-\d+\+deb\d+u\d+/);
  });

  test("the Dockerfile, the README and the manifest's compatibility note name one base digest", () => {
    const notes = (manifest.compatibility[0]?.notes ?? []).join("\n");
    const [built] = digestsIn(DOCKERFILE);
    expect(built).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(new Set(digestsIn(DOCKERFILE))).toEqual(new Set([built as string]));
    expect(new Set(digestsIn(README))).toEqual(new Set([built as string]));
    expect(new Set(digestsIn(notes))).toEqual(new Set([built as string]));
  });

  test("a planted second digest is caught", () => {
    // One character of one digest is the smallest drift there is.
    const planted = README.replace(/sha256:a292/, "sha256:b292");
    expect(planted).not.toBe(README);
    expect(new Set(digestsIn(planted))).not.toEqual(new Set(digestsIn(DOCKERFILE)));
  });
});

describe("the agent is reachable only from the machine it runs on", () => {
  test("the compose file publishes the fixture to loopback only", () => {
    // A fixture that binds every interface is a device on the network of whoever runs the suite.
    const ports = listOf(COMPOSE, "ports");
    expect(ports).toEqual(["127.0.0.1:1161:161/udp"]);
    for (const mapping of ports) expect(mapping).toMatch(/^127\.0\.0\.1:/);
  });

  test("a planted wide binding is caught", () => {
    const planted = COMPOSE.replace('- "127.0.0.1:1161:161/udp"', '- "0.0.0.0:1161:161/udp"');
    expect(planted).not.toBe(COMPOSE);
    expect(listOf(planted, "ports").some((mapping) => !mapping.startsWith("127.0.0.1:"))).toBe(true);
  });
});

describe("the image holds what the kit says it holds", () => {
  test("the fixture is built from the directory that holds its configuration, and nothing but the configuration and the pass script is copied into it", () => {
    // The compose file builds from its own directory, which is the Dockerfile's, so the context is the kit and the
    // run line needs no path but the compose file's. The agent answers from snmpd.conf and the pass script alone:
    // the Dockerfile's CMD reads that one file (`-C -c`), and a third file copied in would be a value nobody reviewed.
    expect(COMPOSE).toMatch(/^\s+build: \{ context: \. \}$/m);
    const copied = [...DOCKERFILE.matchAll(/^COPY\s+(\S+)\s+(\S+)$/gm)].map((found) => found[1]);
    expect(copied).toEqual(["snmpd.conf", "playpen.sh"]);
    expect(DOCKERFILE).not.toMatch(/^ADD\s/m);
    expect(DOCKERFILE).toContain('CMD ["/usr/sbin/snmpd", "-f", "-Lo", "-C", "-c", "/etc/snmp/snmpd.conf"]');
  });
});
