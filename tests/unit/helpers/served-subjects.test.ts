/**
 * The subjects of tests/helpers/served-subjects.ts: a test that loops over a list reads it through `nonEmptySubjects`,
 * so an emptied list fails the test by name instead of passing it with no case run, and `publishedEngineIds` is the
 * published server catalog's engine ids, the list such a test loops over.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects, publishedEngineIds } from "../../helpers/served-subjects";

describe("nonEmptySubjects", () => {
  test("an empty list throws, naming it", () => {
    const name = `subjects-${randomUUID()}`;
    expect(() => nonEmptySubjects(name, [])).toThrow(`${name} is empty, so a test over it tests nothing`);
  });

  test("a list with members is answered as it is", () => {
    const list = [randomUUID(), randomUUID()];
    expect(nonEmptySubjects("planted", list)).toBe(list);
  });
});

describe("publishedEngineIds", () => {
  test("answers the published server catalog's engine ids, in its order, and is not empty", () => {
    const ids = publishedEngineIds();
    expect(ids).toEqual([...publishedServerCatalog().engines.keys()]);
    expect(ids.length).toBeGreaterThan(0);
  });
});
