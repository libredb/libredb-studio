import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  aiOnUserConnectionsEnabled,
  resetUserConnectionsAiWarning,
  USER_CONNECTIONS_AI_ENV,
} from "@/lib/config/user-connections-ai";
import { logger } from "@/lib/logger";
import { useStoredSettings } from "../../../helpers/stored-settings";

const original = process.env.LIBREDB_AI_ON_USER_CONNECTIONS;

beforeEach(() => {
  delete process.env.LIBREDB_AI_ON_USER_CONNECTIONS;
  resetUserConnectionsAiWarning();
});

afterEach(() => {
  if (original === undefined) delete process.env.LIBREDB_AI_ON_USER_CONNECTIONS;
  else process.env.LIBREDB_AI_ON_USER_CONNECTIONS = original;
  resetUserConnectionsAiWarning();
});

describe("aiOnUserConnectionsEnabled", () => {
  test("names the variable it reads", () => {
    expect(USER_CONNECTIONS_AI_ENV).toBe("LIBREDB_AI_ON_USER_CONNECTIONS");
  });

  test("unset is off", () => {
    expect(aiOnUserConnectionsEnabled()).toBe(false);
  });

  test.each(["", "false", "0", "off", "no", " FALSE ", "'off'"])("%p is off", (value) => {
    process.env.LIBREDB_AI_ON_USER_CONNECTIONS = value;
    expect(aiOnUserConnectionsEnabled()).toBe(false);
  });

  test.each(["true", "1", "on", "yes", '"true"', " Yes "])("%p is on", (value) => {
    process.env.LIBREDB_AI_ON_USER_CONNECTIONS = value;
    expect(aiOnUserConnectionsEnabled()).toBe(true);
  });

  test("an unrecognized value is off and logs one error per process", () => {
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "maybe";
      expect(aiOnUserConnectionsEnabled()).toBe(false);
      expect(aiOnUserConnectionsEnabled()).toBe(false);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0][0]).toBe(
        'Unrecognized LIBREDB_AI_ON_USER_CONNECTIONS value "maybe"; Agent, Plan and MCP stay off for user connections. Accepted values: "true", "1", "on" or "yes" to turn them on, "false", "0", "off" or "no" to keep them off',
      );
      expect(error.mock.calls[0][2]).toEqual({ route: "user-connections-ai" });
    } finally {
      error.mockRestore();
    }
  });

  test("a stored value applies after the environment, and a changed one at once", () => {
    for (const [stored, on] of [
      ["true", true],
      ["false", false],
      [null, false],
    ] as const) {
      const remove = useStoredSettings({ LIBREDB_AI_ON_USER_CONNECTIONS: stored });
      try {
        delete process.env.LIBREDB_AI_ON_USER_CONNECTIONS;
        expect(aiOnUserConnectionsEnabled(), String(stored)).toBe(on);
        process.env.LIBREDB_AI_ON_USER_CONNECTIONS = on ? "off" : "on";
        expect(aiOnUserConnectionsEnabled(), String(stored)).toBe(!on);
      } finally {
        remove();
      }
    }
  });

  test("an unknown stored value is off and logs nothing, and a variable settles it", () => {
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const remove = useStoredSettings("refused");
    try {
      expect(aiOnUserConnectionsEnabled()).toBe(false);
      expect(error).not.toHaveBeenCalled();
      process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "true";
      expect(aiOnUserConnectionsEnabled()).toBe(true);
    } finally {
      remove();
      error.mockRestore();
    }
  });

  test("a source of its own is asked in place of the stored settings", () => {
    expect(aiOnUserConnectionsEnabled(() => ({ from: "store", text: "true" }))).toBe(true);
  });

  test("is read on every call, so a changed environment is answered at once", () => {
    process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "on";
    expect(aiOnUserConnectionsEnabled()).toBe(true);
    delete process.env.LIBREDB_AI_ON_USER_CONNECTIONS;
    expect(aiOnUserConnectionsEnabled()).toBe(false);
  });
});
