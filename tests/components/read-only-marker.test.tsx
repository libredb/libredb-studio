import { describe, expect, test } from "bun:test";
import { showsReadOnlyMarker } from "@/components/read-only-marker";
import type { DatabaseType } from "@/lib/types";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../helpers/outside-the-union";
import { bundledClientCatalog, defaultClientCatalog } from "../helpers/engine-catalog";
import { plantedClientCatalog, publishedClientCatalog, withGrants } from "../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../helpers/served-subjects";

/**
 * Whether a connection carries the "Read-only" marker (#1089): its own `readOnly`, or the write reach Studio grants its
 * engine where that is `none`, read from the engine's entry in the page's engine catalog. The entry is read first, so a
 * type the catalog does not serve is refused by name instead of reading `undefined` or an `Object.prototype` member as
 * "has a write path".
 */
describe("showsReadOnlyMarker", () => {
  test("the marker reads the write reach from the connection's catalog entry: a served package engine granted none carries it, one granted open carries it only when read-only", () => {
    const planted = plantedClientCatalog(["acmestoreone"]).client;
    // A package engine with no register row reads every claim at its restrictive value: an open write reach.
    expect(planted.engines.find((engine) => engine.id === "acmestoreone")?.grants.writeReach).toBe("open");
    expect(showsReadOnlyMarker(planted, { type: "acmestoreone" as DatabaseType, readOnly: undefined })).toBe(false);
    expect(showsReadOnlyMarker(planted, { type: "acmestoreone" as DatabaseType, readOnly: true })).toBe(true);

    const none = withGrants(planted, "acmestoreone", { writeReach: "none" });
    expect(showsReadOnlyMarker(none, { type: "acmestoreone" as DatabaseType, readOnly: undefined })).toBe(true);
    expect(showsReadOnlyMarker(none, { type: "acmestoreone" as DatabaseType, readOnly: false })).toBe(true);

    // A served engine reads its own entry, never a table: PostgreSQL, served by its package, granted none in the
    // published catalog carries the marker.
    const postgresNone = withGrants(defaultClientCatalog(), "postgres", { writeReach: "none" });
    expect(showsReadOnlyMarker(postgresNone, { type: "postgres", readOnly: undefined })).toBe(true);
  });

  test("a connection without readOnly carries it exactly where its engine has no write path", () => {
    const catalog = publishedClientCatalog();
    const engines = nonEmptySubjects("the published client catalog's engines", catalog.engines);
    const none = engines.filter(({ grants }) => grants.writeReach === "none").map(({ id }) => id);
    // The published catalog may grant no engine none; the planted cases above hold the marker on a none grant.
    expect(none).not.toContain("postgres");
    for (const { id } of engines) {
      const type = id as DatabaseType;
      expect({ type, shown: showsReadOnlyMarker(catalog, { type, readOnly: undefined }) }).toEqual({
        type,
        shown: none.includes(id),
      });
      expect({ type, shown: showsReadOnlyMarker(catalog, { type, readOnly: false }) }).toEqual({
        type,
        shown: none.includes(id),
      });
    }
  });

  test("a connection with readOnly: true carries it on every engine", () => {
    const catalog = publishedClientCatalog();
    for (const { id } of nonEmptySubjects("the published client catalog's engines", catalog.engines)) {
      const type = id as DatabaseType;
      expect({ type, shown: showsReadOnlyMarker(catalog, { type, readOnly: true }) }).toEqual({ type, shown: true });
    }
  });

  test.each(OUTSIDE_THE_UNION)("refuses %s by name whatever the record's readOnly says", (_label, value) => {
    // The entry is read first, so a readOnly: true record does not answer for a type the catalog refuses.
    const catalog = bundledClientCatalog();
    const type = value as DatabaseType;
    for (const readOnly of [undefined, false, true]) {
      expect({ readOnly, refusal: refusalThrownBy(() => showsReadOnlyMarker(catalog, { type, readOnly })) }).toEqual({
        readOnly,
        refusal: refusalOf(value),
      });
    }
  });
});
