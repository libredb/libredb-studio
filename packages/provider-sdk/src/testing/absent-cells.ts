/**
 * The absent cells of a batch of a result that states sparse rows, as the memory test transport carries them.
 *
 * In such a result a row's own cell whose value is `undefined` is a member the row lacks (`ResultSource.sparseRows`).
 * JSON has no `undefined`, so the batch's frame carries `null` in each absent place and `absent`, the `[row, cell]`
 * index pair of each such place in ascending order, present only when the batch has one (`RowBatchFrame`). A row's
 * measured size is then the UTF-8 length of its JSON text in the frame, as the pump measures an absent cell as `null`.
 * `sparseFrameOfBatch` writes that form on the provider's side, and `sparseBatchOfFrame` reads it back on the host's.
 */
import { isPlainRecord, pointerTo, readOwn } from "../calls/records";
import type { RowBatch } from "../calls/types";
import { FrameRefusalError } from "./frames";
import type { RowBatchFrame } from "./shapes";

/** The refusal of the `result.next` answer at `pointer`, thrown. */
function refuseAt(pointer: string): never {
  throw new FrameRefusalError([{ rule: "frame-value-unreadable", call: "result.next", part: "answer", pointer }]);
}

/**
 * `batch`, what a source of a result that states sparse rows answered, in its frame form: a copy whose rows have
 * `null` in each place where a row's own cell is `undefined`, an array hole kept a hole, with `absent` naming those
 * places when there is one. A batch that is no plain record, or whose `rows` is not an own data array, is answered as it is, and a
 * row that is not an array is kept as it is, so the frame's reader refuses each by its shape.
 *
 * @throws {FrameRefusalError} For a batch that holds a key `absent` of its own, which the frame keeps for its pairs.
 */
export function sparseFrameOfBatch(batch: unknown): unknown {
  if (!isPlainRecord(batch)) return batch;
  if (readOwn(batch, "absent").kind !== "absent") refuseAt("/absent");
  const rows = readOwn(batch, "rows");
  if (rows.kind !== "data" || !Array.isArray(rows.value)) return batch;
  const absent: [number, number][] = [];
  const framedRows = (rows.value as readonly unknown[]).map((row: unknown, rowIndex) => {
    if (!Array.isArray(row)) return row;
    const cells: readonly unknown[] = row;
    const framed: unknown[] = new Array(cells.length);
    for (let cellIndex = 0; cellIndex < cells.length; cellIndex += 1) {
      if (!(cellIndex in cells)) continue;
      const cell = cells[cellIndex];
      if (cell === undefined) absent.push([rowIndex, cellIndex]);
      framed[cellIndex] = cell === undefined ? null : cell;
    }
    return framed;
  });
  const fields = batch as Readonly<Record<string, unknown>>;
  return {
    ...Object.fromEntries(Object.keys(batch).map((key) => [key, key === "rows" ? framedRows : fields[key]])),
    ...(absent.length > 0 ? { absent } : {}),
  };
}

/**
 * The batch `frame`, a decoded `result.next` answer its shape admitted, as the host receives it: `frame` itself when it
 * carries no `absent`, and otherwise its rows copied with `undefined` in each place a pair names.
 *
 * @throws {FrameRefusalError} As `frame-value-unreadable` at `/absent` for an `absent` on a result `sparseRows` does
 * not state, or an empty one, and at the pair for a pair that is not two indexes of a cell of the batch, that does not
 * follow the pair before it in ascending order, or that names a cell that is not `null`.
 */
export function sparseBatchOfFrame(frame: RowBatchFrame, sparseRows: boolean): RowBatch {
  const absent = frame.absent;
  if (absent === undefined) return frame;
  if (!sparseRows || absent.length === 0) refuseAt("/absent");
  const rows = frame.rows.map((row) => [...row]);
  let previous: readonly [number, number] | undefined;
  absent.forEach((pair, index) => {
    const at = pointerTo("/absent", index);
    if (pair.length !== 2) refuseAt(at);
    const [row, cell] = pair as readonly [number, number];
    if (!Number.isSafeInteger(row) || !Number.isSafeInteger(cell) || row < 0 || cell < 0) refuseAt(at);
    if (row >= rows.length || cell >= (rows[row] as unknown[]).length) refuseAt(at);
    if (previous !== undefined && (row < previous[0] || (row === previous[0] && cell <= previous[1]))) refuseAt(at);
    if ((rows[row] as unknown[])[cell] !== null) refuseAt(at);
    (rows[row] as unknown[])[cell] = undefined;
    previous = [row, cell];
  });
  return { rows, done: frame.done };
}
