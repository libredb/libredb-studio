/**
 * The shell-word reader names no engine (SB2-2.5): it is shared by every console that takes a command line, so an
 * engine's name in it, in any case and inside an identifier too, is a rule of one engine written into all of them.
 *
 * The names are every engine id as the isolation ratchet defines them, a legacy declaration's and a provider package's
 * (tests/helpers/engine-ids.ts), so a later engine joins the rule with no edit here, and three written out, `etcdctl`,
 * `pulsar` and `zookeeper`, which are no engine id. Proven both ways: the real file passes, and a name planted in its
 * text fails by name; the two planted ids are read at run time from that list.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { engineIds } from "../helpers/engine-ids";

const SHELL_WORDS = join(import.meta.dir, "..", "..", "src", "console", "shell-words.ts");

const ENGINE_NAMES: readonly string[] = [...new Set<string>([...engineIds(), "etcdctl", "pulsar", "zookeeper"])];

/** Each engine the text names, as a finding. */
function engineNameFindings(text: string): string[] {
  const lower = text.toLowerCase();
  return ENGINE_NAMES.filter((name) => lower.includes(name)).map((name) => `shell-words.ts names the engine ${name}`);
}

/** `id` with its first letter uppercased, planted inside an identifier. */
const capitalized = (id: string): string => `${id.charAt(0).toUpperCase()}${id.slice(1)}`;

/** The text planting `id` as a string, and the text planting it inside an identifier. */
const asString = (id: string): string => `const label = "${id}";`;
const asIdentifier = (id: string): string => `const is${capitalized(id)}Word = true;`;

/** Engine ids, read at run time, that both planted forms name alone, so each planted text yields one finding. */
const ISOLATED_IDS = [...engineIds()]
  .sort()
  .filter((id) => [asString(id), asIdentifier(id)].every((text) => engineNameFindings(text).length === 1));
const [STRING_ID, IDENTIFIER_ID] = ISOLATED_IDS;
if (STRING_ID === undefined || IDENTIFIER_ID === undefined) {
  throw new Error("fewer than two engine ids name no other engine, so none can be planted alone");
}

describe("packages/provider-sdk/src/console/shell-words.ts names no engine", () => {
  const source = readFileSync(SHELL_WORDS, "utf8");

  test("the list holds every engine id, a package's included, and the three names written out", () => {
    for (const id of engineIds()) expect(ENGINE_NAMES).toContain(id);
    for (const name of ["etcdctl", "pulsar", "zookeeper"]) expect(ENGINE_NAMES).toContain(name);
    // A census that read an empty list would certify nothing.
    expect(engineIds().size).toBeGreaterThan(20);
  });

  test("the real file names none", () => {
    expect(engineNameFindings(source)).toEqual([]);
  });

  test.each([
    [asString(STRING_ID), [STRING_ID]],
    ["// as etcdctl reads it", ["etcd", "etcdctl"]],
    [asIdentifier(IDENTIFIER_ID), [IDENTIFIER_ID]],
    ["/* a Pulsar key */", ["pulsar"]],
    ["const ZOOKEEPER = 1;", ["zookeeper"]],
  ])("a planted %s fails by name", (planted, names) => {
    expect(engineNameFindings(`${source}\n${planted}\n`).sort()).toEqual(
      names.map((name) => `shell-words.ts names the engine ${name}`).sort(),
    );
  });
});
