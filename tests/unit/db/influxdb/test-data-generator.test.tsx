/**
 * The test data modal on an InfluxQL connection: describe "TestDataGenerator" > "closed with no object chosen, as
 * StudioModals mounts it, it renders nothing on an InfluxQL connection", with its comment, moved out of the shared test
 * tests/components/TestDataGenerator.test.tsx with its title, describe path, inputs and assertions kept, and that file's
 * DOM setup, its two shared mocks, the engine catalog render and `capsOf` copied. The rule over every engine stays in
 * that file on "does not render when isOpen is false"; this case pins that InfluxQL's quoting of the empty path is
 * never asked while the modal is closed. The pair's switch ports or removes tests/unit/db/influxdb/ and names each
 * title here in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";
import { TestDataGenerator } from "@/components/TestDataGenerator";
import type { ProviderCapabilities } from "@/lib/db/types";

/**
 * The declaration this modal now takes instead of a bare `queryLanguage` string: the
 * generated INSERT names the object's whole ADDRESS, so it needs the dialect's quoting as
 * well as its language (#789, Task 35).
 */
function capsOf(overrides: Partial<ProviderCapabilities>): ProviderCapabilities {
  return { queryLanguage: "sql", ...overrides } as unknown as ProviderCapabilities;
}

describe("TestDataGenerator", () => {
  afterEach(() => {
    cleanup();
  });

  test("closed with no object chosen, as StudioModals mounts it, it renders nothing on an InfluxQL connection", () => {
    // The InfluxQL quoting of the empty path threw during this render and took the whole Studio down
    // for every influxdb connection, in the standalone app and in the embedded StudioWorkspace.
    const { container } = render(
      <TestDataGenerator
        isOpen={false}
        onClose={mock(() => {})}
        tablePath={[]}
        tableSchema={null}
        capabilities={capsOf({ queryLanguage: "influxql" })}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(container.textContent).toBe("");
  });
});
