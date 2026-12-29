import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A table a model wrote with pipes: a header line, the rule under it, and every following line that holds a pipe. */
interface PipeTable {
  readonly header: readonly string[];
  /** Whether each column is set to the right, which is how a model marks a column of numbers. */
  readonly right: readonly boolean[];
  readonly rows: readonly (readonly string[])[];
  /** How many lines the table takes. */
  readonly lines: number;
}

/** One cell of the rule between the header and the rows: dashes, with a colon on the side the column is set to. */
const RULE_CELL = /^:?-+:?$/;

/** The cells of a line, an escaped pipe kept inside its cell. */
function cellsOf(line: string): string[] {
  const cells = line
    .trim()
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));
  if (cells[0] === "") cells.shift();
  if (cells.at(-1) === "") cells.pop();
  return cells;
}

/** The table that starts at `lines[at]`, or null where the line under it is no rule of as many columns. */
export function readPipeTable(lines: readonly string[], at: number): PipeTable | null {
  const rule = lines[at + 1];
  if (rule === undefined || !lines[at].includes("|") || !rule.includes("|")) return null;
  const header = cellsOf(lines[at]);
  const marks = cellsOf(rule);
  if (marks.length !== header.length || !marks.every((mark) => RULE_CELL.test(mark))) return null;

  const rows: string[][] = [];
  for (let next = at + 2; next < lines.length && lines[next].includes("|"); next += 1) {
    const cells = cellsOf(lines[next]);
    // Every column has a cell, and what a row holds beyond the last column stays in it rather than being dropped.
    rows.push(
      header.map((_, column) =>
        column === header.length - 1 ? cells.slice(column).join(" | ") : (cells[column] ?? ""),
      ),
    );
  }
  return {
    header,
    right: marks.map((mark) => mark.endsWith(":") && !mark.startsWith(":")),
    rows,
    lines: rows.length + 2,
  };
}

/** Draws the table, each cell through `inline`, in a box of its own that scrolls sideways. */
export function PipeTableView({
  table: { header, right, rows },
  className,
  inline,
}: {
  readonly table: PipeTable;
  readonly className: string;
  readonly inline: (text: string) => ReactNode;
}) {
  const cell = (column: number): string => cn("px-2 py-1 align-top", right[column] ? "text-right" : "text-left");
  return (
    <div className="mt-1 overflow-x-auto rounded border border-hairline">
      <table className={cn("w-full", className)}>
        <thead>
          <tr className="border-b border-hairline">
            {header.map((title, column) => (
              <th key={column} scope="col" className={cn(cell(column), "font-medium text-fg-secondary")}>
                {inline(title)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-b border-hairline last:border-0">
              {row.map((value, column) => (
                <td key={column} className={cell(column)}>
                  {inline(value)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
