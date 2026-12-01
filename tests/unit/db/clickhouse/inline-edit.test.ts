/**
 * What the inline editor carries back on ClickHouse: ClickHouse's cases moved out of the shared test
 * tests/hooks/use-inline-editing.test.ts, each with its title, describe path, inputs, assertions and measurement
 * kept, rendered through the same harness (tests/helpers/inline-editing-harness.ts). The editor's rules over every
 * engine stay in that file. ClickHouse's switch removes tests/unit/db/clickhouse/ whole and names each title here in
 * its case table.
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

  test("a ClickHouse Decimal key is written when the column declares a width a double carries", async () => {
    // MEASURED 2026-09-19 on ClickHouse 26.8.6.5. `zz_s(k Decimal(15,6))` holding
    // 123456789.012345 and ...346: the two stay two doubles through JSON.parse, the grouped
    // check answered two groups of one, `WHERE k = 123456789.012345` matched ONE row - its
    // own - and the UPDATE changed that row alone.
    //
    // ClickHouse is the engine that NAMES its precision, which is the fact Oracle withholds:
    // fifteen digits or fewer cannot round, so nothing here is a rounding of another row's
    // key and refusing it would take away an edit the engine performs correctly.
    const seen = countAsks();
    await applyKeyedBy(123456789.012345, "clickhouse", "Decimal(15, 6)");

    expect(seen).toHaveLength(1);
    expect(updateCalls()).toHaveLength(1);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("a narrow ClickHouse Decimal is written, and the old message would have been false about it", async () => {
    // `Decimal(9, 2)` cannot hold a value a double rounds, so the refusal's own sentence -
    // that the column holds more digits than a 64-bit float carries - was untrue of it.
    const seen = countAsks();
    await applyKeyedBy(1234567.89, "clickhouse", "Decimal(9, 2)");

    expect(seen).toHaveLength(1);
    expect(updateCalls()).toHaveLength(1);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("a ClickHouse Decimal wider than a double is still refused, because two rows land on one number", async () => {
    // Same session, `zz_f(k Decimal(18,6))` holding 123456789012.345678 and ...679: both
    // arrive as the double 123456789012.34567, and that value matched BOTH rows. The
    // declared width is what tells this case from the one above.
    const seen = countAsks();
    await applyKeyedBy(123456789012.34567, "clickhouse", "Decimal(18, 6)");

    expect(seen).toHaveLength(0);
    expect(updateCalls()).toHaveLength(0);
    expect(mockToastError).toHaveBeenCalledWith("Cannot Apply Changes", {
      description: expect.stringContaining("it is a fractional number the driver rounded to fit"),
    });
  });

  test("a ClickHouse Decimal(16, 6) is refused, which is where two decimals first land on one double", async () => {
    // MEASURED 2026-09-19 on ClickHouse 26.8.6.5, `zzn16(k Decimal(16,6)) ENGINE=MergeTree
    // ORDER BY tuple()` holding 9999999999.999998 and 9999999999.999999. The JSON body spells
    // both out in full, `JSON.parse` lands BOTH on the double 9999999999.999998, and
    // `SELECT count(), groupArray(toString(k)) FROM zzn16 WHERE k = 9999999999.999998`
    // answered `1 ['9999999999.999998']` - the NEIGHBOUR of the row whose last digit was
    // rounded away. The grouped guard sees its one row, the UPDATE lands on the wrong row and
    // reports success: the Oracle defect, on a second engine, at precision SIXTEEN.
    //
    // Sixteen is exactly where it starts. Measured over the same shape at scale 6, precisions
    // 10 to 15 keep their two doubles apart and 16 to 20 do not, so fifteen is the last width
    // that cannot round and this pins the UPPER edge of `DOUBLE_EXACT_DIGITS`. Without this
    // case, raising that constant from 15 to 16 leaves every other test in this file green.
    const seen = countAsks();
    await applyKeyedBy(9999999999.999998, "clickhouse", "Decimal(16, 6)");

    expect(seen).toHaveLength(0);
    expect(updateCalls()).toHaveLength(0);
    expect(mockToastError).toHaveBeenCalledWith("Cannot Apply Changes", {
      description: expect.stringContaining("it is a fractional number the driver rounded to fit"),
    });
  });

  test("a wrapped ClickHouse DateTime64 is read through its wrappers", async () => {
    // ClickHouse spells a nullable column by WRAPPING the real type, so the wrappers come
    // off before the first word is read.
    const seen = countAsks();
    await applyKeyedBy("2026-01-01 10:00:00.123456", "clickhouse", "Nullable(DateTime64(6, 'UTC'))");

    expect(seen).toHaveLength(0);
    expect(mockToastError).toHaveBeenCalledWith("Cannot Apply Changes", {
      description: expect.stringContaining("in 1 row you edited it is a date and time"),
    });
  });
});
