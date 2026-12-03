/**
 * The assertions the ported tests use, in one place.
 *
 * They exist because the legacy modules were written and run standalone first, with `node:assert`, and their tests
 * kept each `assert` call's shape, expressed here in terms of `bun:test`'s `expect`. Every helper is one line, so the
 * translation is readable rather than trusted.
 */
import { expect } from "bun:test";

/** The third argument is the message `node:assert` took, kept so no assertion loses its note. */
export const expectBe = (actual: unknown, expected: unknown, note?: string): void =>
  void expect(actual, note).toBe(expected as never);
export const expectNotBe = (actual: unknown, expected: unknown): void =>
  void expect(actual).not.toBe(expected as never);
export const expectEqual = (actual: unknown, expected: unknown): void => void expect(actual).toEqual(expected as never);
export const expectNotEqual = (actual: unknown, expected: unknown): void =>
  void expect(actual).not.toEqual(expected as never);
export const expectMatch = (actual: string, pattern: RegExp): void => void expect(actual).toMatch(pattern);
/**
 * An assertion function, not a plain call: `node:assert`'s `ok` narrows the type of what it is given, and a test that
 * reads a field after it would stop compiling without the narrowing.
 */
export function expectTruthy(actual: unknown, note?: string): asserts actual {
  expect(actual, note).toBeTruthy();
}
export const expectThrows = (fn: () => unknown, like?: unknown): void =>
  void (like === undefined ? expect(fn).toThrow() : expect(fn).toThrow(like as never));

/**
 * Whether `promise` rejects, and with what `like` describes.
 *
 * The promise is settled with a plain await before anything is asserted, never handed to `expect(...).rejects`: on
 * windows-latest with Bun 1.4.4, `rejects` on a promise a later timer settles spins at full CPU, so no test here asserts
 * on a promise it has not already settled.
 */
export const expectRejects = async (promise: Promise<unknown>, like?: unknown): Promise<void> => {
  let settled: { rejected: true; error: unknown } | { rejected: false } = { rejected: false };
  try {
    await promise;
  } catch (error) {
    settled = { rejected: true, error };
  }
  if (!settled.rejected) throw new Error("expected the promise to reject, and it resolved");
  const { error } = settled;
  const thrower = (): never => {
    throw error;
  };
  if (like === undefined) expect(thrower).toThrow();
  else expect(thrower).toThrow(like as never);
};
