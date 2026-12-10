/**
 * DuckDB runs the statements Studio's Create Table form writes for a typed name with an apostrophe and non-ASCII
 * letters (#1435), on this package's session: the sequence first, since the key's default reads it, then the table, and
 * a row inserted with every default numbers its key from the sequence. The text is the form's output as
 * tests/components/CreateTableModal.test.tsx pins it in Studio ("the generated statements for a typed name with an
 * apostrophe and non-ASCII letters are the ones DuckDB runs"), from this package's declared create-table grammar and
 * its identifier quoting; this file holds that DuckDB accepts it, which was measured in Studio while DuckDB was a legacy
 * provider. An in-memory database, so no file is written and the same step is reached on Linux, macOS and Windows.
 *
 * Two measurements on DuckDB 1.5.5 shape the form's sequence statement (moved here from the form's comments):
 * a sequence outlives the table that defaults from it, so `DROP TABLE widgets` leaves `widgets_id_seq` behind
 * (`nextval` on it still answers) and a plain `CREATE SEQUENCE` then fails with
 * `Sequence with name "widgets_id_seq" already exists!`, which is why the form writes `IF NOT EXISTS`; and a typed
 * name holding a double quote made `nextval` resolve a different sequence name, so the CREATE TABLE failed with
 * DuckDB's own Catalog Error, which is why the name inside `nextval('...')` is the quoted identifier as a literal.
 */
import { afterEach, expect, test } from "bun:test";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import { callContext, opened, query } from "../helpers/served";

/** The form's two statements for the table `Ürün's Tablo` keyed by the generated column `başlık`. */
const GENERATED_FOR_A_TYPED_NAME = [
  `CREATE SEQUENCE IF NOT EXISTS "Ürün's Tablo_başlık_seq"`,
  `CREATE TABLE "Ürün's Tablo" (\n  "başlık" INTEGER PRIMARY KEY DEFAULT nextval('"Ürün''s Tablo_başlık_seq"')\n);`,
];

let served: { provider: ProviderImpl<ServedHandle>; handle: ServedHandle } | undefined;

afterEach(async () => {
  if (served !== undefined) await served.provider.close(served.handle, callContext());
  served = undefined;
});

test("DuckDB runs the generated statements for a typed name with an apostrophe and non-ASCII letters (#1435)", async () => {
  served = await opened(":memory:");
  const { provider, handle } = served;
  for (const statement of GENERATED_FOR_A_TYPED_NAME) {
    // oxlint-disable-next-line no-await-in-loop -- the sequence must exist before the table whose default reads it.
    await query(provider, handle, statement);
  }
  await query(provider, handle, `INSERT INTO "Ürün's Tablo" DEFAULT VALUES`);
  expect((await query(provider, handle, `SELECT "başlık" AS value FROM "Ürün's Tablo"`)).rows).toEqual([{ value: 1 }]);
});
