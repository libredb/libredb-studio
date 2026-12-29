import { describe, expect, test } from "bun:test";
import { parseColor, type Rgb, toOklab } from "../helpers/contrast";

/**
 * The theme tests measure colour with the matrices in tests/helpers/contrast.ts, so both directions are held here to
 * values that do not come from that file: the reference colours of web-platform-tests, css/css-color/oklab-001 to 007
 * and oklch-001 to 007 (https://github.com/web-platform-tests/wpt/tree/master/css/css-color), the W3C's tests for
 * CSS Color 4, section "Specifying Oklab and OkLCh". Each value is copied from the file its row names.
 *
 * The a row of the sRGB to Oklab matrix was once typed with -0.2429228246 for -2.428592205 and with the sign of its s
 * term flipped: every contrast ratio stayed right, since none converts a colour to Oklab, and every separation figure was
 * wrong. A round trip through both matrices would not be enough here, because it passes when the two hold a matching
 * error.
 */
const percent = (r: number, g: number, b: number): Rgb => [r / 100, g / 100, b / 100];

/** The published values are rounded to five decimals of a 0 to 1 scale, and the helper is within 0.000005 of each. */
const TOLERANCE = 0.00001;

function largestError(actual: Rgb, expected: Rgb): number {
  return Math.max(...actual.map((value, index) => Math.abs(value - expected[index])));
}

describe("the contrast helper's Oklab conversion gives the published values", () => {
  test.each<[string, Rgb, Rgb]>([
    ["oklab-001", parseColor("#008000").rgb, [0.51975, -0.1403, 0.10768]],
    ["oklab-002", parseColor("#000000").rgb, [0, 0, 0]],
    ["oklab-003", parseColor("#ffffff").rgb, [1, 0, 0]],
    ["oklab-004", percent(48.477, 34.29, 38.412), [0.5, 0.05, 0]],
    ["oklab-005", percent(29.264, 70.096, 63.017), [0.7, -0.1, 0]],
    ["oklab-006", percent(73.942, 60.484, 19.65), [0.7, 0, 0.125]],
    ["oklab-007", percent(27.888, 38.072, 89.414), [0.55, 0, -0.2]],
  ])("sRGB to Oklab, %s", (_file, rgb, oklab) => {
    expect(largestError(toOklab(rgb), oklab)).toBeLessThan(TOLERANCE);
  });

  test.each<[string, string, Rgb]>([
    ["oklch-001", "oklch(51.975% 0.17686 142.495)", parseColor("#008000").rgb],
    ["oklch-002", "oklch(0% 0 0)", parseColor("#000000").rgb],
    ["oklch-003", "oklch(100% 0 0)", parseColor("#ffffff").rgb],
    ["oklch-004", "oklch(50% 0.2 0)", percent(70.492, 2.351, 37.073)],
    ["oklch-005", "oklch(50% 0.2 270)", percent(23.056, 31.73, 82.628)],
    ["oklch-006", "oklch(80% 0.15 160)", percent(32.022, 85.805, 61.147)],
    ["oklch-007", "oklch(55% 0.15 345)", percent(67.293, 27.791, 52.28)],
  ])("OkLCh to sRGB, %s", (_file, oklch, rgb) => {
    expect(largestError(parseColor(oklch).rgb, rgb)).toBeLessThan(TOLERANCE);
  });
});
