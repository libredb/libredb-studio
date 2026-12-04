/**
 * InfluxDB's and InfluxDB 3's import targets: describe "DataImportModal on an InfluxDB connection (InfluxDB spec I1)",
 * with its banner and docblock, moved out of the shared test tests/components/DataImportModal.test.tsx with its title,
 * inputs and assertions kept. The harness is the least of that file's that loads and that the case reads: the DOM, the
 * shared sonner and navigation mocks, the engine catalog render, and copies of its `noop` and `simulateFileUpload`;
 * `TEST_CREATE_TABLE_SPEC` is imported from tests/helpers/mock-provider.ts as that file imports it. The rule over every
 * engine stays in that file on describe "DataImportModal target filtering" ("no metric is offered as an import target"
 * and its control, a kind that takes row writes); this case pins the pair's own declared object kinds. The pair's
 * switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, within, fireEvent, act } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../../helpers/engine-catalog";
import { DataImportModal } from "@/components/DataImportModal";
import type { DetailedObject } from "@/lib/db/detailed-object";
import { INFLUXQL_OBJECT_KINDS } from "@/lib/db/providers/timeseries/influxdb/influxql-objects";
import { INFLUXDB3_OBJECT_KINDS } from "@/lib/db/providers/timeseries/influxdb/sql-objects";
import type { ProviderCapabilities } from "@/lib/db/types";
import { TEST_CREATE_TABLE_SPEC } from "../../../helpers/mock-provider";

const noop = mock(() => {});

/**
 * Simulate a file upload by creating a mock File and dispatching a change event,
 * then synchronously invoking the FileReader's onload callback.
 */
function simulateFileUpload(container: HTMLElement, content: string, filename: string) {
  const file = new File([content], filename, { type: filename.endsWith(".json") ? "application/json" : "text/csv" });

  // Capture FileReader.readAsText calls and synchronously fire onload
  const origFileReader = globalThis.FileReader;
  const mockReaderInstance = {
    readAsText: mock(function (this: { onload: ((e: { target: { result: string } }) => void) | null }) {
      // fire onload synchronously
      if (this.onload) {
        this.onload({ target: { result: content } });
      }
    }),
    onload: null as ((e: { target: { result: string } }) => void) | null,
  };
  globalThis.FileReader = class {
    onload = null as ((e: { target: { result: string } }) => void) | null;
    readAsText() {
      mockReaderInstance.onload = this.onload;
      mockReaderInstance.readAsText.call(this);
    }
  } as unknown as typeof FileReader;

  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [file], writable: false });
  fireEvent.change(input);

  globalThis.FileReader = origFileReader;
}

// =============================================================================
// An InfluxDB measurement or table is never an import target (InfluxDB spec I1)
// =============================================================================

/**
 * Both InfluxDB types are read-only in v1: neither the `measurement` kind of `influxdb` nor the `table` kind of
 * `influxdb3` declares `acceptsRowWrites`, so the dialog offers no object of either as an import target, and the
 * InfluxQL quoting is never asked of an import. The kinds below are the providers' own declarations, so this pins
 * the real ones, beside the control where the same objects take row writes.
 */
describe("DataImportModal on an InfluxDB connection (InfluxDB spec I1)", () => {
  afterEach(() => {
    cleanup();
  });

  const objects: DetailedObject[] = [
    { name: "cpu", kind: "measurement", path: ["telegraf", "cpu"], columns: [], indexes: [] },
    { name: "home", kind: "table", path: ["home"], columns: [], indexes: [] },
  ];

  function targetNamesOver(capabilities: ProviderCapabilities): string[] {
    const { baseElement } = render(
      <DataImportModal isOpen onClose={noop} onImport={noop} tables={objects} capabilities={capabilities} />,
    );
    act(() => {
      simulateFileUpload(baseElement, "room,temp\nkitchen,21", "data.csv");
    });
    act(() => {
      fireEvent.click(within(baseElement).getByText("Configure Import"));
    });
    const select = within(baseElement).getByLabelText("Select Table") as HTMLSelectElement;
    return Array.from(select.options)
      .map((option) => option.textContent ?? "")
      .filter((text) => text !== "-- Select a table --");
  }

  test.each([
    ["influxdb", "influxql", INFLUXQL_OBJECT_KINDS],
    ["influxdb3", "sql", INFLUXDB3_OBJECT_KINDS],
  ] as const)("no %s object is offered as an import target", (_type, queryLanguage, objectKinds) => {
    const capabilities = {
      queryLanguage,
      createTable: TEST_CREATE_TABLE_SPEC,
      objectKinds,
    } as unknown as ProviderCapabilities;
    expect(targetNamesOver(capabilities)).toEqual([]);
    // The control: the same objects under kinds that take row writes are offered.
    cleanup();
    const writable = {
      ...capabilities,
      objectKinds: objectKinds.map((kind) => ({ ...kind, acceptsRowWrites: true })),
    } as unknown as ProviderCapabilities;
    expect(targetNamesOver(writable).length).toBeGreaterThan(0);
  });
});
