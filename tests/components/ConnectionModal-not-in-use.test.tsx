import "../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";

import { ConnectionModal } from "@/components/ConnectionModal";
import { unknownTypeSentence } from "@/lib/db/type-id-sentences";
import type { DatabaseConnection } from "@/lib/types";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { IDLE, IDLE_SENTENCE, IDLE_TITLE, withNotInUse } from "../helpers/engine-not-in-use";
import { plantedClientCatalog, publishedClientCatalog } from "../helpers/planted-client-catalog";

/**
 * New Connection on a server with an engine that is not in use, through the real dialog and the real form hook: the
 * picker draws no card of it, and a search or a pasted address that finds only such an engine is answered by its name.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

const SERVED = plantedClientCatalog(["acmeview"]).client;

function open(catalog = withNotInUse(SERVED), editConnection?: DatabaseConnection) {
  const props = { onClose: () => {}, onConnect: () => {}, onTestConnection: async () => ({ success: true }) };
  return render(<ConnectionModal isOpen editConnection={editConnection} {...props} />, { catalog });
}

const picker = () => within(screen.getByTestId("connection-engine-picker"));

function search(text: string): string {
  fireEvent.change(screen.getByRole("searchbox", { name: "Search engines" }), { target: { value: text } });
  return picker().getByRole("status").textContent ?? "";
}

function paste(text: string): void {
  fireEvent.click(screen.getByRole("button", { name: /Paste URL/ }));
  fireEvent.change(screen.getByPlaceholderText(/scheme:\/\/user:pass@host/), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Parse" }));
}

describe("the engine picker and an engine not in use", () => {
  test("draws no card of it, and a search that finds it alone answers in the place of no match", () => {
    open();
    expect(picker().queryByText(IDLE.name)).toBeNull();
    expect(search("acme idle")).toBe(IDLE_SENTENCE);
    expect(search("acme twin")).toBe(
      "Acme Twin is opened with Acme Idle, which is on this server and not in use. An administrator can add it.",
    );
    expect(picker().queryAllByRole("group")).toEqual([]);
  });

  test("with no engine in use it asks for no choice, and a search still names what an administrator can add", () => {
    open(withNotInUse({ ...SERVED, engines: [] }));
    expect(screen.queryByText("Choose the engine this connection is for.")).toBeNull();
    expect(picker().getByText("No engine is in use on this server.")).toBeTruthy();
    expect(search("acme idle")).toBe(IDLE_SENTENCE);
  });

  test("a search that finds an engine in use draws its card and says nothing of the others", () => {
    open(withNotInUse(SERVED, [{ ...IDLE, name: "ExampleDB Cloud" }]));
    expect(search("exampledb")).toBe("");
    expect(picker().getAllByRole("button")).toHaveLength(1);
  });

  test("a search that finds nothing, and one where every engine is in use, answer as they did", () => {
    open();
    expect(search("zzz")).toBe('No engine or compatible product matches "zzz".');
    cleanup();
    open(SERVED);
    expect(search("acme idle")).toBe('No engine or compatible product matches "acme idle".');
  });
});

describe("a pasted address and an engine not in use", () => {
  const TEXT = "AcmeIdle://reader@db.example.test/sales";

  test("is named as a caution a screen reader hears, fills nothing and keeps the text", () => {
    open();
    paste(TEXT);

    const sentence =
      "This address is for Acme Idle, which is on this server and not in use. An administrator can add it.";
    expect(screen.getByTestId("connection-test-message").textContent).toBe(sentence);
    expect(screen.getByTestId("connection-test-result").getAttribute("data-tone")).toBe("warning");
    expect(screen.getByTestId("paste-answer").textContent).toBe(sentence);
    expect((screen.getByPlaceholderText(/scheme:\/\/user:pass@host/) as HTMLInputElement).value).toBe(TEXT);
    expect(screen.queryByTestId("connection-engine-chosen-name")).toBeNull();
    expect((document.getElementById("name") as HTMLInputElement).value).toBe("");
  });

  test("one no engine on the server reads is refused as it was, and heard too", () => {
    open(withNotInUse(publishedClientCatalog()));
    paste("acmefoo://db.example.test");
    const refusal = screen.getByTestId("connection-test-message").textContent ?? "";
    expect(refusal).toStartWith("Could not parse connection string. Supported formats: ");
    expect(screen.getByTestId("connection-test-result").getAttribute("data-tone")).toBe("error");
    expect(screen.getByTestId("paste-answer").textContent).toBe(refusal);
  });

  test("where no engine in use reads an address, the box names no formats, and its refusal says so", () => {
    open(withNotInUse({ ...SERVED, engines: [] }));
    fireEvent.click(screen.getByRole("button", { name: /Paste URL/ }));
    expect(screen.queryByTestId("paste-formats")).toBeNull();
    cleanup();

    open(withNotInUse({ ...SERVED, engines: [] }));
    paste("https://db.example.test");
    expect(screen.getByTestId("connection-test-message").textContent).toBe(
      "Could not parse connection string. No engine in use reads one.",
    );
  });

  test("the answer is mounted empty with the paste box", () => {
    open();
    expect(screen.queryByTestId("paste-answer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Paste URL/ }));
    expect(screen.getByTestId("paste-answer").tagName).toBe("OUTPUT");
    expect(screen.getByTestId("paste-answer").textContent).toBe("");
  });
});

test("the dialog refuses to edit a connection of an engine not in use under its own title", () => {
  const record = { id: "i", name: "Events", createdAt: new Date(0) };
  open(undefined, { ...record, type: IDLE.id } as unknown as DatabaseConnection);
  expect(screen.getByRole("heading", { name: IDLE_TITLE })).toBeTruthy();
  expect(screen.getByTestId("connection-edit-refusal").textContent).toBe(`Events: ${IDLE_SENTENCE}`);
  cleanup();
  open(undefined, { ...record, type: "acmefoo" } as unknown as DatabaseConnection);
  expect(screen.getByRole("heading", { name: "Connection unavailable" })).toBeTruthy();
  expect(screen.getByTestId("connection-edit-refusal").textContent).toBe(`Events: ${unknownTypeSentence("acmefoo")}`);
});
