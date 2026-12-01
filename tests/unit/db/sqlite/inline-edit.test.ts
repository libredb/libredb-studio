/**
 * What the inline editor carries back on SQLite: SQLite's cases moved out of the shared test
 * tests/hooks/use-inline-editing.test.ts, each with its title, describe path, inputs, assertions and measurement
 * kept, rendered through the same harness (tests/helpers/inline-editing-harness.ts). The editor's rules over every
 * engine stay in that file. SQLite's switch removes tests/unit/db/sqlite/ whole and names each title here in its case
 * table.
 */
import "../../../setup-dom";
import { mockToastError, mockToastSuccess } from "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { answerKeyCheck, countAsks, keyedApplier } from "../../../helpers/inline-editing-harness";
import { restoreGlobalFetch } from "../../../helpers/mock-fetch";

describe("useInlineEditing", () => {
  let mockExecuteQuery: ReturnType<typeof mock>;

  beforeEach(() => {
    mockExecuteQuery = mock(() => {});
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
    answerKeyCheck();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  /** The calls carrying a generated UPDATE, as the shared file reads them. */
  const updateCalls = () =>
    (mockExecuteQuery as ReturnType<typeof mock>).mock.calls.filter((call) => String(call[0]).startsWith("UPDATE"));

  const applyKeyedBy = keyedApplier(() => mockExecuteQuery as (sql: string) => void);

  // ── SQLite's REAL is the engine's only float, and it is 64 bits ───────────
  //
  // MEASURED 2026-09-18 through the real `createDatabaseProvider` path, on bun:sqlite
  // (Bun 1.4.0):
  //
  //   sqlite   zz_real(r REAL, f FLOAT, d DOUBLE, dp DOUBLE PRECISION)
  //            decltypes REAL / FLOAT / DOUBLE / DOUBLE PRECISION, and
  //            typeof() answered `real` for every one of them
  //
  // One storage class, and it is 8 bytes: SQLite has NO 32-bit float to hold these in.
  // 0.30000000000000004 was written and read back `=== 0.30000000000000004`, which no
  // 32-bit column can do, and `WHERE r = 1.5`, `WHERE f = 0.1`, `WHERE d =
  // 0.30000000000000004` and `WHERE dp = 0.1` each answered exactly ONE row.
  //
  // So on SQLite the declaration DOES state the width, and the refusal's sentence -
  // "nothing here says the column holds it as a 64-bit float" - was false about it.
  // Measured before this changed, on a live `zz_live(k_id REAL PRIMARY KEY)` holding 1.5
  // and 2.5: the engine answered one row for `WHERE "k_id" IN (1.5)` and the editor
  // refused the edit anyway, leaving the table untouched.
  test.each([
    ["sqlite", "REAL"],
    ["sqlite", "FLOAT"],
    ["sqlite", "DOUBLE"],
    ["sqlite", "DOUBLE PRECISION"],
  ] as const)("a %s %s key is carried back, because that engine has no other float width", async (type, declared) => {
    const seen = countAsks();
    await applyKeyedBy(1.5, type, declared);

    expect(seen).toHaveLength(1);
    expect(updateCalls()).toHaveLength(1);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test.each([
    ["sqlite", "TEXT"],
    ["sqlite", "DATE"],
  ] as const)(
    "a %s key declared %s is carried back, because the engine has one float width",
    async (type, declared) => {
      // This asserted the opposite until it was measured. The reasoning was that a SQLite
      // column is dynamically typed, so `TEXT` or `NUMERIC` or nothing at all says nothing
      // about the width the decimal is read back at - true of the WORD, and not true of the
      // engine, which has exactly one float width and stores every REAL as eight bytes.
      //
      // MEASURED 2026-09-19 on bun:sqlite (Bun 1.4.0), one table per declaration, two rows
      // apart in the last place. `REAL`, `NUMERIC`, `INTEGER`, `BLOB`, `DATE` holding a
      // julian day and a column declared nothing all hand the value over as the double the
      // file holds, and `WHERE k = <value>` matched ONE row, its own, in every one.
      //
      // `TEXT` is here for the opposite reason: it hands the value over as the STRING "1.5",
      // so a fractional NUMBER never reaches this rule from such a column at all. The old
      // case drove a number into it, which is a shape the engine does not produce.
      const seen = countAsks();
      await applyKeyedBy(1.5, type, declared);

      expect(seen).toHaveLength(1);
      expect(updateCalls()).toHaveLength(1);
      expect(mockToastError).not.toHaveBeenCalled();
    },
  );

  test("a sqlite key from a column the result declares nothing about is still refused", async () => {
    // The dialect settles what a DECLARATION means; it cannot settle what an absent one
    // means. No entry in `columnTypes` is not "a column declared nothing" - it is an
    // expression, a function call, an aggregate, something the result could not name - and
    // none of those is a column whose width the engine could be asked about.
    const seen = countAsks();
    await applyKeyedBy(1.5, "sqlite", undefined);

    expect(seen).toHaveLength(0);
    expect(updateCalls()).toHaveLength(0);
    expect(mockToastError).toHaveBeenCalledWith("Cannot Apply Changes", {
      description: expect.stringContaining("it is a fractional number"),
    });
  });

  test("a SQLite DECIMAL key is still written, because that engine has no exact decimal", async () => {
    // MEASURED 2026-09-19 on bun:sqlite (Bun 1.4.0), `zz(k DECIMAL(20,4), n NUMERIC(20,4))`:
    // `pragma_table_info` reports both declarations back verbatim, `typeof()` answers `real`
    // for both, 1234567890123456.7891 comes back as the double 1234567890123456.8 - which is
    // what the file now holds rather than a rounding of it - and `WHERE k =
    // 1234567890123456.8` matched ONE row, its own. The word is an affinity there and states
    // nothing about digits the value does not carry.
    const seen = countAsks();
    await applyKeyedBy(1234567890123456.8, "sqlite", "DECIMAL(20,4)");

    expect(seen).toHaveLength(1);
    expect(updateCalls()).toHaveLength(1);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  // ── One word: an instant on SQLite is what the row holds ──
  //
  // MEASURED 2026-09-19 on bun:sqlite (Bun 1.4.0), with `zz_<decl>(k <decl> PRIMARY KEY,
  // note TEXT)` built for each of DATE, DATETIME and TIMESTAMP against each value shape
  // below and the ISO text the next test covers - 12 combinations, every one the same.
  //
  // SQLite HAS NO DATE TYPE. The declaration picks no storage class, so `typeof(k)`
  // answered `text` for the two text forms and `integer` for the epoch;
  // `sqlite3_column_decltype` reported the declaration back verbatim, which is exactly
  // what reaches `columnTypes` here; and the driver handed the value over UNCHANGED - a
  // string for the text forms, a JavaScript number for the epoch. Sending that same value
  // back answered ONE group holding ONE row every time, and the `UPDATE ... WHERE k = ?`
  // that followed changed exactly one row.
  //
  // So the value IS its own identity on SQLite, and the refusal's sentence - "it is a
  // date and time, which does not reach the table as the row holds it" - was false about
  // it. It was a regression as well as a falsehood: before `columnTypes` reached SQLite
  // at all the column read as `undeclared`, `'2024-01-15'` is not the shape a `Date` takes
  // through JSON, and the apply went through.
  test.each([
    ["sqlite", "DATE", "the text 2024-01-15", "2024-01-15"],
    ["sqlite", "DATE", "the text 2026-01-01 10:00:00.123", "2026-01-01 10:00:00.123"],
    ["sqlite", "DATE", "the integer epoch 1705276800", 1705276800],
    ["sqlite", "DATETIME", "the text 2024-01-15", "2024-01-15"],
    ["sqlite", "DATETIME", "the text 2026-01-01 10:00:00.123", "2026-01-01 10:00:00.123"],
    ["sqlite", "DATETIME", "the integer epoch 1705276800", 1705276800],
    ["sqlite", "TIMESTAMP", "the text 2024-01-15", "2024-01-15"],
    ["sqlite", "TIMESTAMP", "the text 2026-01-01 10:00:00.123", "2026-01-01 10:00:00.123"],
    ["sqlite", "TIMESTAMP", "the integer epoch 1705276800", 1705276800],
  ] as const)(
    "a %s %s key holding %s is carried back, because that engine hands back what it stores",
    async (type, declared, _shape, key) => {
      const seen = countAsks();
      await applyKeyedBy(key, type, declared);

      expect(seen).toHaveLength(1);
      expect(updateCalls()).toHaveLength(1);
      expect(mockToastError).not.toHaveBeenCalled();
    },
  );

  test("a SQLite DATE column really holding ISO text is a key, declaration and all", async () => {
    // The shape that `isSerializedDate` exists to catch, in the one place it is not
    // evidence of anything: a SQLite `DATE` column holding the text
    // `2026-01-01T07:00:00.123Z`. Measured on bun:sqlite and on libSQL v0.24.33 -
    // `typeof(k)` answered `text`, the driver handed that string back character for
    // character, `WHERE k IN (?)` answered one group of one, and the UPDATE changed one
    // row. The declaration is read first, so the shape test is never reached here.
    const seen = countAsks();
    await applyKeyedBy("2026-01-01T07:00:00.123Z", "sqlite", "DATE");

    expect(seen).toHaveLength(1);
    expect(updateCalls()).toHaveLength(1);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("a Date object is still refused on SQLite, dialect or no dialect", async () => {
    // The dialect widens nothing about a value whose text is a RENDERING. Neither
    // bun:sqlite nor libsql ever hands a `Date` back - they answer text, integer, real,
    // blob or null - so this is the embeddable shell's host handing one in, and
    // `String(date)` has no fractional seconds at all. The closed side stays closed.
    const seen = countAsks();
    await applyKeyedBy(new Date("2026-01-01T07:00:00.123Z"), "sqlite", "DATE");

    expect(seen).toHaveLength(0);
    expect(updateCalls()).toHaveLength(0);
    expect(mockToastError).toHaveBeenCalledWith("Cannot Apply Changes", {
      description: expect.stringContaining("in 1 row you edited it is a date and time"),
    });
  });
});
