import "../../setup-dom";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { StorageOwnerNotice } from "@/components/studio/StorageOwnerNotice";
import type { StorageHold } from "@/hooks/use-storage-sync";

const noCheck = async () => {};
const KEY = "ada@example.com";

describe("StorageOwnerNotice", () => {
  afterEach(cleanup);

  test("shows nothing when nothing waits and nothing was refused", () => {
    const { container } = render(<StorageOwnerNotice hold={null} refusedKeys={[]} onCheck={noCheck} />);
    expect(container.innerHTML).toBe("");
  });

  const texts: [string, StorageHold, string][] = [
    [
      "pending",
      { reason: "pending", legacyKeys: [KEY] },
      `Your saved work waits for confirmation. Saved work from before the upgrade is filed under ${KEY}. An administrator has to confirm it belongs to this account. Until then, changes you make stay in this browser only. They are replaced once the saved work is confirmed, and signing out removes them.`,
    ],
    [
      "pending under several keys",
      { reason: "pending", legacyKeys: [KEY, "ada"] },
      `Your saved work waits for confirmation. Saved work from before the upgrade is filed under ${KEY}, ada. An administrator has to confirm it belongs to this account. Until then, changes you make stay in this browser only. They are replaced once the saved work is confirmed, and signing out removes them.`,
    ],
    [
      "pending with no key named",
      { reason: "pending", legacyKeys: [] },
      "Your saved work waits for confirmation. Saved work from before the upgrade is filed under an earlier name. An administrator has to confirm it belongs to this account. Until then, changes you make stay in this browser only. They are replaced once the saved work is confirmed, and signing out removes them.",
    ],
    [
      "issuer",
      { reason: "issuer", legacyKeys: [] },
      "This account has no server storage. It was signed in by another issuer than the one OIDC_ISSUER names. Ask your administrator to set OIDC_ISSUER to the issuer of your account. Until then, changes you make stay in this browser only. Saved work on the server may replace them later, and signing out removes them.",
    ],
    [
      "unread",
      { reason: "unread", legacyKeys: [] },
      "Your saved work could not be read yet. The server did not hand it over, and is asked again by itself. Until it does, changes you make stay in this browser only. They are saved to the server afterwards, unless saved work from before the upgrade came back to this account: that replaces them.",
    ],
    [
      "unread, by a copy that never held the saved work",
      { reason: "unread", legacyKeys: [], addsOnly: true },
      "Your saved work could not be read yet. The server did not hand it over, and is asked again by itself. Until it does, changes you make stay in this browser only. Afterwards, new entries are added to your saved work. An entry or a setting the account already has keeps the server's version, so edits and deletions of saved entries made meanwhile are not kept. If saved work from before the upgrade came back to this account, it replaces all of these changes.",
    ],
    [
      "ready",
      { reason: "ready", legacyKeys: [] },
      "Your saved work is ready. The server answers again. Reload the page to use it. Changes you made in this browser are saved to the server then.",
    ],
    [
      "ready, for a copy that never held the saved work",
      { reason: "ready", legacyKeys: [], addsOnly: true },
      "Your saved work is ready. The server answers again. Reload the page to use it. New entries you added in this browser are added to it. An entry or a setting the account already has keeps the server's version, so edits and deletions of saved entries made meanwhile are not kept.",
    ],
    [
      "failed on a full storage",
      { reason: "failed", error: "The quota has been exceeded.", storageFull: true },
      `This browser's saved work could not be opened. This site's browser storage is full: the browser reported "The quota has been exceeded.". Nothing is sent to the server from this page, and a change made here may not be kept. Make room first, for example by closing editor tabs or deleting entries you added only in this browser, then reload the page.`,
    ],
    [
      "moved",
      { reason: "moved", legacyKeys: [] },
      "Your saved work is ready. Saved work from before the upgrade came back to this account. Reload the page to use it. It replaces the changes you made in this browser, and signing out removes them.",
    ],
  ];
  test.each(texts)("says why the copy is held: %s", (_name, hold, text) => {
    const { getByTestId } = render(<StorageOwnerNotice hold={hold} refusedKeys={[]} onCheck={noCheck} />);
    const notice = getByTestId("storage-owner-hold");
    expect(notice.querySelector("output")?.textContent).toBe(text);
  });

  test("Check again asks once at a time and says when it last asked", async () => {
    let answer = () => {};
    const onCheck = mock(() => new Promise<void>((resolve) => (answer = resolve)));
    const { getByRole, getByTestId } = render(
      <StorageOwnerNotice hold={{ reason: "pending", legacyKeys: [KEY] }} refusedKeys={[]} onCheck={onCheck} />,
    );
    const button = getByRole("button", { name: "Check again" }) as HTMLButtonElement;
    expect(getByTestId("storage-owner-hold").textContent).not.toContain("Last checked");

    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    await act(async () => answer());

    expect(onCheck).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(false);
    expect(getByTestId("storage-owner-hold").querySelector("output")?.textContent).toMatch(/ Last checked at .+\.$/);
  });

  test.each(["moved", "ready"] as const)("offers the reload once the saved work can be used: %s", async (reason) => {
    const onCheck = mock(noCheck);
    const { getByRole, queryByRole } = render(
      <StorageOwnerNotice hold={{ reason, legacyKeys: [] }} refusedKeys={[]} onCheck={onCheck} />,
    );
    expect(queryByRole("button", { name: "Check again" })).toBeNull();
    await act(async () => {
      fireEvent.click(getByRole("button", { name: "Reload" }));
    });
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  test("a copy that could not be opened says so with the browser's message and offers Reload", async () => {
    const onCheck = mock(noCheck);
    const { getByRole, getByTestId, queryByRole } = render(
      <StorageOwnerNotice
        hold={{ reason: "failed", error: "Access is denied.", storageFull: false }}
        refusedKeys={[]}
        onCheck={onCheck}
      />,
    );
    expect(getByTestId("storage-owner-hold").querySelector("output")?.textContent).toBe(
      `This browser's saved work could not be opened. The browser reported "Access is denied.". Nothing is sent to the server from this page, and a change made here may not be kept. Reload the page to try again.`,
    );
    expect(queryByRole("button", { name: "Check again" })).toBeNull();
    await act(async () => {
      fireEvent.click(getByRole("button", { name: "Reload" }));
    });
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  test("tells which keys belong to another account until it is dismissed", () => {
    const { getByTestId, getByRole, queryByTestId } = render(
      <StorageOwnerNotice hold={null} refusedKeys={[KEY, "ada"]} onCheck={noCheck} />,
    );
    const notice = getByTestId("storage-owner-refused");
    expect(notice.querySelector("output")?.textContent).toBe(
      `Saved work filed under ${KEY}, ada belongs to another account.`,
    );
    fireEvent.click(getByRole("button", { name: "Dismiss" }));
    expect(queryByTestId("storage-owner-refused")).toBeNull();
  });
});
