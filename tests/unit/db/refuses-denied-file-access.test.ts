import { describe, expect, test } from "bun:test";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../../helpers/served-subjects";

/**
 * The denied file access refusal of every published record, Studio's review of `policy.deniedFileAccessRefusal`.
 *
 * The grant is static because MCP decides before any session exists: `list_connections` and `inspect_schema` ask it
 * whether any open of a listed connection can succeed for its caller. The legacy rows were also held to what the
 * provider factory and each legacy provider's own `connect()` answered under both MCP profiles, and to each legacy
 * engine's census; that build went with the provider factory, and the legacy rows with the legacy register, in M18a
 * (#3204).
 */

describe("each published record's denied file access refusal", () => {
  test("holds a sentence only for an engine that reads the file-access posture", () => {
    const records = [...publishedServerCatalog().engines.values()];
    const refusing = nonEmptySubjects(
      "the published engines granted a denied file access refusal",
      records.filter(({ grants }) => grants.deniedFileAccessRefusal !== null),
    );
    expect(refusing.filter(({ grants }) => !grants.readsFileAccessPosture).map(({ id }) => id)).toEqual([]);
  });
});
