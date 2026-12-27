import { fireEvent, screen, within } from "@testing-library/react";

/**
 * Changes the connection dialog's chosen engine as a reader does: `Change` opens the list the chosen engine's row
 * replaced, then the card named `name` is pressed.
 */
export function changeEngine(name: string): void {
  fireEvent.click(screen.getByRole("button", { name: "Change engine" }));
  fireEvent.click(within(screen.getByTestId("connection-engine-picker")).getByRole("button", { name }));
}
