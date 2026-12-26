/**
 * The connection dialog, driven the way a reader does.
 *
 * `openConnectionDialog` opens it through the sidebar header's `New connection` button, found by its accessible name
 * (its `aria-label` in src/components/sidebar/Sidebar.tsx).
 *
 * Never by its position. The header draws `Read the objects again` and `Show ERD Diagram` before it once the active
 * connection's metadata has loaded, and the Sample (LibreDB) connection is active at sign-in, so which button comes
 * first depends on whether that read landed before the click. tests/unit/e2e-connection-dialog.test.ts holds every
 * spec to this helper.
 */
import type { Locator, Page } from "@playwright/test";

export const NEW_CONNECTION_LABEL = "New connection";

export async function openConnectionDialog(page: Page): Promise<void> {
  await page.getByRole("button", { name: NEW_CONNECTION_LABEL, exact: true }).click();
}

/** The row that names the chosen engine in place of the engine list: its icon, its name and `Change`. */
export function chosenEngineRow(page: Page): Locator {
  return page.getByTestId("connection-engine-chosen-name").locator("..");
}

/** Chooses another engine once one is chosen: `Change` opens the list again, then the card named `name` is pressed. */
export async function changeEngine(page: Page, name: string): Promise<void> {
  const picker = page.getByTestId("connection-engine-picker");
  await picker.getByRole("button", { name: "Change engine", exact: true }).click();
  await picker.getByRole("button", { name, exact: true }).click();
}

/**
 * Opens the chosen engine's compatibility notes, which wait behind the line that counts the products its driver also
 * serves, and answers the box that holds both.
 */
export async function openCompatibilityNotes(page: Page): Promise<Locator> {
  const hint = page.getByTestId("wire-compat-hint");
  // Closed at first: a line already open is not found, rather than closed by the press.
  await hint.getByRole("button", { name: /^This driver also serves \d+ other product/, expanded: false }).click();
  return hint;
}
