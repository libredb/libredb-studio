/** A shorter reply is let be. It can be a list of many rows that are alike, and to write it costs a few seconds. */
const LONG_REPLY = 4_000;

/** How much of the end of a reply is looked for. Shorter pieces come back in honest text: a heading, a line of a list. */
const PIECE = 160;

/** How often it stands before that in a reply that writes in circles. */
const TIMES = 3;

/** How much a reply grows, in characters, before it is read again. */
const STEP = 200;

/** Whether a reply writes in circles: it is long, and its last characters stand in it three times before. */
export function writesInCircles(text: string): boolean {
  if (text.length < LONG_REPLY) return false;
  const last = text.slice(-PIECE);
  let found = 0;
  for (let at = text.indexOf(last); at !== -1 && at + PIECE < text.length; at = text.indexOf(last, at + PIECE)) {
    found += 1;
    if (found === TIMES) return true;
  }
  return false;
}

/**
 * Reads a reply piece by piece as it comes, and says of each piece whether the reply writes in circles with it.
 *
 * A model that has begun to do so does not stop by itself. Measured on `qwen3.6:35b`: one reply of 1,631 held 63,716
 * characters and 22 different sentences when the time for one reply was over. This sees it after 4,000 characters, and
 * sees none in the others. An honest reply can look the same, a table with many equal rows for one, so what is done
 * about it must not lose the reply for good.
 */
export function circlesReader(): (piece: string) => boolean {
  let text = "";
  let read = 0;
  return (piece) => {
    text += piece;
    if (text.length - read < STEP) return false;
    read = text.length;
    return writesInCircles(text);
  };
}
