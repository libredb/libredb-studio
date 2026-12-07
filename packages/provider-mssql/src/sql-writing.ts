/**
 * SQL Server's own SQL writing functions, which its manifest names and the record's function table serves: the SQL
 * INSERT export's typed literal (`mssqlLiteral`, at `sqlWriting.export.typedLiteral`) and the inline edit's bound edit
 * (`mssqlBoundEdit`, at `sqlWriting.inlineEdit.boundEdit`). Studio calls each on its server only. Ported from Studio's
 * legacy writers (`MSSQL_TYPED_LITERAL` and `MSSQL_BOUND_EDIT` in src/lib/db/providers/sql/mssql-sql-writing.ts at
 * 99045ca7a) with their answers unchanged.
 *
 * Type readings Studio's row editor was shaped by, moved here from its comments: on 2026-09-19, SQL Server 2022 CU27
 * (16.0.4295.3), `zz969_num(id decimal(20,4) PRIMARY KEY, cash money)` holding 1234567890123456.7891 and
 * 1234567890123456.8 handed both rows over as 1234567890123456.8, and 922337203685477.5807 in the `money` column as
 * 922337203685477.6, because tedious computes every `decimal` and `numeric` as `value / 10^scale` and every `money` as
 * an int64 over 10000 (`readNumeric`, `readMoney`); sent back, that one key updated both rows, since T-SQL's 64-bit
 * `float` outranks `decimal` and the column is widened to meet the parameter `mssql` infers for a fractional number;
 * T-SQL reports `decimal`, `numeric`, `money` and `smallmoney` as themselves; there is no `BOOLEAN`; and a `TOP`
 * written where the grammar does not take it answers `Incorrect syntax near 'TOP'.` or `near the keyword 'TOP'.`.
 */
import type { BoundEditFunction, TypedLiteralFunction } from "@libredb/provider-sdk/calls";
import { literalUnicode } from "@libredb/provider-sdk/sql";

/**
 * The text the provider reads a `datetime` and a `smalldatetime` as (#1452): the engine's own. The inline grid edit
 * binds it with a `T` for the same reason the SQL INSERT export (`mssqlLiteral` below) writes it with one.
 */
const MSSQL_DATETIME_TEXT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,3})?$/;

/**
 * The SQL Server types that read `yyyy-mm-dd hh:mi:ss` through the session's DATEFORMAT. `datetime2` and `date` read it
 * the same under every DATEFORMAT, so they are not here.
 */
const MSSQL_DATEFORMAT_TYPES: ReadonlySet<string> = new Set(["datetime", "smalldatetime"]);

/** A declared type with its case and inner runs of spaces normalized, since both are engine output. */
function normalized(declared: string | null): string {
  return declared?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";
}

/** A declared type's first word, before any argument list: `datetime2(7)` is `datetime2`. */
function firstWord(name: string): string {
  return name.split("(")[0].trim().split(/\s+/)[0];
}

/**
 * SQL Server's typed literal: a bit cell as `1` or `0`, and a `datetime` or `smalldatetime` cell's own text with its
 * space as a `T`; null for every other cell.
 *
 * T-SQL has no boolean literal: `true` parses as a column name (`Msg 207: Invalid column name 'true'`, measured on SQL
 * Server 2025 17.0.5005.3) and fails the whole batch. A BIT takes `1` and `0`, and `mssql` hands a BIT back as a JS
 * boolean.
 *
 * A `datetime` or `smalldatetime` cell is the engine's own `yyyy-mm-dd hh:mi:ss[.mmm]` text (#1452), and unlike
 * `datetime2` and `date`, those two types read that form through the session's DATEFORMAT. Measured on SQL Server 2022
 * CU27 (16.0.4295.3): under `british`, `Deutsch` and `Français` (dmy) `'2026-10-04 12:34:56.123'` is stored as April
 * 10th and `'2026-10-25 ...'` is refused, while `'2026-10-04T12:34:56.123'` is October 4th under those and under
 * `us_english` and `Japanese`. So the text goes out with its space as a `T`.
 */
export const mssqlLiteral: TypedLiteralFunction = (value, declared) => {
  if (typeof value === "boolean") return value ? "1" : "0";
  const type = normalized(declared);
  if (
    (type === "datetime" || type === "smalldatetime") &&
    typeof value === "string" &&
    MSSQL_DATETIME_TEXT.test(value)
  ) {
    return literalUnicode(value.replace(" ", "T"));
  }
  return null;
};

/**
 * SQL Server's bound edit: the edited text bound as typed, except the one form SQL Server reads by DATEFORMAT, which is
 * bound with its space as a `T`; null binds the text unchanged.
 *
 * The provider reads a `datetime` and a `smalldatetime` as the engine's own `yyyy-mm-dd hh:mi:ss[.mmm]` text (#1452),
 * and the grid opens its editor on that text. Bound as it is, the nvarchar parameter reaches those two columns through
 * the session's DATEFORMAT. Measured 2026-10-12 on SQL Server 2022 CU27 (16.0.4295.3), the inline edit's own `UPDATE
 * ... SET [dt] = @p1` in a session under `british`: `2026-10-04 12:34:57.123` was stored as April 10th and `2026-10-25
 * 23:59:58.997` was refused as out of range, while the same text with a `T` was stored as written, and a
 * `smalldatetime` the same. This provider's own sessions read `mdy` today (tedious opens each one with `set dateformat
 * mdy` and `set language us_english`), so the `T` keeps the edit from leaning on that driver default, the way the SQL
 * INSERT export does. Text in any other shape is bound as typed.
 */
export const mssqlBoundEdit: BoundEditFunction = (text, declared, bind) =>
  declared !== null &&
  MSSQL_DATEFORMAT_TYPES.has(firstWord(declared.trim().toLowerCase())) &&
  MSSQL_DATETIME_TEXT.test(text)
    ? bind(text.replace(" ", "T"))
    : null;
