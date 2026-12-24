/** Which settings stand on one line of a card (src/components/admin/settings/setting-groups.ts). */
import { expect, test } from "bun:test";
import { cardLines } from "@/components/admin/settings/setting-groups";
import { BUCKETS } from "@/lib/api/rate-limit";
import { SETTINGS } from "@/lib/settings/definitions";
import { limitRows, rateLimitRows, settingRow } from "../../../helpers/settings-answer";

const names = (lines: ReturnType<typeof cardLines>) => lines.map((line) => line.map(({ name }) => name));

test("each limit the page edits stands on one line with the window its reader takes", () => {
  const rows = SETTINGS.filter(({ group, control }) => group === "rate-limits" && control !== undefined);
  const read = Object.values(BUCKETS).flatMap((spec) =>
    "max" in spec || "environmentOnly" in spec ? [] : [[spec.maxVar as string, spec.windowVar as string]],
  );
  expect(read).toHaveLength(8);
  expect(
    names(cardLines(rows.map((row) => settingRow({ name: row.name, group: row.group, label: row.label })))),
  ).toEqual(read);
});

test("a setting without a window has a line of its own, and so has a window without its limit", () => {
  const [limit, window] = rateLimitRows();
  expect(names(cardLines([...limitRows(), window]))).toEqual([
    ["OBJECT_DOWNLOAD_MAX_BYTES"],
    ["OBJECT_UPLOAD_MAX_BYTES"],
    ["RATE_LIMIT_AI_WINDOW_SEC"],
  ]);
  expect(names(cardLines([window, limit]))).toEqual([["RATE_LIMIT_AI_MAX", "RATE_LIMIT_AI_WINDOW_SEC"]]);
});
