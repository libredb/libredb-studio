import { describe, expect, test } from "bun:test";
import { isSilentCut } from "@/lib/agent/context/window/silent-cut";

/** A reply whose reported input is under 40% of what was sent was made from a part of the request (#3884). */
describe("isSilentCut", () => {
  test("41% of the estimate is accepted, 40% too, and 39% is a cut", () => {
    expect(isSilentCut(10_000, 4_100)).toBe(false);
    expect(isSilentCut(10_000, 4_000)).toBe(false);
    expect(isSilentCut(10_000, 3_999)).toBe(true);
    expect(isSilentCut(10_000, 3_900)).toBe(true);
  });

  test("the measured case: 60 of about 6,400 tokens is a cut, and 3,636 of 3,600 is none", () => {
    expect(isSilentCut(6_400, 60)).toBe(true);
    expect(isSilentCut(3_600, 3_636)).toBe(false);
  });

  test("a size that was not reported is not judged, and neither is a zero, which is how an old server left it out", () => {
    expect(isSilentCut(10_000, undefined)).toBe(false);
    expect(isSilentCut(10_000, 0)).toBe(false);
  });
});
