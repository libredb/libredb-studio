/**
 * The connection form hook over Snowflake's Account field, which its bundled package's manifest states as a host
 * reading (`connection.hostReading`), read from the published catalog by the real composer with no module mock: an
 * account identifier, its host and its https:// URL are taken, a text no form reads (a jdbc: URL, a sentence) is refused
 * under the box in the account rule's own sentence before anything is sent, the host Studio connects to is drawn as the
 * box's hint, and a paste naming the account the box already names keeps what was typed (1.3.0's behaviour, HATA-011
 * and HATA-012 of the 2.0 regression sweep). Every fabricated secret is generated at run time.
 */
import "../setup-dom";

import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act } from "@testing-library/react";
import { useConnectionForm } from "@/hooks/use-connection-form";
import type { ServerPasteAnswer } from "@/lib/connection-string-parser";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { pemArmour } from "../helpers/pem-armour";

const ACCOUNT_FORMAT =
  "Enter an account identifier such as myorg-myaccount, or its https URL; a jdbc: or snowflake:// URL goes into Paste URL instead. Nothing was sent.";

/** The hook over the published catalog, its probe and every paste it sends recorded, the paste answered `answer`. */
function renderForm(answer: ServerPasteAnswer = { outcome: "unclaimed" } as unknown as ServerPasteAnswer) {
  const sent: DatabaseConnection[] = [];
  const pasted: string[] = [];
  const view = renderHook(() =>
    useConnectionForm({
      isOpen: true,
      onClose: () => {},
      onConnect: () => {},
      editConnection: null,
      onTestConnection: mock(async (connection: DatabaseConnection) => {
        sent.push(connection);
        return { success: true };
      }),
      onReadConnectionPaste: async (_type: string, text: string) => {
        pasted.push(text);
        return answer;
      },
    }),
  );
  return { ...view, sent, pasted };
}

/** A Snowflake form for a new connection whose Account box holds `account`, filled to pass every other rule. */
function snowflakeForm(account: string, answer?: ServerPasteAnswer) {
  const view = renderForm(answer);
  act(() => view.result.current.setType("snowflake"));
  act(() => view.result.current.setHost(account));
  act(() => view.result.current.setUser("studio_svc"));
  act(() => view.result.current.setRole("STUDIO_RO"));
  act(() =>
    view.result.current.setFieldValue("privateKey", `${pemArmour("BEGIN")}\n${randomUUID()}\n${pemArmour("END")}\n`),
  );
  return view;
}

/** Presses Test Connection on `view`'s form. */
async function pressTest(view: ReturnType<typeof renderForm>): Promise<void> {
  await act(async () => {
    await view.result.current.handleTestConnection();
  });
}

describe("Snowflake's Account field, read by its declared host reading", () => {
  test("an account identifier, its host and its https:// URL are sent as typed", async () => {
    for (const account of [
      "myorg-myacct",
      "MYORG-MYACCT",
      "myorg-myacct.snowflakecomputing.com",
      "https://myorg-myacct.snowflakecomputing.com",
      "https://MyOrg-MyAcct.snowflakecomputing.com/",
      "xy12345.eu-central-1",
    ]) {
      const view = snowflakeForm(account);
      // oxlint-disable-next-line no-await-in-loop -- one form at a time, each on a fresh hook.
      await pressTest(view);
      expect({ account, hostError: view.result.current.hostError }).toEqual({ account, hostError: undefined });
      expect(view.sent.map(({ host }) => host)).toEqual([account]);
    }
  });

  test("a jdbc: URL, a snowflake:// URL and a text that names no account are refused under the box in the account rule's sentence, and nothing is sent", async () => {
    for (const account of [
      "jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?warehouse=WH2",
      "snowflake://myorg-myacct",
      "not an account!!",
      "https://attacker.example/myorg-myacct",
    ]) {
      const view = snowflakeForm(account);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await pressTest(view);
      expect({ account, hostError: view.result.current.hostError }).toEqual({ account, hostError: ACCOUNT_FORMAT });
      expect(view.result.current.testResult?.message).toBe(ACCOUNT_FORMAT);
      expect(view.sent).toEqual([]);
    }
  });

  test("the host Studio connects to is drawn as the Account box's hint, and no hint where the box names no account", () => {
    const view = renderForm();
    act(() => view.result.current.setType("snowflake"));
    for (const [account, hint] of [
      ["myorg-myacct", "Studio connects to myorg-myacct.snowflakecomputing.com."],
      ["  MyOrg-MyAcct  ", "Studio connects to myorg-myacct.snowflakecomputing.com."],
      ["https://myorg-myacct.snowflakecomputing.cn/", "Studio connects to myorg-myacct.snowflakecomputing.cn."],
      ["https://app.snowflake.com/myorg/myacct/worksheets", "Studio connects to myorg-myacct.snowflakecomputing.com."],
      ["not an account!!", undefined],
      ["jdbc:snowflake://myorg-myacct.snowflakecomputing.com", undefined],
      ["", undefined],
    ] as const) {
      act(() => view.result.current.setHost(account));
      expect({ account, hint: view.result.current.hostHint }).toEqual({ account, hint });
    }
    // An engine whose host is a bare host name draws its declared hint, never a reading.
    act(() => view.result.current.setType("postgres"));
    act(() => view.result.current.setHost("db.example.test"));
    expect(view.result.current.hostHint).toBeUndefined();
  });

  test("a paste naming the account the Account box names keeps the user and database typed, and one naming another account clears them", async () => {
    const reading = (host: string) =>
      ({
        outcome: "read",
        fields: { host, warehouse: "WH2" },
        notices: [],
        cautions: [],
      }) as unknown as ServerPasteAnswer;
    const same = snowflakeForm("MYORG-MYACCT", reading("myorg-myacct.snowflakecomputing.com"));
    act(() => same.result.current.setDatabase("SALES"));
    act(() => same.result.current.setPasteInput("jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?warehouse=WH2"));
    await act(async () => {
      await same.result.current.handlePasteConnectionString();
    });
    expect(same.pasted).toEqual(["jdbc:snowflake://myorg-myacct.snowflakecomputing.com/?warehouse=WH2"]);
    expect({
      host: same.result.current.host,
      user: same.result.current.user,
      database: same.result.current.database,
      warehouse: same.result.current.warehouse,
    }).toEqual({
      host: "myorg-myacct.snowflakecomputing.com",
      user: "studio_svc",
      database: "SALES",
      warehouse: "WH2",
    });

    const other = snowflakeForm("MYORG-MYACCT", reading("otherorg-acct.snowflakecomputing.com"));
    act(() => other.result.current.setDatabase("SALES"));
    act(() => other.result.current.setPasteInput("jdbc:snowflake://otherorg-acct.snowflakecomputing.com/"));
    await act(async () => {
      await other.result.current.handlePasteConnectionString();
    });
    expect({ user: other.result.current.user, database: other.result.current.database }).toEqual({
      user: "",
      database: "",
    });
  });
});
