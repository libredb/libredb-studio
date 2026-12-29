/**
 * The SHA-256 of a text, for the browser.
 *
 * `crypto.subtle` exists only on a secure origin, and a Studio that is opened over plain HTTP on a local network has
 * none. The hash says whether a text changed. Nothing secret is built on it, and the server hashes with `node:crypto`.
 */
const BLOCK_BYTES = 64;
const LENGTH_BYTES = 8;

/** The first 32 bits of the fraction of a root of a prime, which is how the standard defines its constants. */
const fraction = (root: number): number => Math.floor((root % 1) * 2 ** 32);

function primes(count: number): number[] {
  const found: number[] = [];
  for (let next = 2; found.length < count; next += 1) {
    if (found.every((prime) => next % prime !== 0)) found.push(next);
  }
  return found;
}

const PRIMES = primes(64);
const ROUNDS = PRIMES.map((prime) => fraction(Math.cbrt(prime)));
const START = PRIMES.slice(0, 8).map((prime) => fraction(Math.sqrt(prime)));

const rotated = (word: number, bits: number): number => (word >>> bits) | (word << (32 - bits));

/** In lower-case hex. */
export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const blocks = Math.ceil((bytes.length + 1 + LENGTH_BYTES) / BLOCK_BYTES);
  const padded = new Uint8Array(blocks * BLOCK_BYTES);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(padded.length - LENGTH_BYTES, BigInt(bytes.length * 8));

  const state = Uint32Array.from(START);
  const words = new Uint32Array(ROUNDS.length);
  for (let block = 0; block < padded.length; block += BLOCK_BYTES) {
    for (let at = 0; at < words.length; at += 1) {
      if (at < 16) {
        words[at] = view.getUint32(block + at * 4);
        continue;
      }
      const [early, late] = [words[at - 15], words[at - 2]];
      const mixedEarly = rotated(early, 7) ^ rotated(early, 18) ^ (early >>> 3);
      const mixedLate = rotated(late, 17) ^ rotated(late, 19) ^ (late >>> 10);
      words[at] = words[at - 16] + mixedEarly + words[at - 7] + mixedLate;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let at = 0; at < words.length; at += 1) {
      const chosen = (e & f) ^ (~e & g);
      const major = (a & b) ^ (a & c) ^ (b & c);
      const first = (h + (rotated(e, 6) ^ rotated(e, 11) ^ rotated(e, 25)) + chosen + ROUNDS[at] + words[at]) | 0;
      const second = ((rotated(a, 2) ^ rotated(a, 13) ^ rotated(a, 22)) + major) | 0;
      [a, b, c, d, e, f, g, h] = [(first + second) | 0, a, b, c, (d + first) | 0, e, f, g];
    }
    for (const [at, word] of [a, b, c, d, e, f, g, h].entries()) state[at] += word;
  }
  return Array.from(state, (word) => word.toString(16).padStart(8, "0")).join("");
}
