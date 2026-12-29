/** How many columns of a result a narrow card holds (#3891). The rest are named under it, never cut in the middle. */

/** A character of the card's 12 px text, the space around a cell, and the widest a column gets before its text is cut. */
const CHARACTER_PX = 7;
const CELL_SPACE_PX = 16;
export const WIDEST_COLUMN_PX = 180;

/** `columns` holds the texts of each column, its name first. At least one column is shown of a result that has any. */
export function visibleColumns(columns: readonly (readonly string[])[], widthPx: number): number {
  let used = 0;
  let shown = 0;
  for (const texts of columns) {
    const longest = texts.reduce((most, text) => Math.max(most, text.length), 0);
    used += Math.min(longest * CHARACTER_PX + CELL_SPACE_PX, WIDEST_COLUMN_PX);
    if (used > widthPx && shown > 0) break;
    shown += 1;
  }
  return shown;
}
