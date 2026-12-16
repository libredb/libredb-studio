import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { StorageOwnersTab } from "@/components/admin/tabs/StorageOwnersTab";
import type { OwnerKeyClaimant, OwnerKeyEntry } from "@/lib/storage/owner-decisions";
import { mockGlobalFetch, restoreGlobalFetch, type MockFetchResponse } from "../../helpers/mock-fetch";
import { mockToastSuccess } from "../../helpers/mock-sonner";

const ISSUER = "https://idp.example.com/realms/team";

const claimant = (over: Partial<OwnerKeyClaimant> = {}): OwnerKeyClaimant => ({
  subject: "s-ada",
  issuer: ISSUER,
  displayName: "Ada",
  evidence: "email",
  state: "pending",
  blockedReason: null,
  offeredAt: "2026-12-16T09:00:00.000Z",
  decidedAt: null,
  decidedBy: null,
  ...over,
});

const key = (legacyKey: string, over: Partial<OwnerKeyEntry> = {}): OwnerKeyEntry => ({
  legacyKey,
  state: "pending",
  collections: ["connections", "saved_queries"],
  updatedAt: "2026-12-01T10:00:00.000Z",
  claimants: [claimant()],
  ...over,
});

const GRACE = claimant({ subject: "s-grace", displayName: "Grace", evidence: "username" });

let keys: OwnerKeyEntry[];
let decisions: unknown[];
let decisionAnswer: MockFetchResponse | (() => MockFetchResponse);
let listAnswer: MockFetchResponse | null;
let reads: number;

beforeEach(() => {
  keys = [key("ada@example.com")];
  decisions = [];
  decisionAnswer = { json: {} };
  listAnswer = null;
  reads = 0;
  mockToastSuccess.mockClear();
  mockGlobalFetch({
    "/api/admin/storage-owners": async (req) => {
      if (req.method === "POST") {
        decisions.push(await req.json());
        return typeof decisionAnswer === "function" ? decisionAnswer() : decisionAnswer;
      }
      reads += 1;
      return listAnswer ?? { json: { keys, waiting: keys.filter(({ state }) => state === "pending").length } };
    },
  });
});

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
});

async function renderTab() {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<StorageOwnersTab />);
  });
  return view;
}

type View = Awaited<ReturnType<typeof renderTab>>;

const names = (view: View) =>
  view.queryAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent);

async function press(scope: { getByRole: View["getByRole"] }, name: string) {
  await act(async () => {
    fireEvent.click(scope.getByRole("button", { name }));
  });
}

const dialogOf = (view: View) => within(view.getByRole("alertdialog"));

describe("StorageOwnersTab", () => {
  describe("the list", () => {
    test("says that it is loading", () => {
      const { getByText } = render(<StorageOwnersTab />);
      expect(getByText("Loading the storage owners")).not.toBeNull();
    });

    test("says where no earlier key is decided", async () => {
      listAnswer = { status: 404, json: { error: "Not kept" } };
      const view = await renderTab();
      expect(view.getByTestId("storage-owners-absent").textContent).toBe(
        "Earlier keys are decided only with OIDC sign-in, a server store and no governance.",
      );
    });

    test("says why it could not be read, and reads it again", async () => {
      listAnswer = { status: 500, json: { error: "down" } };
      const view = await renderTab();
      expect(view.getByTestId("storage-owners-error").textContent).toContain(
        "The storage owners could not be read (HTTP 500).",
      );
      listAnswer = null;
      await press(view, "Try again");
      expect(view.getByText("ada@example.com")).not.toBeNull();
    });

    test("says what failed when no answer came", async () => {
      restoreGlobalFetch();
      globalThis.fetch = (() => Promise.reject("offline")) as unknown as typeof fetch;
      const view = await renderTab();
      expect(view.getByTestId("storage-owners-error").textContent).toContain("(offline)");
      cleanup();
      globalThis.fetch = (() => Promise.reject(new Error("network down"))) as unknown as typeof fetch;
      expect((await renderTab()).getByTestId("storage-owners-error").textContent).toContain("(network down)");
    });

    test("says when no earlier key is left", async () => {
      keys = [];
      const view = await renderTab();
      expect(view.getByTestId("storage-owners-empty").textContent).toContain(
        "No saved work is filed under an earlier key",
      );
      expect(names(view)).toEqual(["Refresh"]);
    });

    test("shows a key's saved work, its claimant and what the evidence is worth", async () => {
      const view = await renderTab();
      const entry = within(view.getByTestId("storage-owner-key"));
      expect(entry.getByRole("heading", { name: "ada@example.com" })).not.toBeNull();
      expect(entry.getByText(/connections, saved queries/).textContent).toContain(
        new Date("2026-12-01T10:00:00.000Z").toLocaleString(),
      );
      const user = within(entry.getByTestId("storage-owner-claimant"));
      expect(user.getByText("Ada")).not.toBeNull();
      expect(user.getByText("s-ada")).not.toBeNull();
      expect(user.getByText(ISSUER)).not.toBeNull();
      expect(user.getByText("Weak evidence")).not.toBeNull();
      expect(view.getByTestId("storage-owners-summary").textContent).toBe("1 key waits for your decision.");
    });

    test.each([
      ["subject", "Strong evidence", "own id at the identity provider"],
      ["verified-email", "Some evidence", "does not say who had the address before"],
      ["email", "Weak evidence", "does not say whether it is verified"],
      ["unverified-email", "Proves nothing", "Anyone may have entered it, so it proves nothing."],
      ["username", "Proves nothing", "Users can often choose it, so it proves nothing."],
    ] as const)("explains %s evidence", async (evidence, label, text) => {
      keys = [key("ada@example.com", { claimants: [claimant({ evidence })] })];
      const user = within((await renderTab()).getByTestId("storage-owner-claimant"));
      expect(user.getByText(label)).not.toBeNull();
      expect(user.getByTestId("storage-owner-evidence").textContent).toContain(text);
    });

    test("lists what needs attention first and gives each state its actions", async () => {
      const moved = claimant({ state: "moved", decidedAt: "2026-12-16T10:00:00.000Z", decidedBy: "root@example.com" });
      const atSignIn = { ...moved, decidedBy: null };
      const refused = claimant({
        ...GRACE,
        state: "refused",
        decidedAt: "2026-12-16T10:00:00.000Z",
        decidedBy: "root",
      });
      keys = [
        key("a-moved", { state: "moved", collections: [], updatedAt: null, claimants: [atSignIn, refused] }),
        key("b-unclaimed", { state: "unclaimed", claimants: [] }),
        key("c-reappeared", { state: "reappeared", claimants: [moved] }),
        key("d-pending"),
        key("e-contested", { state: "contested", claimants: [claimant(), GRACE] }),
        key("f-blocked", {
          state: "blocked",
          claimants: [claimant({ state: "blocked", blockedReason: "c1 password (unopenable)" })],
        }),
        key("g-empty", { collections: [], updatedAt: null }),
      ];
      const view = await renderTab();
      const shown = view.getAllByTestId("storage-owner-key").map((entry) => ({
        key: within(entry).getByRole("heading").textContent,
        state: within(entry).getByTestId("storage-owner-state").textContent,
        actions: within(entry)
          .queryAllByRole("button")
          .map((button) => button.getAttribute("aria-label")),
      }));
      expect(shown).toEqual([
        {
          key: "f-blocked",
          state: "Blocked",
          actions: [
            "Approve Ada (s-ada) for f-blocked",
            "Approve without the unreadable values: Ada (s-ada) for f-blocked",
            "Reject Ada (s-ada) for f-blocked",
          ],
        },
        {
          key: "e-contested",
          state: "Contested",
          actions: [
            "Approve Ada (s-ada) for e-contested",
            "Reject Ada (s-ada) for e-contested",
            "Approve Grace (s-grace) for e-contested",
            "Reject Grace (s-grace) for e-contested",
          ],
        },
        {
          key: "d-pending",
          state: "Waiting",
          actions: ["Approve Ada (s-ada) for d-pending", "Reject Ada (s-ada) for d-pending"],
        },
        {
          key: "g-empty",
          state: "Waiting",
          actions: ["Approve Ada (s-ada) for g-empty", "Reject Ada (s-ada) for g-empty"],
        },
        { key: "c-reappeared", state: "Rows reappeared", actions: ["Delete the saved work under c-reappeared"] },
        { key: "b-unclaimed", state: "Unclaimed", actions: ["Delete the saved work under b-unclaimed"] },
        { key: "a-moved", state: "Moved", actions: [] },
      ]);
      expect(view.getByText("What stopped it: c1 password (unopenable)")).not.toBeNull();
      const when = new Date("2026-12-16T10:00:00.000Z").toLocaleString();
      expect(view.getByText(`Approved at sign-in, ${when}`)).not.toBeNull();
      expect(view.getByText(`Approved by root@example.com, ${when}`)).not.toBeNull();
      expect(view.getByText(`Refused by root, ${when}`)).not.toBeNull();
      expect(view.getAllByText("No saved work is left under this key.")).toHaveLength(1);
    });

    test("Refresh reads the list again", async () => {
      const view = await renderTab();
      keys = [key("grace")];
      await press(view, "Refresh");
      expect(view.queryByText("ada@example.com")).toBeNull();
      expect(view.getByText("grace")).not.toBeNull();
    });
  });

  describe("decisions", () => {
    test("Approve asks first, names the user, the key and the evidence, and reads the list again", async () => {
      decisionAnswer = { json: { claim: {}, omitted: [] } };
      const view = await renderTab();
      await press(view, "Approve Ada (s-ada) for ada@example.com");
      const dialog = dialogOf(view);
      expect(dialog.getByText("Approve this user?")).not.toBeNull();
      expect(view.getByRole("alertdialog").textContent).toContain("does not say whether it is verified");
      expect(decisions).toEqual([]);

      await press(dialog, "Approve");
      expect(decisions).toEqual([{ action: "approve", legacyKey: "ada@example.com", subject: "s-ada" }]);
      expect(mockToastSuccess).toHaveBeenCalledWith("The saved work under ada@example.com now belongs to Ada");
      await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
      expect(reads).toBe(2);
    });

    test("Cancel decides nothing", async () => {
      const view = await renderTab();
      await press(view, "Reject Ada (s-ada) for ada@example.com");
      await press(dialogOf(view), "Cancel");
      await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
      expect(decisions).toEqual([]);
    });

    test("two users with one name are told apart by their subject, in the button and in the dialog", async () => {
      const twin = claimant({ subject: "s-other" });
      keys = [key("ada@example.com", { state: "contested", claimants: [claimant(), twin] })];
      const view = await renderTab();
      expect(view.getByText(/look each subject up at the identity provider/i)).not.toBeNull();
      await press(view, "Approve Ada (s-other) for ada@example.com");
      expect(dialogOf(view).getByText("s-other")).not.toBeNull();
      await press(dialogOf(view), "Approve");
      expect(decisions).toEqual([{ action: "approve", legacyKey: "ada@example.com", subject: "s-other" }]);
    });

    test("a rejection names the subject too", async () => {
      keys = [key("ada@example.com", { claimants: [claimant()] })];
      const view = await renderTab();
      await press(view, "Reject Ada (s-ada) for ada@example.com");
      expect(dialogOf(view).getByText("s-ada")).not.toBeNull();
    });

    test("Reject says what the user is left with", async () => {
      const view = await renderTab();
      await press(view, "Reject Ada (s-ada) for ada@example.com");
      expect(view.getByRole("alertdialog").textContent).toContain("starts with nothing");
      await press(dialogOf(view), "Reject");
      expect(decisions).toEqual([{ action: "reject", legacyKey: "ada@example.com", subject: "s-ada" }]);
      expect(mockToastSuccess).toHaveBeenCalledWith("Ada does not receive the saved work under ada@example.com");
    });

    test("a refused decision stays in the dialog, and the list is read again", async () => {
      decisionAnswer = { status: 409, json: { error: "This claim is decided already.", reason: "claim-settled" } };
      const view = await renderTab();
      await press(view, "Approve Ada (s-ada) for ada@example.com");
      await press(dialogOf(view), "Approve");
      expect(dialogOf(view).getByRole("alert").textContent).toBe("This claim is decided already.");
      expect(mockToastSuccess).not.toHaveBeenCalled();
      expect(reads).toBe(2);
    });

    test.each([
      ["no sentence", { status: 500, json: {} }, "HTTP 500"],
      ["no readable body", { status: 502, text: "<html>" }, "The server gave no readable answer."],
    ] as [string, MockFetchResponse, string][])(
      "an answer with %s is shown as a failure",
      async (_name, answer, text) => {
        decisionAnswer = answer;
        const view = await renderTab();
        await press(view, "Approve Ada (s-ada) for ada@example.com");
        await press(dialogOf(view), "Approve");
        expect(dialogOf(view).getByRole("alert").textContent).toContain(text);
      },
    );

    test("approving without the unreadable values names what was left out, and it stays on screen", async () => {
      keys = [
        key("ada@example.com", {
          state: "blocked",
          claimants: [claimant({ state: "blocked", blockedReason: "c1 password (unopenable)" })],
        }),
      ];
      decisionAnswer = { json: { claim: {}, omitted: ["c1 password (unopenable)"] } };
      const view = await renderTab();
      await press(view, "Approve without the unreadable values: Ada (s-ada) for ada@example.com");
      expect(view.getByRole("alertdialog").textContent).toContain("has to enter them again");
      await press(dialogOf(view), "Approve without them");

      expect(decisions).toEqual([
        { action: "approve-without-unreadable", legacyKey: "ada@example.com", subject: "s-ada" },
      ]);
      expect(view.getByTestId("storage-owners-report").textContent).toContain(
        "Left out of the saved work of Ada, who has to enter them again:c1 password (unopenable)",
      );
    });

    test("Delete asks for the key to be typed", async () => {
      keys = [key("old@example.com", { state: "unclaimed", claimants: [] })];
      decisionAnswer = { json: { deleted: 2 } };
      const view = await renderTab();
      await press(view, "Delete the saved work under old@example.com");
      const dialog = dialogOf(view);
      expect(view.getByRole("alertdialog").textContent).toContain("connections, saved queries");
      const confirm = dialog.getByRole("button", { name: "Delete saved work" }) as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);
      fireEvent.change(dialog.getByRole("textbox"), { target: { value: "old@example.com" } });
      await press(dialog, "Delete saved work");

      expect(decisions).toEqual([{ action: "delete", legacyKey: "old@example.com" }]);
      expect(mockToastSuccess).toHaveBeenCalledWith("The saved work under old@example.com was deleted");
    });

    test("a refused deletion stays in its dialog", async () => {
      keys = [key("old@example.com", { state: "unclaimed", claimants: [] })];
      decisionAnswer = { status: 409, json: { error: "This key has no saved work." } };
      const view = await renderTab();
      await press(view, "Delete the saved work under old@example.com");
      const dialog = dialogOf(view);
      fireEvent.change(dialog.getByRole("textbox"), { target: { value: "old@example.com" } });
      await press(dialog, "Delete saved work");
      expect(dialogOf(view).getByRole("alert").textContent).toBe("This key has no saved work.");
    });

    test("Approve all uncontested lists each waiting key with its evidence and reports every outcome", async () => {
      keys = [
        key("ada@example.com"),
        key("grace", { claimants: [GRACE] }),
        key("shared", { state: "contested", claimants: [claimant(), GRACE] }),
      ];
      decisionAnswer = {
        json: {
          results: [
            { legacyKey: "ada@example.com", subject: "s-ada", outcome: "moved" },
            { legacyKey: "grace", subject: "s-grace", outcome: "blocked" },
            { legacyKey: "hopper", subject: "s-h", outcome: "conflict", reason: "key-empty" },
          ],
        },
      };
      const view = await renderTab();
      await press(view, "Approve all uncontested");
      const rows = within(view.getByRole("alertdialog")).getAllByRole("listitem");
      expect(rows.map((row) => row.textContent)).toEqual([
        "ada@example.com to Ada: Weak evidence",
        "grace to Grace: Proves nothing",
      ]);
      await press(dialogOf(view), "Approve all");

      expect(decisions).toEqual([{ action: "approve-uncontested" }]);
      const report = within(view.getByTestId("storage-owners-report"));
      expect(report.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
        "ada@example.com: moved.",
        "grace: blocked. Nothing moved, and the key shows what stopped it.",
        "hopper: not approved. This key has no saved work.",
      ]);
    });

    test("Approve all uncontested says when it approved none", async () => {
      decisionAnswer = { json: { results: [] } };
      const view = await renderTab();
      await press(view, "Approve all uncontested");
      await press(dialogOf(view), "Approve all");
      expect(view.getByTestId("storage-owners-report").textContent).toContain(
        "No key was approved. Each one left needs a decision by name.",
      );
    });

    test("Approve all uncontested is not offered when no key waits for one user alone", async () => {
      keys = [key("shared", { state: "contested", claimants: [claimant(), GRACE] })];
      expect(names(await renderTab())).not.toContain("Approve all uncontested");
    });
  });

  describe("focus after a decision", () => {
    // Compared as text: a failed comparison of two elements prints the whole tree.
    const focused = () => {
      const element = document.activeElement as HTMLElement;
      return `${element.tagName} ${element.getAttribute("aria-label") ?? element.textContent}`;
    };

    async function open(view: View, name: string) {
      view.getByRole("button", { name }).focus();
      await press(view, name);
    }

    test("goes to the heading once an approval removed its button", async () => {
      const view = await renderTab();
      await open(view, "Approve Ada (s-ada) for ada@example.com");
      keys = [key("ada@example.com", { state: "moved", claimants: [claimant({ state: "moved" })] })];
      await press(dialogOf(view), "Approve");
      await waitFor(() => expect(focused()).toBe("H2 Storage owners"));
    });

    test("goes to the heading once a deletion removed its key", async () => {
      keys = [key("old@example.com", { state: "unclaimed", claimants: [] })];
      const view = await renderTab();
      await open(view, "Delete the saved work under old@example.com");
      fireEvent.change(dialogOf(view).getByRole("textbox"), { target: { value: "old@example.com" } });
      keys = [];
      await press(dialogOf(view), "Delete saved work");
      await waitFor(() => expect(focused()).toBe("H2 Storage owners"));
    });

    test("goes to the heading when a refused decision's button is gone by the time its dialog closes", async () => {
      const view = await renderTab();
      await open(view, "Reject Ada (s-ada) for ada@example.com");
      decisionAnswer = { status: 409, json: { error: "Already decided" } };
      keys = [];
      await press(dialogOf(view), "Reject");
      expect(dialogOf(view).getByRole("alert").textContent).toBe("Already decided");
      await press(dialogOf(view), "Cancel");
      await waitFor(() => expect(focused()).toBe("H2 Storage owners"));
    });

    test("goes back to the button that is still there", async () => {
      const view = await renderTab();
      const name = "Reject Ada (s-ada) for ada@example.com";
      await open(view, name);
      await press(dialogOf(view), "Cancel");
      await waitFor(() => expect(focused()).toBe(`BUTTON ${name}`));
    });

    test("stays where the administrator moved it before the list was read again", async () => {
      const view = await renderTab();
      await open(view, "Reject Ada (s-ada) for ada@example.com");
      await press(dialogOf(view), "Cancel");
      await waitFor(() => expect(focused()).toBe("BUTTON Reject Ada (s-ada) for ada@example.com"));
      view.getByRole("button", { name: "Refresh" }).focus();
      keys = [];
      await press(view, "Refresh");
      expect(focused()).toBe("BUTTON Refresh");
    });
  });
});
