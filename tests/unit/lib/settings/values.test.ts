/**
 * Where a setting's value comes from (src/lib/settings/values.ts): the environment, then the stored settings, then the
 * reader's default. Each case runs over every setting the page edits, so a new one joins by itself.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EDITABLE_SETTINGS } from "@/lib/settings/definitions";
import { unknownSettingSentence } from "@/lib/settings/unknown";
import {
  environmentText,
  lockedBy,
  readSetting,
  type SettingReading,
  settingSource,
  settingsUpToDate,
  type UnknownReason,
} from "@/lib/settings/values";
import { settingsChecks, useStoredSettings } from "../../../helpers/stored-settings";

const REASONS: readonly UnknownReason[] = ["unread", "refused", "invalid"];

describe.each([...EDITABLE_SETTINGS.keys()])("%s", (name) => {
  const before = process.env[name];
  let remove = () => {};
  beforeEach(() => {
    delete process.env[name];
  });
  afterEach(() => {
    remove();
    remove = () => {};
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });

  test("the environment wins over the store, unchanged", () => {
    remove = useStoredSettings({ [name]: "7" });
    process.env[name] = " 5 ";
    expect(readSetting(name)).toEqual({ from: "environment", text: " 5 " });
    expect(environmentText(name)).toBe(" 5 ");
    expect(lockedBy(name)).toBe(name);
  });

  test("a blank variable counts as not set", () => {
    remove = useStoredSettings({ [name]: "7" });
    for (const blank of ["", "   ", "\n"]) {
      process.env[name] = blank;
      expect(readSetting(name)).toEqual({ from: "store", text: "7" });
      expect(environmentText(name)).toBeUndefined();
      expect(lockedBy(name)).toBeNull();
    }
  });

  test("the default applies where nothing is stored, and without a service", () => {
    expect(readSetting(name)).toEqual({ from: "default" });
    remove = useStoredSettings({ [name]: null });
    expect(readSetting(name)).toEqual({ from: "default" });
  });

  test("unknown stays unknown, and a variable settles it", () => {
    for (const reason of REASONS) {
      delete process.env[name];
      remove = useStoredSettings(reason);
      expect(readSetting(name)).toEqual({ from: "unknown", reason });
      process.env[name] = "5";
      expect(readSetting(name)).toEqual({ from: "environment", text: "5" });
      remove();
    }
  });

  test("a source of its own is asked in place of the service, after the environment", () => {
    remove = useStoredSettings({ [name]: "7" });
    const draft = settingSource((): SettingReading => ({ from: "store", text: "9" }));
    expect(draft(name)).toEqual({ from: "store", text: "9" });
    expect(settingSource(undefined)(name)).toEqual({ from: "default" });
    process.env[name] = "5";
    expect(draft(name)).toEqual({ from: "environment", text: "5" });
  });

  test("an unknown value has a sentence for each reason, which names the setting", () => {
    expect(REASONS.map((reason) => unknownSettingSentence(name, reason))).toEqual([
      `Studio could not read its stored settings, so it does not know ${name}. Try again in a moment.`,
      `The stored settings are not in force, so Studio does not know ${name}. An administrator decides about them on Admin, Settings.`,
      `The stored value of ${name} cannot be used. An administrator can change it on Admin, Settings.`,
    ]);
  });
});

describe("settingsUpToDate", () => {
  test("resolves without a service", async () => {
    expect(await settingsUpToDate()).toBeUndefined();
  });

  test("waits for the check of the installed service", async () => {
    const order: string[] = [];
    const remove = useStoredSettings({}, async () => {
      await Promise.resolve();
      order.push("checked");
    });
    try {
      await settingsUpToDate();
      order.push("went on");
      expect(order).toEqual(["checked", "went on"]);
      expect(settingsChecks()).toBe(1);
    } finally {
      remove();
    }
    await settingsUpToDate();
    expect(settingsChecks()).toBe(1);
  });
});
