import { describe, expect, test } from "bun:test";
import { runsItsStatement, senderText, sessionActivityFigure } from "@/lib/session-activity";
import type { SessionActivity } from "@/lib/db/types";

const row = (activity?: SessionActivity) => ({ activity });

describe("sessionActivityFigure", () => {
  test("a refused read is N/A", () => {
    expect(sessionActivityFigure([], "active", true)).toBe("N/A");
  });

  test("an empty classified list is 0", () => {
    expect(sessionActivityFigure([], "idle", false)).toBe("0");
  });

  test("one unclassified row makes every card N/A", () => {
    const sessions = [row("active"), row()];
    expect(sessionActivityFigure(sessions, "active", false)).toBe("N/A");
    expect(sessionActivityFigure(sessions, "waiting", false)).toBe("N/A");
  });

  test("counts only the requested card", () => {
    const sessions = [row("active"), row("idle"), row("idle-in-transaction"), row("waiting"), row("other")];
    expect(sessionActivityFigure(sessions, "active", false)).toBe("1");
    expect(sessionActivityFigure(sessions, "idle", false)).toBe("1");
    expect(sessionActivityFigure(sessions, "idle-in-transaction", false)).toBe("1");
    expect(sessionActivityFigure(sessions, "waiting", false)).toBe("1");
    expect(sessionActivityFigure(sessions, "other", false)).toBe("1");
  });
});

describe("who a session's statement says sent it", () => {
  const tags = [{ key: "application", value: "shop" }];
  const sender = { name: "shop", part: "orders#show", tags };

  test("a session that does not run names the sender of its last statement", () => {
    expect(senderText({ activity: "idle", sender })).toBe("last statement: shop / orders#show");
    expect(senderText({ activity: "idle-in-transaction", sender })).toBe("last statement: shop / orders#show");
    expect(senderText({ activity: "other", sender })).toBe("last statement: shop / orders#show");
  });

  test("a session that runs or waits names the sender of the statement it runs", () => {
    expect(senderText({ activity: "active", sender })).toBe("shop / orders#show");
    expect(senderText({ activity: "waiting", sender })).toBe("shop / orders#show");
  });

  test("a session the engine did not classify is not said to run its statement", () => {
    expect(runsItsStatement({})).toBe(false);
    expect(senderText({ sender })).toBe("last statement: shop / orders#show");
  });

  test("a name or a part alone is the whole text, and a session without a sender has none", () => {
    expect(senderText({ activity: "active", sender: { name: "shop", tags } })).toBe("shop");
    expect(senderText({ activity: "active", sender: { part: "nightly-report", tags } })).toBe("nightly-report");
    expect(senderText({ activity: "active" })).toBeUndefined();
  });
});
