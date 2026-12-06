/**
 * Oracle's own SQL writing functions, which its manifest names and the record's function table serves: the SQL INSERT
 * export's typed literal (`oracleLiteral`, at `sqlWriting.export.typedLiteral`) and the inline edit's bound edit
 * (`oracleBoundEdit`, at `sqlWriting.inlineEdit.boundEdit`). Studio calls each on its server only. Ported from Studio's
 * legacy writers (`ORACLE_COLUMN_WRITERS` and `ORACLE_BOUND_EDIT` in src/lib/db/providers/sql/oracle-sql-writing.ts at
 * 06446c4c0) with their answers unchanged: the column writers, which prepared one writer per column from its declared
 * type, are one typed literal reading the declared type it is handed with each cell.
 */
import type { BoundEditFunction, TypedLiteralFunction } from "@libredb/provider-sdk/calls";

/** The declared types the Oracle provider reads as wall-clock text (#1131) or an instant (#1224). */
const ORACLE_TIMESTAMP_TYPE = /^TIMESTAMP\s*(\(\d\))?$/;
const ORACLE_ZONED_TIMESTAMP_TYPE = /^TIMESTAMP\s*(\(\d\))?\s+WITH\s+(LOCAL\s+)?TIME\s+ZONE$/;

/** The masks `TO_DATE` and `TO_TIMESTAMP` read the provider's text and the `Date` fields through (#1131, #1498). */
const ORACLE_DATE_MASK = "YYYY-MM-DD HH24:MI:SS";
const ORACLE_BC_DATE_MASK = "SYYYY-MM-DD HH24:MI:SS";

/**
 * The text the Oracle provider reads a DATE and a TIMESTAMP as (#1131): the wall clock, a leading `-` on a BC year, and
 * a fraction only where there is one.
 */
const ORACLE_ZONELESS_TEXT = /^(-?)\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,9})?$/;

/**
 * The text `Date#toISOString` writes for a year from 0000 to 9999. A year outside that range is written with a sign and
 * six digits (`-000044-...`, `+012026-...`) and does not match: Oracle has no year after 9999, and a BC year's text is
 * left for a separate change (the `Date` path itself writes one as `SYYYY`, #1498), so that text stays quoted.
 */
const ISO_INSTANT_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Which Oracle conversion function a `Date` cell is written through. The provider's own rows carry a DATE and a
 * TIMESTAMP as text since #1131, so a naive `Date` reaches this only from a host that built its rows itself.
 *
 * Oracle parses none of the literal forms a `Date` stringifies to: measured through the real export path on the Oracle
 * Free image (`Oracle AI Database 26ai Free Release 23.26.2.0.0`), an exported `'2026-08-24T07:11:12.345Z'` is
 * `ORA-01843: An invalid month was specified` for all three timestamp types and `ORA-01861: literal does not match
 * format string` for a DATE. The conversion function IS the literal here, the way `HEXTORAW` is for a RAW.
 *
 * The shape comes from the declared type, because the two shapes disagree about which fields of the `Date` are the
 * value: a naive `DATE`/`TIMESTAMP` reaches us as a `Date` the driver built by reading the stored wall clock in the Node
 * process's zone, so the fields that replay it are the local ones; a zoned column (`WITH TIME ZONE`, `WITH LOCAL TIME
 * ZONE`) reaches us as the true UTC instant, and `FROM_TZ(..., 'UTC')` keeps that instant whatever zone the replaying
 * session runs in. With no declared type the timestamp form is the fallback: Oracle's own provider always declares, the
 * naive types are the common ones, and the fallback is the shape that is exact for them.
 */
type OracleDateShape = "date" | "timestamp" | "zoned";

function oracleDateShape(declared: string | null): OracleDateShape {
  const bare = declared?.trim().toUpperCase().replace(/\s+/g, " ") ?? "";
  if (bare === "DATE") return "date";
  return bare.endsWith("TIME ZONE") ? "zoned" : "timestamp";
}

/**
 * The type a text cell of a column declared `declared` is written as: a column declared `DATE`, `TIMESTAMP[(n)]` or
 * `TIMESTAMP[(n)] WITH [LOCAL] TIME ZONE`, never by the fallback `oracleDateShape` takes. A VARCHAR2 holding
 * `2026-09-01 10:30:00` is text, and converting it would store the NLS rendering of a timestamp where the characters
 * belonged.
 */
function oracleTextType(declared: string | null): "date" | "timestamp" | "zoned" | undefined {
  const bare = declared?.trim().toUpperCase() ?? "";
  if (bare === "DATE") return "date";
  if (ORACLE_TIMESTAMP_TYPE.test(bare)) return "timestamp";
  return ORACLE_ZONED_TIMESTAMP_TYPE.test(bare) ? "zoned" : undefined;
}

/** `value`, two digits at least, so `2026-1-2 3:4:5` never reaches a format mask. */
function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/**
 * An Oracle date literal, from the local fields for a naive column and the UTC ones for a zoned column (see
 * `oracleDateShape`). The fraction is three digits and `FF3` rather than dropped: a `Date` carries milliseconds and a
 * `TIMESTAMP(6)` keeps them. `TO_DATE` is used for a declared `DATE` because a `DATE` has no fractional second at all.
 */
function oracleDateLiteral(value: Date, shape: OracleDateShape): string {
  const utc = shape === "zoned";
  const year = utc ? value.getUTCFullYear() : value.getFullYear();
  // A BC year keeps its sign in front of the zeros (`-0044`, never `0-44`) and takes the signed `SYYYY` mask, as
  // `oracleTextLiteral` does for the provider's text (#1498).
  const bc = year < 0;
  const date = `${bc ? "-" : ""}${pad(Math.abs(year), 4)}-${pad((utc ? value.getUTCMonth() : value.getMonth()) + 1)}-${pad(utc ? value.getUTCDate() : value.getDate())}`;
  const time = `${pad(utc ? value.getUTCHours() : value.getHours())}:${pad(utc ? value.getUTCMinutes() : value.getMinutes())}:${pad(utc ? value.getUTCSeconds() : value.getSeconds())}`;
  const mask = bc ? ORACLE_BC_DATE_MASK : ORACLE_DATE_MASK;
  if (shape === "date") return `TO_DATE('${date} ${time}', '${mask}')`;
  const stamp = `TO_TIMESTAMP('${date} ${time}.${pad(utc ? value.getUTCMilliseconds() : value.getMilliseconds(), 3)}', '${mask}.FF3')`;
  return utc ? `FROM_TZ(${stamp}, 'UTC')` : stamp;
}

/**
 * That text as the literal of the declared type, or undefined when it is not in that form. Quoted as it is, the text is
 * read through the session's `NLS_DATE_FORMAT`, `DD-MON-RR` by default, and refused. The mask spells the text's own
 * form instead: `SYYYY` only for a signed year, and `FF` only for a fraction. A DATE has no fractional second, so a
 * fraction is not a DATE's text. The text is digits and separators by that same match, so interpolating it needs no
 * quoting.
 */
function oracleTextLiteral(text: string, type: "date" | "timestamp"): string | undefined {
  const match = ORACLE_ZONELESS_TEXT.exec(text);
  if (match === null) return undefined;
  const [, sign, fraction] = match;
  const mask = sign === "" ? ORACLE_DATE_MASK : ORACLE_BC_DATE_MASK;
  if (type === "date") return fraction === undefined ? `TO_DATE('${text}', '${mask}')` : undefined;
  return `TO_TIMESTAMP('${text}', '${mask}${fraction === undefined ? "" : ".FF"}')`;
}

/**
 * A zoned column's cell as it arrives over HTTP (#1224), as the literal the `Date` of that instant gets, or undefined
 * when it is not that text. The text is parsed back to its `Date` and written by `oracleDateLiteral`, so the two paths
 * cannot drift apart, and only when that `Date` writes the same text again: `2026-02-30T...` and `T24:00:00.000Z` fit
 * the form but are not what `toISOString` writes for any instant.
 */
function oracleZonedTextLiteral(text: string): string | undefined {
  if (!ISO_INSTANT_TEXT.test(text)) return undefined;
  const instant = new Date(text);
  return !Number.isNaN(instant.getTime()) && instant.toISOString() === text
    ? oracleDateLiteral(instant, "zoned")
    : undefined;
}

/**
 * Oracle's typed literal: a `Date` through the conversion function its declared type's shape takes, and the provider's
 * date text, or a zoned column's ISO text, through the literal of its declared type; null for every other cell, which
 * the generic writer writes.
 */
export const oracleLiteral: TypedLiteralFunction = (value, declared) => {
  if (value instanceof Date) return oracleDateLiteral(value, oracleDateShape(declared));
  const type = oracleTextType(declared);
  if (typeof value !== "string" || type === undefined) return null;
  return (type === "zoned" ? oracleZonedTextLiteral(value) : oracleTextLiteral(value, type)) ?? null;
};

/**
 * Oracle's bound edit: a `DATE`, `TIMESTAMP` or `TIMESTAMP WITH [LOCAL] TIME ZONE` edit wrapped around its bind
 * placeholder, or null when the column or text is not one (#1807), which binds the text unchanged.
 *
 * `oracledb` binds a string parameter as `DB_TYPE_VARCHAR`, which Oracle reads into a date or timestamp column through
 * the session's `NLS_DATE_FORMAT`, `NLS_TIMESTAMP_FORMAT` or `NLS_TIMESTAMP_TZ_FORMAT`. Measured 2026-10-18 on Oracle AI
 * Database 26ai Free 23.26.3.0.0 (`oracledb` 26.0.0, `TZ=Europe/Istanbul`): a bare `:1` bind was refused with
 * `ORA-01861: literal does not match format string` on `DATE` and `ORA-01843: An invalid month was specified.` on the
 * three timestamp types, while `:1` wrapped in `TO_DATE(:1, '[S]YYYY-MM-DD HH24:MI:SS')`, `TO_TIMESTAMP(:1,
 * '[S]YYYY-MM-DD HH24:MI:SS[.FF]')` or `FROM_TZ(TO_TIMESTAMP(:1, 'YYYY-MM-DD HH24:MI:SS.FF3'), 'UTC')` stored each value
 * equal on the server, BC dates included. Matched by the same patterns and masks the SQL INSERT export uses.
 */
export const oracleBoundEdit: BoundEditFunction = (text, declared, bind) => {
  const bare = declared?.trim().toUpperCase() ?? "";
  if (bare === "DATE" || ORACLE_TIMESTAMP_TYPE.test(bare)) {
    const match = ORACLE_ZONELESS_TEXT.exec(text);
    if (match === null) return null;
    const [, sign, fraction] = match;
    const mask = sign === "" ? ORACLE_DATE_MASK : ORACLE_BC_DATE_MASK;
    if (bare === "DATE") return fraction === undefined ? `TO_DATE(${bind(text)}, '${mask}')` : null;
    return `TO_TIMESTAMP(${bind(text)}, '${mask}${fraction === undefined ? "" : ".FF"}')`;
  }
  if (ORACLE_ZONED_TIMESTAMP_TYPE.test(bare) && ISO_INSTANT_TEXT.test(text)) {
    const instant = new Date(text);
    if (!Number.isNaN(instant.getTime()) && instant.toISOString() === text) {
      return `FROM_TZ(TO_TIMESTAMP(${bind(text.slice(0, -1).replace("T", " "))}, '${ORACLE_DATE_MASK}.FF3'), 'UTC')`;
    }
  }
  return null;
};
