/** Everything written to the console between `captureConsole()` and `restore()`, as the terminal would show it. */
import { spyOn } from "bun:test";
import { inspect } from "node:util";

export function captureConsole(): { text(): string; restore(): void } {
  const lines: string[] = [];
  const spies = (["debug", "info", "log", "warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...values: unknown[]) => {
      lines.push(values.map((value) => (typeof value === "string" ? value : inspect(value))).join(" "));
    }),
  );
  return {
    text: () => lines.join("\n"),
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}
