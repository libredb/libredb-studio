/** How long the end of a reply that writes in circles is, in characters, without anything new in it. */
const NOTHING_NEW = 4_000;

/**
 * The pieces that end is read in, in characters. Each begins in the middle of another, so what is new within 40
 * characters stands whole in one of them, however wide the lines are.
 */
const PIECE = 80;

/** How much a reply grows, in characters, before it is read again. */
const STEP = 200;

/**
 * Whether a reply writes in circles: its last 4,000 characters hold nothing new, every 40 of them stood in it before.
 * A script that does the same to forty tables names a new one every few lines, so it does not.
 */
export function writesInCircles(text: string): boolean {
  if (text.length < NOTHING_NEW + PIECE) return false;
  for (let at = text.length - PIECE; at >= text.length - NOTHING_NEW; at -= PIECE / 2) {
    if (text.indexOf(text.slice(at, at + PIECE)) === at) return false;
  }
  return true;
}

/**
 * Reads a reply piece by piece as it comes, and says of each piece whether the reply writes in circles with it.
 *
 * A model that has begun to do so does not stop by itself. Measured on `qwen3.6:35b`: one reply of 1,910 held 63,716
 * characters and 22 different sentences when the time for one reply was over. This sees it after 7,200 characters, and
 * sees none in the others. A long list of equal lines looks the same, so the model is told to write one of them and how
 * many there are: asked for 250 such lines, it was at the 846th and did not find the end of them either.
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
