/**
 * A SQL Server column's declaration, length, precision and scale included, built from the `sys.columns` facts the
 * object detail reads.
 *
 * `sys.types.name` is the bare word (`varchar`, `decimal`, `nvarchar`), and DDL written from it alone is not the
 * column it came from: the server reads `varchar` as `varchar(1)`, `nvarchar` as `nvarchar(1)` and `decimal` as
 * `decimal(18,0)`, so a schema diff's migration that re-created `name varchar(50)` from the bare word cut every value
 * to one character. The detail keeps the bare word as the column's type and answers this beside it, as the column's
 * declared type.
 */

/** The `sys.columns` facts a declaration is built from; `max_length` is in bytes, and -1 is `max`. */
export interface MssqlTypeFacts {
  /** The declared type's own name, `sys.types.name`: a system type's word, or an alias type's name. */
  readonly data_type: string;
  readonly max_length?: number | null;
  readonly precision?: number | null;
  readonly scale?: number | null;
}

/** The types declared with a length, and how many bytes one unit of that length takes: an `nchar`'s is two. */
const BYTES_PER_UNIT: ReadonlyMap<string, number> = new Map([
  ["binary", 1],
  ["char", 1],
  ["nchar", 2],
  ["nvarchar", 2],
  ["varbinary", 1],
  ["varchar", 1],
]);

/** The types declared with a precision and a scale. */
const PRECISION_AND_SCALE: ReadonlySet<string> = new Set(["decimal", "numeric"]);

/** The types declared with a fractional seconds scale alone. */
const SCALE_ONLY: ReadonlySet<string> = new Set(["datetime2", "datetimeoffset", "time"]);

/**
 * The declaration of the column `row` describes, or undefined where the row carries no fact to build it from: a read
 * that selected no length, or a numeric or time type whose precision or scale came back NULL. A type outside the three
 * families (`int`, `float`, `uniqueidentifier`, an alias type such as `Phone`) declares no modifier and is its own
 * name.
 */
export function mssqlDeclaredType(row: MssqlTypeFacts): string | undefined {
  if (typeof row.max_length !== "number") return undefined;
  const type = row.data_type;
  const unit = BYTES_PER_UNIT.get(type);
  if (unit !== undefined) return `${type}(${row.max_length === -1 ? "max" : row.max_length / unit})`;
  if (PRECISION_AND_SCALE.has(type)) {
    return typeof row.precision === "number" && typeof row.scale === "number"
      ? `${type}(${row.precision},${row.scale})`
      : undefined;
  }
  if (SCALE_ONLY.has(type)) return typeof row.scale === "number" ? `${type}(${row.scale})` : undefined;
  return type;
}
