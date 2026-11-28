/**
 * `readQueryFormsOf`, the one reader of `READ_QUERY_FORMS`, the table keyed by the engines this build bundles: a value
 * outside the bundled set, a package engine's id among them, is refused by name before the table is read, so no
 * prototype member and no missing row is ever answered as an engine's forms (FND-1).
 */
import { describe, expect, test } from "bun:test";
import { READ_QUERY_FORMS, readQueryFormsOf } from "@/lib/sql/read-query-forms";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../../helpers/outside-the-union";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";

describe("readQueryFormsOf", () => {
  test.each(OUTSIDE_THE_UNION)("readQueryFormsOf refuses %s by name", (_label, value) => {
    expect(refusalThrownBy(() => readQueryFormsOf(value))).toEqual(refusalOf(value));
  });

  test("a served package engine, which the table holds no row for, is refused by name", () => {
    const { server } = plantedClientCatalog(["acmereads"]);
    const [id] = [...server.engines.keys()].filter((engine) => !Object.hasOwn(READ_QUERY_FORMS, engine));

    expect(id).toBe("acmereads");
    expect(refusalThrownBy(() => readQueryFormsOf(id))).toEqual(refusalOf(id));
  });
});
