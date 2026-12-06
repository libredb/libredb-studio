/**
 * The OPC UA fixture's kit, held to the rules the live checks and the frozen captures rest on: where the server
 * publishes, and what image it is.
 *
 * `tests/fixtures/docker/compose-service.yml` is what a developer runs, the README's `docker run` line is the fixture's
 * definition the captures were taken with, and the manifest's compatibility note names the image the package was
 * tested against. Several files naming one image is exactly the shape that drifts: the day they name two digests, a
 * check passes on one machine and fails on another for a reason none of the files admits.
 *
 * WHY THE LOOPBACK RULE IS HELD HERE. Measured when the fixture was first written: its command line read
 * `-p 54840:50000`, which is Docker's default of `0.0.0.0`, and reverting it turned nothing red. The server is started
 * `--autoaccept --unsecuretransport`, so that binding put a server which accepts any client on every interface of
 * whatever machine ran it.
 *
 * The `OPC UA read-only check` step of `.github/workflows/ci.yml` reads the image reference from the compose file with
 * its own grep before it runs the server, and publishes on loopback in its own text, so the CI half needs no reader
 * here: a package test reads nothing of Studio's tree.
 *
 * The compose file is read as text, as the Modbus and SNMP packages read their own, so the package needs no YAML
 * parser. Each rule that compares files is also run against a planted copy carrying one fault, because a rule that
 * reads a file can be written so that it cannot fail, the file renamed or the pattern never matching, and would then
 * be green forever.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };

const PACKAGE = path.resolve(import.meta.dir, "../..");
const read = (relative: string): string => readFileSync(path.join(PACKAGE, ...relative.split("/")), "utf8");

const README = read("tests/fixtures/docker/README.md");
const SERVICE = read("tests/fixtures/docker/compose-service.yml");

/** The image reference by tag and digest, as the README, the compose file and the CI step write it. */
const PIN = /mcr\.microsoft\.com\/iotedge\/opc-plc:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}/g;

/** Every pinned image reference a text names. */
const pinsIn = (text: string): string[] => [...text.matchAll(PIN)].map((found) => found[0]);

/** The `docker run` line the capture is started with, which is the fixture's definition. */
function runLine(text: string = README): string {
  const line = text.split("\n").find((candidate) => candidate.includes("docker run -d --name opcua-evidence"));
  // An absent line is a fault, not a pass: every assertion below would be vacuous against undefined.
  if (line === undefined) throw new Error("the fixture README no longer carries its `docker run` line");
  return line;
}

/** Every published port of a `docker run` line, as written: `-p <value>`. */
const publishedPorts = (line: string): string[] => [...line.matchAll(/-p\s+(\S+)/g)].map((match) => match[1] as string);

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

/** The image the manifest's compatibility note says the package was tested against, by tag and digest. */
function testedImage(): string {
  const [entry] = manifest.compatibility;
  const [tested] = entry?.tested ?? [];
  if (tested === undefined) throw new Error("the manifest's compatibility note names no tested image");
  return `${tested.image.repository}:${tested.version}@${tested.image.digest}`;
}

describe("the OPC UA fixture's environment", () => {
  test("the README is the real one: it names the image and the capture's container", () => {
    // The guard that makes the rest measurements rather than reads of an empty string.
    expect(README.length).toBeGreaterThan(1000);
    expect(runLine()).toContain("opcua-evidence");
  });

  test("every published port is bound to loopback, and a planted 0.0.0.0 binding is found", () => {
    const published = publishedPorts(runLine());
    expect(published.length).toBeGreaterThan(0);
    expect(published.filter((port) => !port.startsWith("127.0.0.1:"))).toEqual([]);
    // The planted case, in the shape the defect had: `-p 54840:50000` with no host address is
    // Docker's `0.0.0.0`, and the filter above is what catches it.
    expect(
      publishedPorts("docker run -d --name opcua-evidence -p 54840:50000 \\").filter(
        (port) => !port.startsWith("127.0.0.1:"),
      ),
    ).toEqual(["54840:50000"]);
  });

  test("the image is pinned by tag AND digest, in the README, the compose file and the manifest's compatibility note alike", () => {
    // A digest says what ran; a tag says which release it was, which is what a reader needs when the figures the
    // package's comments carry are re-measured against a newer server.
    const image = testedImage();
    expect(image).toMatch(new RegExp(`^${PIN.source}$`));
    expect(new Set(pinsIn(README))).toEqual(new Set([image]));
    expect(new Set(pinsIn(SERVICE))).toEqual(new Set([image]));
  });

  test("a planted second digest is caught", () => {
    // One character of one digest is the smallest drift there is.
    const planted = README.replace(/sha256:28bb/, "sha256:38bb");
    expect(planted).not.toBe(README);
    expect(new Set(pinsIn(planted))).not.toEqual(new Set([testedImage()]));
  });

  test("the compose service publishes on loopback and runs the same image", () => {
    // On loopback, at a port Docker picks: a fixed host port inside Linux's ephemeral range (32768 to 60999) can be
    // held by a client socket open or in TIME_WAIT, and Docker then refuses the bind.
    expect(listOf(SERVICE, "ports")).toEqual(["127.0.0.1::50000"]);
    expect(SERVICE).not.toContain("54840");
    expect(new Set(pinsIn(SERVICE))).toEqual(new Set(pinsIn(README)));
    // The planted case: a binding with no host address is Docker's 0.0.0.0.
    const planted = SERVICE.replace('- "127.0.0.1::50000"', '- "0.0.0.0::50000"');
    expect(planted).not.toBe(SERVICE);
    expect(listOf(planted, "ports").some((mapping) => !mapping.startsWith("127.0.0.1:"))).toBe(true);
  });

  test("the compose service carries the flags the captures were measured against", () => {
    // The flags ARE the fixture: `--hn` is what adds the one historized node, and every node count in the package's
    // comments was measured with this list. A service missing one would serve a different server under the same name.
    // Read from the command list rather than from the file's text: `--hn` appears in a comment too, so a `toContain`
    // over the text would stay green with the flag deleted from the command.
    expect(listOf(SERVICE, "command")).toEqual([
      "--pn=50000",
      "--autoaccept",
      "--unsecuretransport",
      "--ut",
      "--sph",
      "--hn",
      "--slownodes=3",
      "--fastnodes=3",
    ]);
  });
});
