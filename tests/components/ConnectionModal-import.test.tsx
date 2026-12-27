import "../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { changeEngine } from "../helpers/connection-dialog";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { MotionGlobalConfig } from "framer-motion";

import { ConnectionModal } from "@/components/ConnectionModal";
import { CONNECTION_IMPORT_ACTION_ID } from "@/components/ConnectionImportPanel";
import type { DatabaseConnection } from "@/lib/types";
import { withDialogFacts } from "../helpers/package-catalog";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";
import { servedEngine } from "@/lib/catalog/client-catalog";

/**
 * The connection dialog offers an import exactly where the chosen engine's catalog entry declares one, through the real
 * dialog, the real form hook and the real composer, with nothing mocked: a provider package's engine's import, read on
 * the server by its package (src/app/api/connections/import/route.ts), since Studio holds no importer of its own. The
 * library's exported dialog reads the library's catalog, where no engine declares an import. The import panel's own
 * mechanics are held by tests/components/ConnectionImportPanel.test.tsx, and filling the form from a package engine's
 * import by tests/components/ConnectionModal-package-import.test.tsx.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends, which surfaces
// as an unhandled AbortError, so animations finish at once here.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

/** The label the planted engine's catalog entry declares for its import (`withDialogFacts`). */
const IMPORT_LABEL = "Import Acme profile";

/** A catalog serving the planted engine that declares an import, beside the bundled engines. */
/**
 * The planted engine that declares an import, beside a second planted engine that declares none: LibreDB, a bundled
 * engine, stood beside it before it moved into its provider package (#3182).
 */
function importingCatalog() {
  return plantedClientCatalog(["acmeform", "acmebare"], [], { acmeform: withDialogFacts }).client;
}

/** The display name of the planted engine that declares no import. */
const bareName = () => servedEngine(importingCatalog(), "acmebare").client.displayName;

function choose(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

describe("ConnectionModal: a declared connection import", () => {
  test("no action where the chosen engine declares none", () => {
    // A second planted engine, which declares no import, beside the one that declares one.
    const catalog = plantedClientCatalog(["acmeform", "acmebare"], [], { acmeform: withDialogFacts }).client;
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog });
    choose(servedEngine(catalog, "acmebare").client.displayName);
    expect(screen.queryByTestId(CONNECTION_IMPORT_ACTION_ID)).toBeNull();
  });

  test("switching to an engine that declares none takes the action away", () => {
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog: importingCatalog() });
    choose("Acme Form");
    expect(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID)).toBeTruthy();
    changeEngine(bareName());
    expect(screen.queryByTestId(CONNECTION_IMPORT_ACTION_ID)).toBeNull();
  });

  test("switching away and back drops what the import had read", async () => {
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog: importingCatalog() });
    choose("Acme Form");
    await act(async () => {
      fireEvent.click(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID));
    });
    fireEvent.change(screen.getByTestId("connection-import-text"), { target: { value: "profile: staging\n" } });
    await waitFor(() => {
      expect((screen.getByTestId("connection-import-read") as HTMLButtonElement).disabled).toBe(false);
    });
    changeEngine(bareName());
    changeEngine("Acme Form");
    expect(screen.queryByTestId("connection-import-text")).toBeNull();
    expect(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID).textContent).toBe(IMPORT_LABEL);
  });

  test("no action while a connection is edited", () => {
    const editing: DatabaseConnection = {
      id: "c1",
      name: "saved",
      type: "acmeform",
      host: "saved.example",
      port: 443,
      createdAt: new Date(0),
    };
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} editConnection={editing} />, {
      catalog: importingCatalog(),
    });
    expect(screen.queryByTestId(CONNECTION_IMPORT_ACTION_ID)).toBeNull();
  });

  test("a package engine that declares an import is offered it, read on the server", async () => {
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog: importingCatalog() });
    choose("Acme Form");
    expect(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID).textContent).toBe(IMPORT_LABEL);
    await act(async () => {
      fireEvent.click(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID));
    });
    expect(screen.getByTestId("connection-import-disclosure")).toBeTruthy();
  });
});
