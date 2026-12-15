/**
 * The provider install screen's shared parts (src/components/admin/providers/screen-parts.tsx): a failure shown with
 * Studio's sentence, its reason code and each refusal, as an alert; a hash shortened with the whole one in its title.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import React from "react";
import { FailureNotice, ShortHash } from "@/components/admin/providers/screen-parts";

afterEach(() => {
  cleanup();
});

describe("FailureNotice", () => {
  test("is an alert with the sentence, the reason code, each refusal and the action given", () => {
    const { getByRole, getByText } = render(
      <FailureNotice
        failure={{
          status: 502,
          reason: "catalog-registry-failed",
          sentence: "The installer could not read the provider catalog.",
          refusals: [
            { rule: "install-registry", subject: "https://registry.npmjs.org/x", sentence: "HTTP 503" },
            { rule: "set-digest", sentence: "The digest differs." },
          ],
          reasons: [{ rule: "install-native", sentence: "It holds a native addon." }],
          packages: [],
          installerOutput: [],
        }}
        action={<button type="button">Try again</button>}
      />,
    );
    const alert = getByRole("alert");
    expect(alert.textContent).toContain("The installer could not read the provider catalog.");
    expect(getByText("catalog-registry-failed")).not.toBeNull();
    expect(alert.textContent).toContain("install-registry: https://registry.npmjs.org/x: HTTP 503");
    expect(alert.textContent).toContain("set-digest: The digest differs.");
    expect(alert.textContent).toContain("install-native: It holds a native addon.");
    expect(getByRole("button", { name: "Try again" })).not.toBeNull();
  });

  test("a trial that left no report shows the installer's own last lines under a label, as preformatted text", () => {
    const { getByRole } = render(
      <FailureNotice
        failure={{
          status: 502,
          reason: "trial-no-report",
          sentence: "The trial left no report Studio can read; it ended with exit code 1.",
          refusals: [],
          reasons: [],
          packages: [],
          installerOutput: ["Error: npm registry answered 403", "    at fetch (<install directory>/x.mjs:1:2)"],
        }}
      />,
    );
    const output = getByRole("region", { name: "The installer's last lines" });
    expect(output.querySelector("pre")?.textContent).toBe(
      "Error: npm registry answered 403\n    at fetch (<install directory>/x.mjs:1:2)",
    );
  });

  test("a failure with no reason code shows no code", () => {
    const { getByRole } = render(
      <FailureNotice
        failure={{
          status: null,
          reason: null,
          sentence: "Studio could not be reached (x).",
          refusals: [],
          reasons: [],
          packages: [],
          installerOutput: [],
        }}
      />,
    );
    expect(getByRole("alert").textContent).toBe("Studio could not be reached (x).");
  });
});

describe("ShortHash", () => {
  test("shows the first 12 characters, the whole hash in its title", () => {
    const { getByTitle } = render(<ShortHash value={"a".repeat(64)} />);
    expect(getByTitle("a".repeat(64)).textContent).toBe(`${"a".repeat(12)}…`);
  });

  test("shows a short value whole", () => {
    const { getByTitle } = render(<ShortHash value="abc" />);
    expect(getByTitle("abc").textContent).toBe("abc");
  });
});
