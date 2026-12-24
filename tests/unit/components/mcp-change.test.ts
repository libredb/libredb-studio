/**
 * What the card of MCP works out before a save (src/components/admin/settings/mcp-change.ts): whether the change ends
 * the tokens made so far, what it suggests for an empty field, and what becomes of the label when a record is replaced.
 */
import { describe, expect, test } from "bun:test";
import {
  endsMcpTokens,
  isMcpSwitchedOn,
  mcpSuggestions,
  recordEndsMcpTokens,
} from "@/components/admin/settings/mcp-change";
import type { SettingRow } from "@/lib/settings/answer";
import {
  type Mcp,
  MCP_ADDRESS,
  MCP_ENABLED,
  MCP_LABEL,
  MCP_LIFETIME,
  mcpRows,
  storedValue,
} from "../../helpers/settings-answer";

const ONE = "https://one.test/api/mcp";
const TWO = "https://two.test/api/mcp";
const LAUNCHER = "http://127.0.0.1:3000/api/mcp";
const SET_UP = { [MCP_ENABLED]: "true", [MCP_ADDRESS]: ONE, [MCP_LABEL]: "team-a" };

describe("endsMcpTokens", () => {
  const ends = (mcp: Mcp, set: Record<string, string>, unset: string[] = []) =>
    endsMcpTokens(mcpRows(mcp), { set, unset });

  test.each<[string, boolean, Mcp, Record<string, string>, string[]]>([
    ["another address", true, { saved: SET_UP }, { [MCP_ADDRESS]: TWO }, []],
    ["another label", true, { saved: SET_UP }, { [MCP_LABEL]: "team-b" }, []],
    ["no address", true, { saved: SET_UP }, {}, [MCP_ADDRESS]],
    ["no label", true, { saved: SET_UP }, {}, [MCP_LABEL]],
    ["the lifetime and the switch", false, { saved: SET_UP }, { [MCP_LIFETIME]: "7", [MCP_ENABLED]: "false" }, []],
    ["the same texts", false, { saved: SET_UP }, { [MCP_ADDRESS]: ONE, [MCP_LABEL]: "team-a" }, []],
    [
      "other spellings",
      false,
      { saved: SET_UP },
      { [MCP_ADDRESS]: " HTTPS://ONE.test:443/api/mcp", [MCP_LABEL]: " team-a " },
      [],
    ],
    ["an address the server refuses", false, { saved: SET_UP }, { [MCP_ADDRESS]: "https://two.test" }, []],
    ["a first setup", false, {}, SET_UP, []],
    ["a first label beside the launcher's address", false, { launcher: LAUNCHER }, { [MCP_LABEL]: "team-a" }, []],
    ["a first address beside a label", false, { saved: { [MCP_LABEL]: "team-a" } }, { [MCP_ADDRESS]: ONE }, []],
    ["the launcher's address again", true, { saved: SET_UP, launcher: LAUNCHER }, {}, [MCP_ADDRESS]],
    [
      "the launcher's address, saved too",
      false,
      { saved: { ...SET_UP, [MCP_ADDRESS]: LAUNCHER }, launcher: LAUNCHER },
      {},
      [MCP_ADDRESS],
    ],
    [
      "an address over the launcher's",
      true,
      { saved: { [MCP_LABEL]: "team-a" }, launcher: LAUNCHER },
      { [MCP_ADDRESS]: ONE },
      [],
    ],
    [
      "what is saved behind a variable",
      false,
      { saved: SET_UP, environment: { [MCP_ADDRESS]: TWO, [MCP_LABEL]: "x" } },
      {},
      [MCP_ADDRESS, MCP_LABEL],
    ],
    [
      "another address beside a label of the environment",
      true,
      { saved: SET_UP, environment: { [MCP_LABEL]: "x" } },
      { [MCP_ADDRESS]: TWO },
      [],
    ],
  ])("%s: %p", (_what, expected, mcp, set, unset) => {
    expect(ends(mcp, set, unset)).toBe(expected);
  });

  test("a label of the environment that is not shown is in force, and one that is not known is not", () => {
    const rows = mcpRows({ saved: SET_UP, environment: { [MCP_LABEL]: "x" } });
    const hidden = rows.map((row) => (row.name === MCP_LABEL ? { ...row, value: null } : row));
    expect(endsMcpTokens(hidden, { set: { [MCP_ADDRESS]: TWO }, unset: [] })).toBe(true);
    const unread = mcpRows({ saved: SET_UP }).map((row) =>
      row.name === MCP_ADDRESS ? { ...row, source: "unknown" as const, value: null, isSet: false } : row,
    );
    expect(endsMcpTokens(unread, { set: { [MCP_ADDRESS]: TWO }, unset: [] })).toBe(false);
  });

  test("a value with a problem is not in force, whether the page shows it or not", () => {
    for (const name of [MCP_ADDRESS, MCP_LABEL]) {
      for (const value of [SET_UP[name as keyof typeof SET_UP], null]) {
        const rows = mcpRows({ saved: SET_UP }).map((row) =>
          row.name === name ? { ...row, value, problem: "Studio cannot use it." } : row,
        );
        expect(endsMcpTokens(rows, { set: { [MCP_ADDRESS]: TWO, [MCP_LABEL]: "team-b" }, unset: [] })).toBe(false);
      }
    }
  });

  test("without the rows there is nothing to end", () => {
    expect(endsMcpTokens([], { set: { [MCP_ADDRESS]: TWO }, unset: [] })).toBe(false);
  });
});

describe("mcpSuggestions", () => {
  const given = { origin: "https://studio.test", basePath: "/tools", label: "studio-new" };

  test("fills what has no value, with the base path in the address", () => {
    expect(mcpSuggestions(mcpRows(), given)).toEqual({
      [MCP_ADDRESS]: "https://studio.test/tools/api/mcp",
      [MCP_LABEL]: "studio-new",
    });
  });

  test("leaves what is saved, given by the launcher or set in the environment", () => {
    expect(mcpSuggestions(mcpRows({ launcher: LAUNCHER }), given)).toEqual({ [MCP_LABEL]: "studio-new" });
    expect(
      mcpSuggestions(mcpRows({ saved: { [MCP_LABEL]: "a" }, environment: { [MCP_ADDRESS]: ONE } }), given),
    ).toEqual({});
  });
});

test("nothing is suggested over a value the page does not show: one of a variable, or a saved one Studio cannot use", () => {
  const given = { origin: "https://studio.test", basePath: "", label: "studio-new" };
  const hidden = (rows: SettingRow[]) =>
    rows.map((row) => (row.name === MCP_ADDRESS ? { ...row, value: null, problem: "Studio cannot use it." } : row));
  for (const mcp of [{ environment: { [MCP_ADDRESS]: ONE } }, { saved: { [MCP_ADDRESS]: ONE } }]) {
    expect(mcpSuggestions(hidden(mcpRows(mcp)), given)).toEqual({ [MCP_LABEL]: "studio-new" });
  }
});

test("the switch is on for each spelling its reader takes, and off behind a hold", () => {
  for (const text of ["true", " On ", "1"]) {
    expect(isMcpSwitchedOn(mcpRows({ environment: { [MCP_ENABLED]: text } })), text).toBe(true);
  }
  expect(isMcpSwitchedOn(mcpRows({ saved: { [MCP_ENABLED]: "true" } }))).toBe(true);
  expect(isMcpSwitchedOn(mcpRows({ environment: { [MCP_ENABLED]: "maybe" } }))).toBe(false);
  expect(isMcpSwitchedOn(mcpRows())).toBe(false);
  expect(isMcpSwitchedOn(mcpRows({ saved: { [MCP_ENABLED]: "true" }, hold: "KUBERNETES_ACCESS_REVIEW" }))).toBe(false);
  expect(isMcpSwitchedOn([])).toBe(false);
});

describe("recordEndsMcpTokens, for a record that is replaced as a whole", () => {
  const ends = recordEndsMcpTokens;
  const withRow = (rows: SettingRow[], name: string, more: (row: SettingRow) => Partial<SettingRow>) =>
    rows.map((row) => (row.name === name ? { ...row, ...more(row) } : row));

  test("another label than the one held, or another address with it", () => {
    const rows = mcpRows({ saved: SET_UP });
    expect(ends(rows, SET_UP)).toBeNull();
    expect(ends(rows, { ...SET_UP, [MCP_LABEL]: "team-b" })).toBe("renewed");
    expect(ends(rows, { ...SET_UP, [MCP_ADDRESS]: TWO })).toBe("renewed");
    const { [MCP_ADDRESS]: _address, ...withoutAddress } = SET_UP;
    expect(ends(rows, withoutAddress)).toBe("renewed");
  });

  test("the held label too, where the record in the store shows another one or none", () => {
    for (const value of ["team-b", null]) {
      const rows = mcpRows({ saved: SET_UP }).map((row) =>
        row.name === MCP_LABEL ? { ...row, stored: { ...row.stored!, value } } : row,
      );
      expect(ends(rows, SET_UP)).toBe("renewed");
    }
  });

  test("no label, no address, or another address beside a label of the environment ends them without a new label", () => {
    expect(ends(mcpRows({ saved: SET_UP }), {})).toBe("ended");
    expect(ends(mcpRows({ saved: SET_UP }), { [MCP_ADDRESS]: ONE })).toBe("ended");
    const behind = mcpRows({ saved: SET_UP, environment: { [MCP_LABEL]: "x" } });
    expect(ends(behind, { ...SET_UP, [MCP_LABEL]: "team-b" })).toBeNull();
    expect(ends(behind, { ...SET_UP, [MCP_ADDRESS]: TWO })).toBe("ended");
    expect(ends(behind, {})).toBe("ended");
  });

  test("an address of the environment stays, and so does the launcher's under a saved one that is the same", () => {
    const { [MCP_ADDRESS]: _address, ...withoutAddress } = SET_UP;
    const locked = mcpRows({ saved: SET_UP, environment: { [MCP_ADDRESS]: LAUNCHER } });
    expect(ends(locked, { ...SET_UP, [MCP_ADDRESS]: TWO })).toBeNull();
    expect(ends(locked, withoutAddress)).toBeNull();
    const launched = mcpRows({ saved: { ...SET_UP, [MCP_ADDRESS]: LAUNCHER }, launcher: LAUNCHER });
    expect(ends(launched, withoutAddress)).toBeNull();
  });

  test("a Studio that started on the record does not know what is in force, so a label or address that goes counts", () => {
    const unknown = (rows: SettingRow[], name: string) =>
      withRow(rows, name, ({ stored }) => ({
        ...{ source: "unknown", value: null, isSet: false, problem: "Not known." },
        stored: stored && { ...stored, held: null },
      }));
    const restarted = unknown(unknown(mcpRows({ saved: SET_UP }), MCP_ADDRESS), MCP_LABEL);
    expect(ends(restarted, {})).toBe("ended");
    expect(ends(restarted, SET_UP)).toBe("renewed");
    const behind = unknown(mcpRows({ saved: SET_UP, environment: { [MCP_LABEL]: "x" } }), MCP_ADDRESS);
    expect(ends(behind, {})).toBe("ended");
    expect(ends(behind, { [MCP_ADDRESS]: ONE })).toBeNull();
    expect(ends(unknown(mcpRows(), MCP_LABEL), {})).toBeNull();
    // A label no Studio can use was never in force.
    const unusable = unknown(mcpRows({ saved: { [MCP_LABEL]: "x" } }), MCP_LABEL);
    expect(
      ends(
        withRow(unusable, MCP_LABEL, () => ({ stored: storedValue({ valueLeftOut: "No." }) })),
        {},
      ),
    ).toBeNull();
  });

  test("nothing ends where nothing was set up", () => {
    expect(ends(mcpRows(), {})).toBeNull();
    expect(ends([], {})).toBeNull();
  });
});
