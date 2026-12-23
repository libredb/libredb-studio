/** How much of the end of a reply is looked for. Shorter pieces come back in honest text: a heading, a line of a list. */
const PIECE = 160;

/** How often it stands before that in a reply that is stopped. */
const TIMES = 3;

/**
 * Whether a reply writes in circles: its last characters stand in it three times before.
 *
 * A model that has begun to do so does not stop by itself. Measured on `qwen3.6:35b`: one reply of 1,631 wrote 23
 * sentences 874 times, until the time for one reply was over. This stops it after 4,000 of its 63,716 characters, and
 * stops none of the others.
 */
export function writesInCircles(text: string): boolean {
  const last = text.slice(-PIECE);
  let found = 0;
  for (let at = text.indexOf(last); at !== -1 && at + PIECE < text.length; at = text.indexOf(last, at + PIECE)) {
    found += 1;
    if (found === TIMES) return true;
  }
  return false;
}
