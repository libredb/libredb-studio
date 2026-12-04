import "../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { bundledClientCatalog, renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { MotionGlobalConfig } from "framer-motion";

import { ConnectionModal } from "@/components/ConnectionModal";
import { CONNECTION_IMPORT_ACTION_ID } from "@/components/ConnectionImportPanel";
import { ConnectionModal as PackagedConnectionModal } from "@/exports/components";
import type { DatabaseConnection } from "@/lib/types";
import { withDialogFacts } from "../helpers/package-catalog";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";

/**
 * The connection dialog offers an import exactly where the chosen engine's catalog entry declares one that Studio binds,
 * through the real dialog, the real form hook and the real composer, with nothing mocked: Kubernetes' kubeconfig import,
 * the one a bundled declaration names, read in the browser, and a provider package's engine's, whose named importer
 * Studio's table holds no row for, read on the server by its package (src/app/api/connections/import/route.ts). The
 * same component is the one the package exports. The import panel's own mechanics, a parser loaded only when the
 * import opens among them, are held by tests/components/ConnectionImportPanel.test.tsx; filling the form from a
 * kubeconfig by tests/components/ConnectionModal-kubeconfig.test.tsx, and from a package engine's import by
 * tests/components/ConnectionModal-package-import.test.tsx.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends, which surfaces
// as an unhandled AbortError, so animations finish at once here.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

/** The label Kubernetes' catalog entry declares for its import. */
function kubernetesImportLabel(): string {
  const engine = bundledClientCatalog().engines.find(({ id }) => id === "kubernetes");
  const label = engine?.client.connection.form.import?.label;
  if (label === undefined) throw new Error("the bundled catalog's kubernetes entry declares no import");
  return label;
}

function choose(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

describe("ConnectionModal: a declared connection import", () => {
  test("no action where the chosen engine declares none", () => {
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />);
    choose("PostgreSQL");
    expect(screen.queryByTestId(CONNECTION_IMPORT_ACTION_ID)).toBeNull();
  });

  test("the declared label is offered for a new connection", () => {
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />);
    choose("Kubernetes");
    expect(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID).textContent).toBe(kubernetesImportLabel());
  });

  test("switching to an engine that declares none takes the action away", () => {
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />);
    choose("Kubernetes");
    expect(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID)).toBeTruthy();
    choose("MySQL");
    expect(screen.queryByTestId(CONNECTION_IMPORT_ACTION_ID)).toBeNull();
  });

  test("switching away and back drops what the import had read", async () => {
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />);
    choose("Kubernetes");
    await act(async () => {
      fireEvent.click(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID));
    });
    fireEvent.change(screen.getByTestId("connection-import-text"), { target: { value: "kind: Config\n" } });
    await waitFor(() => {
      expect((screen.getByTestId("connection-import-read") as HTMLButtonElement).disabled).toBe(false);
    });
    choose("MySQL");
    choose("Kubernetes");
    expect(screen.queryByTestId("connection-import-text")).toBeNull();
    expect(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID).textContent).toBe(kubernetesImportLabel());
  });

  test("no action while a connection is edited", () => {
    const editing: DatabaseConnection = {
      id: "c1",
      name: "saved",
      type: "kubernetes",
      host: "saved.example",
      port: 443,
      createdAt: new Date(0),
    };
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} editConnection={editing} />);
    expect(screen.queryByTestId(CONNECTION_IMPORT_ACTION_ID)).toBeNull();
  });

  test("a package engine that declares an import is offered it, read on the server", async () => {
    const catalog = plantedClientCatalog(["acmeform"], [], { acmeform: withDialogFacts }).client;
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog });
    choose("Acme Form");
    expect(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID).textContent).toBe("Import Acme profile");
    await act(async () => {
      fireEvent.click(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID));
    });
    expect(screen.getByTestId("connection-import-disclosure")).toBeTruthy();
  });

  test("the package's exported ConnectionModal, this dialog inside the library's catalog, offers the same action", () => {
    render(<PackagedConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />);
    choose("Kubernetes");
    expect(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID).textContent).toBe(kubernetesImportLabel());
  });
});
