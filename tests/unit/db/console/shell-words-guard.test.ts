/**
 * The shell-word reader names no engine (SB2-2.5): it is shared by every console that takes a command line, so an
 * engine's name in it, in any case and inside an identifier too, is a rule of one engine written into all of them.
 *
 * The names are every shipped engine id, a provider package's included (tests/helpers/shipped-engines.ts), so a later
 * engine joins the rule with no edit here, and three written out, `etcdctl`, `pulsar` and `zookeeper`, which are no
 * engine id. Proven both ways: the real file passes, and a name planted in its text fails by name.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LEGACY_STAND_IN } from "../../../helpers/fake-legacy-provider";
import { packageEngineIds, shippedEngineIds } from "../../../helpers/shipped-engines";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");

/** The stand-in legacy engine's id with its first letter uppercased, planted inside an identifier. */
const STAND_IN_WORD = `${LEGACY_STAND_IN.type.charAt(0).toUpperCase()}${LEGACY_STAND_IN.type.slice(1)}`;
const SHELL_WORDS = "src/lib/db/console/shell-words.ts";

/** The first in-repo provider package's engine id, read at run time, planted as a name the guard must find. */
const PACKAGE_ID = packageEngineIds()[0];
if (PACKAGE_ID === undefined) throw new Error("no in-repo provider package declares an engine to plant");

const ENGINE_NAMES: readonly string[] = [...new Set<string>([...shippedEngineIds(), "etcdctl", "pulsar", "zookeeper"])];

/** Each engine the text names, as a finding. */
function engineNameFindings(text: string): string[] {
  const lower = text.toLowerCase();
  return ENGINE_NAMES.filter((name) => lower.includes(name)).map((name) => `shell-words.ts names the engine ${name}`);
}

describe("src/lib/db/console/shell-words.ts names no engine", () => {
  const source = readFileSync(join(ROOT, SHELL_WORDS), "utf8");

  test("the list holds every shipped engine id, a package's included, and the three names written out", () => {
    for (const id of shippedEngineIds()) expect(ENGINE_NAMES).toContain(id);
    for (const name of ["etcdctl", "pulsar", "zookeeper"]) expect(ENGINE_NAMES).toContain(name);
    // A census that read an empty list would certify nothing.
    expect(shippedEngineIds().length).toBeGreaterThan(20);
  });

  test("the real file names none", () => {
    expect(engineNameFindings(source)).toEqual([]);
  });

  test.each([
    [`const label = "${PACKAGE_ID}";`, [PACKAGE_ID]],
    ["// as etcdctl reads it", ["etcd", "etcdctl"]],
    [`const is${STAND_IN_WORD}Word = true;`, [LEGACY_STAND_IN.type]],
    ["/* a Pulsar key */", ["pulsar"]],
    ["const ZOOKEEPER = 1;", ["zookeeper"]],
  ])("a planted %s fails by name", (planted, names) => {
    expect(engineNameFindings(`${source}\n${planted}\n`).sort()).toEqual(
      names.map((name) => `shell-words.ts names the engine ${name}`).sort(),
    );
  });
});
