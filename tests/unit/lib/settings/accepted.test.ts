/** What the page takes as a setting's new value (src/lib/settings/accepted.ts), and that each default is among it. */
import { describe, expect, test } from "bun:test";
import { OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES } from "@/lib/api/object-download";
import { OBJECT_UPLOAD_DEFAULT_MAX_BYTES } from "@/lib/api/object-upload-limits";
import { acceptedText, SETTING_TEXT_MAX } from "@/lib/settings/accepted";
import { EDITABLE_SETTINGS, type EditableSettingName, isEditableSetting } from "@/lib/settings/definitions";

/** The default each editable setting's reader falls back to; a new editable setting does not compile without its own. */
const READER_DEFAULTS: Record<EditableSettingName, string> = {
  OBJECT_DOWNLOAD_MAX_BYTES: String(OBJECT_DOWNLOAD_DEFAULT_MAX_BYTES),
  OBJECT_UPLOAD_MAX_BYTES: String(OBJECT_UPLOAD_DEFAULT_MAX_BYTES),
};

const EMPTY = "Type a value, or use the default.";
const TOO_LONG = "A value is at most 4096 characters long.";
const CONTROL = "A value cannot hold a line break or another control character.";

describe.each([
  ["OBJECT_DOWNLOAD_MAX_BYTES", "Type a whole number of bytes, or 0: downloads are off."],
  ["OBJECT_UPLOAD_MAX_BYTES", "Type a whole number of bytes, or 0: uploads are off."],
] as const)("%s", (name, notANumber) => {
  test.each([
    ["0", "0"],
    ["1", "1"],
    [" 1048576\n", "1048576"],
    ["9007199254740991", "9007199254740991"],
  ])("takes %j as %j", (typed, text) => {
    expect(acceptedText(name, typed)).toEqual({ text });
  });

  test.each([
    ["", EMPTY],
    [" \n ", EMPTY],
    ["-1", notANumber],
    ["1.5", notANumber],
    ["1e9", notANumber],
    ["2 GiB", notANumber],
    ["9007199254740992", notANumber],
    ["9007199254740993", notANumber],
    ["1\n2", CONTROL],
    ["1\u00002", CONTROL],
    ["1\u20282", CONTROL],
  ])("refuses %j", (typed, problem) => {
    expect(acceptedText(name, typed)).toEqual({ problem });
  });

  test("refuses a text longer than a setting holds, spaces around it not counted", () => {
    expect(acceptedText(name, "9".repeat(SETTING_TEXT_MAX + 1))).toEqual({ problem: TOO_LONG });
    expect(acceptedText(name, `1${" ".repeat(SETTING_TEXT_MAX)}`)).toEqual({ text: "1" });
  });
});

test("every editable setting has a control and every control an accepted default", () => {
  expect(Object.keys(READER_DEFAULTS).sort()).toEqual([...EDITABLE_SETTINGS.keys()].sort());
  for (const name of EDITABLE_SETTINGS.keys()) {
    expect(acceptedText(name, READER_DEFAULTS[name]), name).toEqual({ text: READER_DEFAULTS[name] });
  }
});

test("a name is editable only where it has a control of its own", () => {
  expect(["OBJECT_UPLOAD_MAX_BYTES", "JWT_SECRET", "toString", ""].filter(isEditableSetting)).toEqual([
    "OBJECT_UPLOAD_MAX_BYTES",
  ]);
});
