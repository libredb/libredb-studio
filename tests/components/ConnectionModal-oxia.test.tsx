import "../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import { ConnectionModal } from "@/components/ConnectionModal";
import { getDBConfig } from "@/lib/db-ui-config";
import type { DatabaseConnection } from "@/lib/types";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";

/**
 * Oxia's data servers in the real dialog, a field Oxia's declaration declares for itself: drawn at its place in Oxia's
 * field list, under its declared label and hint, saved as typed. The cases moved out of
 * tests/components/ConnectionModal.test.tsx, whose mocked form drew the box as a core field, the first with its title
 * kept and read through the real catalog. Oxia's switch ports or
 * retires each title here through its case table.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

/** The dialog opened on a new connection of the engine `name` labels, its saves recorded. */
function openOn(name: string): DatabaseConnection[] {
  const saved: DatabaseConnection[] = [];
  render(
    <ConnectionModal
      isOpen
      onClose={() => {}}
      onConnect={(connection) => {
        saved.push(connection);
      }}
      onTestConnection={async () => ({ success: true })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name }));
  return saved;
}

/** Whether `first` comes before `second` in the document. */
const precedes = (first: Node, second: Node) =>
  (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

describe("Oxia's data servers in the connection dialog", () => {
  test("oxia draws Host, Port, Token, Namespace and Data servers, and no User box", () => {
    openOn("Oxia");
    for (const field of ["host", "port", "password", "database", "dataServers"]) {
      expect([field, document.getElementById(field) !== null]).toEqual([field, true]);
    }
    expect(document.getElementById("user")).toBeNull();
    expect(document.querySelector('label[for="password"]')?.textContent).toBe("Token");
    expect(document.querySelector('label[for="database"]')?.textContent).toBe("Namespace");
    expect(document.querySelector('label[for="dataServers"]')?.textContent).toBe("Data servers");
    // The Namespace box shows what an empty one means, not the dialog's "db" (ruling R34).
    expect((document.getElementById("database") as HTMLInputElement | null)?.placeholder).toBe("default");
    // The consent box under SSL Mode disable, with Oxia's own sentence under it.
    expect(screen.getByLabelText("Send the password without TLS").getAttribute("aria-describedby")).toBe(
      "allowInsecureAuth-hint",
    );
    expect(document.getElementById("allowInsecureAuth-hint")?.textContent).toBe(
      getDBConfig("oxia").fieldHints?.allowInsecureAuth,
    );
  });

  test("draws the data servers box between the namespace and the SSL section, under its declared label and hint", async () => {
    const saved = openOn("Oxia");
    const box = document.getElementById("dataServers") as HTMLInputElement | null;
    if (box === null) throw new Error("the Oxia dialog draws no Data servers box");
    expect(document.querySelector('label[for="dataServers"]')?.textContent).toBe("Data servers");
    expect(box.getAttribute("aria-describedby")).toBe("dataServers-hint");
    expect(document.getElementById("dataServers-hint")?.textContent).toBe(getDBConfig("oxia").fieldHints?.dataServers);
    const namespace = document.getElementById("database") as HTMLElement;
    const ssl = screen.getByRole("button", { name: "SSL / TLS" });
    expect([precedes(namespace, box), precedes(box, ssl)]).toEqual([true, true]);

    // What is typed is saved as typed.
    fireEvent.change(box, { target: { value: "  a.internal:6648, b.internal:6648 " } });
    fireEvent.click(screen.getByRole("button", { name: "Establish Connection" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect((saved[0] as unknown as Record<string, unknown>).dataServers).toBe("  a.internal:6648, b.internal:6648 ");
  });

  test("a type that does not take the field draws no box", () => {
    openOn("PostgreSQL");
    expect(document.getElementById("dataServers")).toBeNull();
    expect(document.querySelector('label[for="dataServers"]')).toBeNull();
  });
});
