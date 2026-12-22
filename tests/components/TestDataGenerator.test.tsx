import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import React from "react";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, render as renderBare, waitFor } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import {
  PLANTED_REFUSAL_CODE,
  plantedClientCatalog,
  publishedEngine,
  publishedLibraryPackageEngines,
} from "../helpers/planted-client-catalog";
import { plantedSqlEngine, withBacktickSqlWriting, withPlantedSqlWriting } from "../helpers/planted-sql-engine";
import { TestDataGenerator } from "@/components/TestDataGenerator";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";
import type { DetailedObject } from "@/lib/db/detailed-object";
import { UNTYPED_CAPABILITIES_SENTENCE } from "@/lib/db/type-id-sentences";
import type { ProviderCapabilities } from "@/lib/db/types";
import { OUTSIDE_THE_UNION, refusalOf } from "../helpers/outside-the-union";

// The library's build carries the packages the distribution lists, PostgreSQL's among them, so `LIBRARY_CATALOG` serves
// their engines; the published component is imported after the mock and dynamically, for the reason
// tests/components/studio/embedded-object-tree.test.tsx gives.
mock.module("@/workspace/library-package-engines", () => ({
  LIBRARY_PACKAGE_ENGINES: Object.freeze(publishedLibraryPackageEngines()),
}));
const { TestDataGenerator: PublishedTestDataGenerator } = await import("@/exports/components");

/**
 * The declaration this modal now takes instead of a bare `queryLanguage` string: the
 * generated INSERT names the object's whole ADDRESS, so it needs the dialect's quoting as
 * well as its language (#789, Task 35).
 */
function capsOf(overrides: Partial<ProviderCapabilities>): ProviderCapabilities {
  return { queryLanguage: "sql", ...overrides } as unknown as ProviderCapabilities;
}
// A JSON language's declaration with one container level, the database.
const jsonCaps = capsOf({
  queryLanguage: "json",
  containerLevels: [{ id: "schema", label: "Database", labelPlural: "Databases" }],
});
const postgresCaps = capsOf({ defaultPort: 5432 });

// The insecure-context harness, as in tests/components/copy-button.test.tsx: an absent
// `navigator.clipboard` is what plain HTTP off loopback actually hands the page, and an
// editing command that answers false is what a browser that refuses the copy does.
const originalClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
const originalExecCommand = Object.getOwnPropertyDescriptor(globalThis.document, "execCommand");

function setClipboard(clipboard: { writeText: (text: string) => Promise<void> } | undefined): void {
  Object.defineProperty(globalThis.navigator, "clipboard", { value: clipboard, configurable: true });
}

function setExecCommand(execCommand: ((command: string) => boolean) | undefined): void {
  Object.defineProperty(globalThis.document, "execCommand", { value: execCommand, configurable: true });
}

const schema: DetailedObject = {
  name: "employees",
  kind: "table",
  path: ["employees"],
  indexes: [],
  columns: [
    { name: "id", type: "SERIAL", nullable: false, isPrimary: true },
    { name: "email", type: "VARCHAR(255)", nullable: false, isPrimary: false },
    { name: "name", type: "VARCHAR(100)", nullable: false, isPrimary: false },
    { name: "salary", type: "DECIMAL(10,2)", nullable: true, isPrimary: false },
  ],
};

/**
 * A MySQL/MariaDB reading (#1033): `type` is the type AS DECLARED and `baseType` the family.
 * An `ENUM` carries its VALUES in the declaration, so `enum('int','text')` answers a
 * substring test for `int` and picks a generator that writes numbers into a string column.
 */
const declaredTypeSchema: DetailedObject = {
  name: "lentest",
  kind: "table",
  path: ["lentest"],
  indexes: [],
  columns: [
    { name: "qty", type: "int unsigned", baseType: "int", nullable: true, isPrimary: false },
    { name: "flavour", type: "enum('int','text')", baseType: "enum", nullable: true, isPrimary: false },
  ],
};

describe("TestDataGenerator", () => {
  afterEach(() => {
    cleanup();
    if (originalClipboard === undefined) setClipboard(undefined);
    else Object.defineProperty(globalThis.navigator, "clipboard", originalClipboard);
    if (originalExecCommand === undefined) setExecCommand(undefined);
    else Object.defineProperty(globalThis.document, "execCommand", originalExecCommand);
  });

  test("a failed schema read is stated in place of the statement, with nothing to copy or run (#3749)", () => {
    const dialog = (tableSchema: DetailedObject | null, schemaError: string | null) => (
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={tableSchema}
        schemaError={schemaError}
        databaseType="postgres"
        onExecuteQuery={mock(() => {})}
      />
    );
    const { container, getByRole, getByTestId, getByText, getByTitle, queryByTestId, queryByText, rerender } = render(
      dialog(null, "permission denied"),
    );
    expect(getByTestId("test-data-schema-error").textContent).toContain("The schema could not be read");
    expect(getByTitle("permission denied").className).toContain("line-clamp-3");
    expect(container.textContent).not.toContain("0 columns");
    expect(queryByTestId("test-data-copy")).toBeNull();
    expect(queryByText("Execute")).toBeNull();
    // Nothing is written, so nothing sets its rows, writes it again or lists its columns.
    expect(queryByText("Rows:")).toBeNull();
    expect(queryByText("Regenerate")).toBeNull();
    expect(queryByTestId("test-data-columns")).toBeNull();
    // Nor does a bar with no text and no button in it close the dialog (#3832): the failure is the last thing drawn.
    expect(getByRole("dialog").lastElementChild?.contains(getByTestId("test-data-schema-error"))).toBe(true);

    // The read answers while the dialog is open.
    rerender(dialog(schema, null));
    expect(queryByTestId("test-data-schema-error")).toBeNull();
    expect(getByText("Rows:")).toBeTruthy();
    expect(getByText("Regenerate")).toBeTruthy();
    expect(getByTestId("test-data-columns").textContent).toContain("email");
  });

  test("does not render when isOpen is false", () => {
    const { container } = render(
      <TestDataGenerator
        isOpen={false}
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(container.textContent).toBe("");
  });

  test("renders header, row controls, and SQL preview", () => {
    const { queryByText, container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(queryByText("Test Data Generator")).not.toBeNull();
    expect(queryByText("employees")).not.toBeNull();
    expect(queryByText("10")).not.toBeNull();
    expect(container.textContent).toContain("INSERT INTO employees");
  });

  // CQL's INSERT takes one row: on Cassandra 5.0.9 a multi-row VALUES list answered "mismatched input ','
  // expecting EOF" (#1410), so an engine declaring no multi-row insert gets one statement per row. The declaration is
  // the capability alone, so the rows restate it on PostgreSQL's dialect since Cassandra moved into its provider package.
  test("writes one INSERT per row where the engine declares no multi-row insert", () => {
    const renderWith = (databaseType: string, capabilities: ProviderCapabilities): string => {
      const { container } = render(
        <TestDataGenerator
          isOpen
          onClose={mock(() => {})}
          tablePath={["shop", "employees"]}
          tableSchema={schema}
          databaseType={databaseType}
          capabilities={capabilities}
          onExecuteQuery={mock(() => {})}
        />,
      );
      const text = container.textContent ?? "";
      cleanup();
      return text;
    };
    const single = renderWith("postgres", { ...postgresCaps, supportsMultiRowInsert: false });
    const inserts = single.match(/INSERT INTO shop\.employees/g) ?? [];
    expect(inserts.length).toBeGreaterThan(1);
    expect(single.match(/VALUES/g)?.length).toBe(inserts.length);
    expect(single).not.toContain("),");

    const multi = renderWith("postgres", postgresCaps);
    expect(multi.match(/INSERT INTO/g)?.length).toBe(1);
    expect(multi).toContain("),");
  });

  test("quotes COLUMN names the way the connected engine reads an identifier", () => {
    // The target moved onto `quoteObjectPath` (#789) while the column list kept a
    // hardcoded `"`, so the two halves of one statement spoke different dialects.
    // A column whose name needs quoting is what separates them: an engine that quotes
    // names in backticks (a planted package engine here, as MySQL's package declares)
    // backticks it, PostgreSQL double-quotes it, and `"order date"` is what MySQL reads
    // as a string literal rather than a column, so the INSERT did not parse at all.
    const awkward: DetailedObject = {
      ...schema,
      columns: [{ name: "order date", type: "VARCHAR(50)", nullable: false, isPrimary: false }],
    };
    const planted = plantedSqlEngine({ edit: withBacktickSqlWriting });
    const render1 = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["shop", "employees"]}
        tableSchema={awkward}
        databaseType={planted.engine.id}
        capabilities={planted.capabilities}
        onExecuteQuery={mock(() => {})}
      />,
      { catalog: planted.catalog },
    );
    const backticked = render1.container.textContent ?? "";
    expect(backticked).toContain("`order date`");
    expect(backticked).not.toContain('"order date"');
    cleanup();

    // The control: the same column, a different engine, a different spelling. Without
    // it the assertion above would pass for a component that quoted nothing at all.
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["shop", "employees"]}
        tableSchema={awkward}
        databaseType="postgres"
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(container.textContent ?? "").toContain('"order date"');
  });

  test("capabilities without a databaseType draw the refusal by name, whatever port or quoting they declare", () => {
    const awkward: DetailedObject = {
      ...schema,
      columns: [{ name: "order date", type: "VARCHAR(50)", nullable: false, isPrimary: false }],
    };
    // MySQL's port names no engine, a declared quoting does not stand in for the type, and a JSON language's
    // refusal names the type's writing row: each needs the connection's type.
    for (const capabilities of [
      capsOf({ defaultPort: 3306 }),
      capsOf({ defaultPort: 3306, identifierQuoting: "backtick" }),
      jsonCaps,
    ]) {
      const { container, getByTestId, queryByTestId, queryByText } = render(
        <TestDataGenerator
          isOpen
          onClose={mock(() => {})}
          tablePath={["shop", "Order Items"]}
          tableSchema={awkward}
          capabilities={capabilities}
          onExecuteQuery={mock(() => {})}
        />,
      );
      expect(getByTestId("test-data-refusal").textContent).toBe(`This connection: ${UNTYPED_CAPABILITIES_SENTENCE}`);
      expect(container.textContent).not.toContain("INSERT");
      expect(container.textContent).not.toContain("insertMany");
      expect(queryByTestId("test-data-copy")).toBeNull();
      expect(queryByText("Execute")).toBeNull();
      cleanup();
    }
  });

  test("an equal declaration in a new object keeps the statement, and one that quotes differently rewrites it", () => {
    // The statement holds random values, so a host that builds its declaration in render must not regenerate
    // every row on each re-render: the memo reads the declaration's content, not its identity.
    const awkward: DetailedObject = {
      ...schema,
      columns: [
        { name: "order date", type: "VARCHAR(50)", nullable: false, isPrimary: false },
        { name: "salary", type: "DECIMAL(10,2)", nullable: true, isPrimary: false },
      ],
    };
    const view = (capabilities: ProviderCapabilities) => (
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["shop", "employees"]}
        tableSchema={awkward}
        databaseType="postgres"
        capabilities={capabilities}
        onExecuteQuery={mock(() => {})}
      />
    );
    const { container, rerender } = render(view(capsOf({ defaultPort: 5432 })));
    const first = container.textContent ?? "";
    expect(first).toContain('INSERT INTO shop.employees ("order date", salary)');
    rerender(view(capsOf({ defaultPort: 5432 })));
    expect(container.textContent ?? "").toBe(first);
    rerender(view(capsOf({ defaultPort: 5432, identifierQuoting: "backtick" })));
    expect(container.textContent ?? "").toContain("INSERT INTO shop.employees (`order date`, salary)");
  });

  test("writes an integer into an integer column whose name picks a generator of text (#3748)", () => {
    // The generator was chosen by column NAME and the quoting by column TYPE, so `phone BIGINT` was written
    // `'+1-555-…'`, quoted so the engine objected rather than reading statement grammar (PR #304 review). The type now
    // overrules a name generator whose values are of another kind, so the column is written a number.
    const mismatched: DetailedObject = {
      name: "contacts",
      kind: "table",
      path: ["contacts"],
      indexes: [],
      columns: [{ name: "phone", type: "BIGINT", nullable: false, isPrimary: false }],
    };
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["contacts"]}
        tableSchema={mismatched}
        onExecuteQuery={mock(() => {})}
      />,
    );

    const text = container.textContent || "";
    expect(text).toContain("phone: integer");
    expect(text).toMatch(/\(\d+\)/);
    expect(text).not.toContain("+1-555-");
  });

  test("quotes a numeric-looking value for an ENUM whose values spell a number type (#1033)", () => {
    // The mirror of the test above: here the VALUE is honest and the TYPE misleads. MySQL
    // reports `enum('int','x')` in `type`, which a substring test reads as an integer column,
    // so the `age` generator's number went into the statement bare. Measured on MySQL 26.7.0,
    // a bare number into an ENUM is an INDEX into its value list: `1` silently stores 'int',
    // and `42` is error 1265. The family in `baseType` is `enum`, so the value is quoted.
    const enumAge: DetailedObject = {
      name: "people",
      kind: "table",
      path: ["people"],
      indexes: [],
      columns: [{ name: "age", type: "enum('int','x')", baseType: "enum", nullable: true, isPrimary: false }],
    };
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["people"]}
        tableSchema={enumAge}
        onExecuteQuery={mock(() => {})}
      />,
    );

    const text = container.textContent || "";
    expect(text).toMatch(/\('\d+'\)/);
    expect(text).not.toMatch(/\(\d+\)/);
  });

  test("row count buttons change output", () => {
    const { queryByText, container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    fireEvent.click(queryByText("5")!);
    const text = container.textContent || "";
    expect(text).toContain("INSERT INTO employees");
  });

  test("execute button fires onExecuteQuery and closes once the host answers", async () => {
    const onExecuteQuery = mock((q: string) => {
      void q;
    });
    const onClose = mock(() => {});
    const { getByText } = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await act(async () => {
      fireEvent.click(getByText("Execute"));
    });
    expect(onExecuteQuery).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // ── inferFakerType: email column ────────────────────────────────────────────

  test("inferFakerType maps email column to email generator", () => {
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["shop", "users"]}
        tableSchema={{
          name: "users",
          kind: "table",
          path: ["shop", "users"],
          indexes: [],
          columns: [{ name: "email", type: "VARCHAR(255)", nullable: false, isPrimary: false }],
        }}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const text = container.textContent || "";
    expect(text).toContain("email: email");
    expect(text).toContain("@example.com");
  });

  // ── inferFakerType: phone column ────────────────────────────────────────────

  test("inferFakerType maps phone column to phone generator", () => {
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["contacts"]}
        tableSchema={{
          name: "contacts",
          kind: "table",
          path: ["contacts"],
          indexes: [],
          columns: [{ name: "phone", type: "VARCHAR(20)", nullable: true, isPrimary: false }],
        }}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const text = container.textContent || "";
    expect(text).toContain("phone: phone");
    expect(text).toContain("+1-555-");
  });

  // ── AutoIncrement columns excluded + shown with line-through ────────────────

  test("autoIncrement columns are excluded from SQL and shown with line-through", () => {
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const text = container.textContent || "";
    // SQL should NOT include the "id" column in INSERT
    expect(text).not.toContain('"id"');
    // The mapping preview should show "id: autoIncrement" with line-through class
    const spans = container.querySelectorAll("span.line-through");
    expect(spans.length).toBeGreaterThan(0);
    const autoIncrSpan = Array.from(spans).find((s) => s.textContent?.includes("id: autoIncrement"));
    expect(autoIncrSpan).not.toBeNull();
  });

  // ── A package SQL engine's SQL writing from its catalog entry ───────────────

  describe("a package SQL engine", () => {
    const textAndDate: DetailedObject = {
      name: "events",
      kind: "table",
      path: ["events"],
      indexes: [],
      columns: [
        { name: "title", type: "VARCHAR(100)", nullable: false, isPrimary: false },
        { name: "created_at", type: "TIMESTAMP", nullable: false, isPrimary: false },
      ],
    };

    test("a package SQL engine's rows are written under its declared SQL writing", () => {
      const { engine, catalog } = plantedSqlEngine({ edit: withPlantedSqlWriting });
      const { container } = render(
        <TestDataGenerator
          isOpen
          onClose={mock(() => {})}
          tablePath={["events"]}
          tableSchema={textAndDate}
          databaseType={engine.id}
          onExecuteQuery={mock(() => {})}
        />,
        { catalog },
      );
      const text = container.textContent ?? "";
      expect(text).toContain("INSERT INTO events");
      // Every value is the engine's declared literal, the text and the timestamp alike, which it writes as text.
      const values = [...text.matchAll(/\(([^()]*)\)/g)]
        .map((match) => match[1] ?? "")
        .filter((row) => row.includes("'"));
      expect(values.length).toBeGreaterThan(0);
      for (const row of values) expect(row).toMatch(/^N'[^']*', N'[^']*'$/);
    });

    test("an engine whose entry states no SQL writing is refused test data by name", () => {
      const { engine, catalog } = plantedSqlEngine({
        edit: (declared) => {
          delete (declared as Record<string, unknown>).sqlWriting;
          delete (declared as Record<string, unknown>).migrationDdl;
        },
      });
      expect(() =>
        render(
          <TestDataGenerator
            isOpen
            onClose={mock(() => {})}
            tablePath={["events"]}
            tableSchema={textAndDate}
            databaseType={engine.id}
            onExecuteQuery={mock(() => {})}
          />,
          { catalog },
        ),
      ).toThrow("Cannot generate test data: this engine's provider states no SQL writing.");
    });
  });

  // ── A JSON language's document insert ─────────────────────────────────────

  // The JSON request is the engine's own grammar, which no SQL writing row writes, so a JSON engine is refused in
  // words rather than handed another engine's request.
  test("refuses a JSON language whose engine's writing row declares no document insert", () => {
    // A planted package engine whose declared SQL writing states no document insert, its provider speaking JSON.
    const { engine, catalog } = plantedSqlEngine({ edit: withPlantedSqlWriting });
    expect(() =>
      render(
        <TestDataGenerator
          isOpen
          onClose={mock(() => {})}
          tablePath={["users"]}
          tableSchema={{
            name: "users",
            kind: "table",
            path: ["users"],
            indexes: [],
            columns: [{ name: "name", type: "VARCHAR(100)", nullable: false, isPrimary: false }],
          }}
          databaseType={engine.id}
          capabilities={capsOf({ queryLanguage: "json" })}
          onExecuteQuery={mock(() => {})}
        />,
        { catalog },
      ),
    ).toThrow(`Cannot generate test data: the ${engine.id} writing row declares no document insert.`);
  });

  // ── Copy button writes to clipboard ─────────────────────────────────────────

  test("copy button writes generated query to clipboard", () => {
    const mockWriteText = mock(() => Promise.resolve());
    setClipboard({ writeText: mockWriteText });

    const { getByTestId } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    fireEvent.click(getByTestId("test-data-copy"));
    expect(mockWriteText).toHaveBeenCalledTimes(1);
    const arg = (mockWriteText.mock.calls as unknown[][])[0][0] as string;
    expect(arg).toContain("INSERT INTO employees");
  });

  // ── "Copied!" feedback text ─────────────────────────────────────────────────

  test("reports the copy once the write has reported one", async () => {
    setClipboard({ writeText: mock(() => Promise.resolve()) });

    const { getByTestId } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(getByTestId("test-data-copy").textContent).toContain("Copy");
    expect(getByTestId("test-data-copy").textContent).not.toContain("Copied");
    fireEvent.click(getByTestId("test-data-copy"));
    await waitFor(() => expect(getByTestId("test-data-copy").textContent).toContain("Copied"));
  });

  // B43: the flag used to flip in the same statement that started the write, so on the
  // plain-HTTP channels this product ships on it read "Copied!" over an empty clipboard.
  test("does not claim a copy when both write paths refuse", async () => {
    setClipboard(undefined);
    setExecCommand(() => false);

    const { getByTestId } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    fireEvent.click(getByTestId("test-data-copy"));

    await waitFor(() => expect(getByTestId("test-data-copy").textContent).toContain("Copy failed"));
    expect(getByTestId("test-data-copy").textContent).not.toContain("Copied");
  });

  // ── Regenerate button ───────────────────────────────────────────────────────

  test("regenerate button re-generates data", () => {
    const { queryByText, container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const before = container.querySelector("pre")?.textContent || "";
    fireEvent.click(queryByText("Regenerate")!);
    const after = container.querySelector("pre")?.textContent || "";
    // Both should contain INSERT INTO (still valid SQL)
    expect(before).toContain("INSERT INTO employees");
    expect(after).toContain("INSERT INTO employees");
  });

  // ── Column mapping preview display ──────────────────────────────────────────

  test("shows column mapping preview for each column", () => {
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const text = container.textContent || "";
    expect(text).toContain("id: autoIncrement");
    expect(text).toContain("email: email");
    expect(text).toContain("name: fullName");
    expect(text).toContain("salary: price");
  });

  test("picks a generator from the type FAMILY, not the declaration (#1033)", () => {
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["lentest"]}
        tableSchema={declaredTypeSchema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const text = container.textContent || "";
    // `int unsigned` IS an integer and `enum('int','text')` is not, and the declaration alone
    // cannot say so.
    expect(text).toContain("qty: integer");
    expect(text).toContain("flavour: text");
  });

  // ── Row count 25 generates 25 rows ─────────────────────────────────────────

  test("selecting row count 25 generates 25 value rows", () => {
    const onExecuteQuery = mock((q: string) => {
      void q;
    });
    const { queryByText } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    fireEvent.click(queryByText("25")!);
    fireEvent.click(queryByText("Execute")!);
    const sql = onExecuteQuery.mock.calls[0][0] as string;
    // Count the number of value tuples (each starts with '(')
    const tuples = sql.split("\n").filter((line) => line.trim().startsWith("("));
    expect(tuples.length).toBe(25);
  });

  // ── Close button calls onClose ──────────────────────────────────────────────

  test("close button (X) calls onClose", () => {
    const onClose = mock(() => {});
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    // The X close button is the first button in the header
    const closeBtn = container.querySelector("button");
    expect(closeBtn).not.toBeNull();
    // Find the button that contains the X icon — it's the one right after header text
    const allButtons = container.querySelectorAll("button");
    const xButton = Array.from(allButtons).find((btn) => {
      const svg = btn.querySelector("svg");
      return svg && !btn.textContent?.trim();
    });
    expect(xButton).not.toBeNull();
    fireEvent.click(xButton!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // ── Column/row count in footer ──────────────────────────────────────────────

  test("footer shows correct column and row count", () => {
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const text = container.textContent || "";
    // 4 columns total, 1 is autoIncrement (id), so 3 columns shown
    expect(text).toContain("3 columns");
    expect(text).toContain("10 rows");
  });

  // ── Numeric types not quoted in SQL ─────────────────────────────────────────

  test("numeric types are not quoted in SQL output", () => {
    const numericSchema: DetailedObject = {
      name: "metrics",
      kind: "table",
      path: ["metrics"],
      indexes: [],
      columns: [
        { name: "score", type: "INTEGER", nullable: false, isPrimary: false },
        { name: "rate", type: "DECIMAL(5,2)", nullable: false, isPrimary: false },
      ],
    };
    const onExecuteQuery = mock((q: string) => {
      void q;
    });
    const { queryByText } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["metrics"]}
        tableSchema={numericSchema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    fireEvent.click(queryByText("Execute")!);
    const sql = onExecuteQuery.mock.calls[0][0] as string;
    // Extract the first value tuple
    const firstRow = sql.split("\n").find((line) => line.trim().startsWith("("));
    expect(firstRow).toBeDefined();
    // Numeric values should appear as bare numbers (no surrounding quotes)
    const values = firstRow!
      .trim()
      .replace(/^\(/, "")
      .replace(/\);?$/, "")
      .split(",")
      .map((v) => v.trim());
    for (const v of values) {
      expect(v).not.toMatch(/^'/);
      expect(v).not.toMatch(/'$/);
    }
  });

  // ── String types quoted in SQL ──────────────────────────────────────────────

  test("string types are quoted with single quotes in SQL output", () => {
    const stringSchema: DetailedObject = {
      name: "people",
      kind: "table",
      path: ["people"],
      indexes: [],
      columns: [
        { name: "name", type: "VARCHAR(100)", nullable: false, isPrimary: false },
        { name: "email", type: "TEXT", nullable: false, isPrimary: false },
      ],
    };
    const onExecuteQuery = mock((q: string) => {
      void q;
    });
    const { queryByText } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["people"]}
        tableSchema={stringSchema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    fireEvent.click(queryByText("Execute")!);
    const sql = onExecuteQuery.mock.calls[0][0] as string;
    // Extract the first value tuple, strip surrounding parens/comma/semicolon
    const firstRow = sql.split("\n").find((line) => line.trim().startsWith("("));
    expect(firstRow).toBeDefined();
    const inner = firstRow!
      .trim()
      .replace(/^\(/, "")
      .replace(/\)[,;]?\s*$/, "");
    // Split by ', ' outside quotes — here both values are simple quoted strings
    const values = inner.split(/, (?=')/);
    for (const v of values) {
      expect(v).toMatch(/^'/);
      expect(v).toMatch(/'$/);
    }
  });

  // ── Name-based fake generators: address/city/country/zip/state/company/ ───
  // ── subject/description/color/ip ────────────────────────────────────────────

  test("maps location and content columns to their fake generators", () => {
    const richSchema: DetailedObject = {
      name: "profiles",
      kind: "table",
      path: ["shop", "profiles"],
      indexes: [],
      columns: [
        { name: "shipping_address", type: "VARCHAR(255)", nullable: true, isPrimary: false },
        { name: "city", type: "VARCHAR(100)", nullable: true, isPrimary: false },
        { name: "country", type: "VARCHAR(100)", nullable: true, isPrimary: false },
        { name: "zip_code", type: "VARCHAR(20)", nullable: true, isPrimary: false },
        { name: "state", type: "VARCHAR(50)", nullable: true, isPrimary: false },
        { name: "company_name", type: "VARCHAR(255)", nullable: true, isPrimary: false },
        { name: "subject", type: "VARCHAR(255)", nullable: true, isPrimary: false },
        { name: "description", type: "TEXT", nullable: true, isPrimary: false },
        { name: "color", type: "VARCHAR(7)", nullable: true, isPrimary: false },
        { name: "ip", type: "VARCHAR(45)", nullable: true, isPrimary: false },
      ],
    };
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={richSchema.path}
        tableSchema={richSchema}
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
    for (const chip of [
      "shipping_address: address",
      "city: city",
      "country: country",
      "zip_code: zipCode",
      "state: state",
      "company_name: company",
      "subject: sentence",
      "description: paragraph",
      "color: color",
      "ip: ip",
    ]) {
      expect(container.textContent).toContain(chip);
    }
  });

  // ── Type-based fake generators: date/timestamp/uuid/json + default fallback ─

  test("maps date, timestamp, uuid, json, and unmatched columns to their fake generators", () => {
    const typedSchema: DetailedObject = {
      name: "events",
      kind: "table",
      path: ["shop", "events"],
      indexes: [],
      columns: [
        { name: "birth_date", type: "DATE", nullable: true, isPrimary: false },
        { name: "updated_at", type: "TIMESTAMP", nullable: true, isPrimary: false },
        { name: "record_uuid", type: "UUID", nullable: true, isPrimary: false },
        { name: "metadata", type: "JSON", nullable: true, isPrimary: false },
        { name: "misc_value", type: "CHAR(1)", nullable: true, isPrimary: false },
      ],
    };
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={typedSchema.path}
        tableSchema={typedSchema}
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
    for (const chip of [
      "birth_date: date",
      "updated_at: datetime",
      "record_uuid: uuid",
      "metadata: json",
      "misc_value: text",
    ]) {
      expect(container.textContent).toContain(chip);
    }
  });

  // ── The address the statement names (#789, Task 35) ────────────────────────
  //
  // This modal's product is a statement it can RUN. `INSERT INTO customers` is not a
  // statement about the object that was clicked wherever two containers hold that label -
  // measured live on SQL Server, which holds `libredb_objects.app.customers` and
  // `shop.dbo.customers` - so it wrote rows into whichever one the connection defaulted to. Read here on PostgreSQL's
  // record, since the statement's address is Studio's own.

  const customers: DetailedObject = {
    name: "customers",
    kind: "table",
    path: ["shop", "dbo", "customers"],
    indexes: [],
    columns: [{ name: "email", type: "VARCHAR(255)", nullable: false, isPrimary: false }],
  };

  test("names the object's whole address, not its label", () => {
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["shop", "dbo", "customers"]}
        tableSchema={customers}
        databaseType="postgres"
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const text = container.textContent || "";
    expect(text).toContain("INSERT INTO shop.dbo.customers (");
    expect(text).not.toContain("INSERT INTO customers (");
  });

  test("quotes per segment, so a name containing a dot cannot become a qualifier", () => {
    const dotted: DetailedObject = { ...customers, name: "a.b", path: ["demo", "a.b"] };
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["demo", "a.b"]}
        tableSchema={dotted}
        databaseType="postgres"
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(container.textContent || "").toContain('INSERT INTO demo."a.b" (');
  });

  test("with no declaration yet, the address is still qualified rather than bare", () => {
    // `provider-meta` has not answered. The dotted spelling is what `useTabManager` writes
    // in the same position: a qualified address is valid wherever the bare label is, and the
    // bare label is the one reading that can address another container's table.
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["shop", "dbo", "customers"]}
        tableSchema={customers}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const text = container.textContent || "";
    expect(text).toContain("INSERT INTO shop.dbo.customers (");
    expect(text).not.toContain("INSERT INTO customers (");
  });
});

/**
 * A deterministic `Math.random` and clock, so a generated statement can be compared byte for byte.
 * A small linear congruential generator rather than a short cycle, so no two rows repeat.
 */
function withDeterministicRandom<T>(run: () => T): T {
  let seed = 1468;
  const random = spyOn(Math, "random").mockImplementation(() => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  });
  const now = spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 9, 6, 12, 0, 0));
  try {
    return run();
  } finally {
    random.mockRestore();
    now.mockRestore();
  }
}

/** Renders the dialog and returns the statement Execute hands over. */
function executed(
  tableSchema: DetailedObject,
  capabilities: ProviderCapabilities | undefined,
  databaseType = "postgres",
): string {
  const onExecuteQuery = mock((query: string) => {
    void query;
  });
  const { queryByText } = render(
    <TestDataGenerator
      isOpen
      onClose={mock(() => {})}
      tablePath={tableSchema.path}
      tableSchema={tableSchema}
      databaseType={databaseType}
      capabilities={capabilities}
      onExecuteQuery={onExecuteQuery}
    />,
  );
  fireEvent.click(queryByText("Execute")!);
  return onExecuteQuery.mock.calls[0][0] as string;
}

describe("TestDataGenerator value typing (#1468)", () => {
  afterEach(() => {
    cleanup();
  });

  /**
   * Every SQL column the JSON arm's rules could have reached, dotted names included: in SQL a dot is
   * part of a quoted column name and never a document path, so `address.zip` keeps the `address`
   * generator it always had. The expected text was captured from the generator before #1468 changed
   * the JSON arm, so any change to the SQL arm's output fails here.
   */
  const sqlEverything: DetailedObject = {
    name: "everything",
    kind: "table",
    path: ["public", "everything"],
    indexes: [],
    columns: [
      { name: "id", type: "SERIAL", nullable: false, isPrimary: true },
      { name: "address.zip", type: "VARCHAR(20)", nullable: true, isPrimary: false },
      { name: "geo.lat", type: "DOUBLE PRECISION", nullable: true, isPrimary: false },
      { name: "email", type: "VARCHAR(255)", nullable: false, isPrimary: false },
      { name: "city", type: "TEXT", nullable: true, isPrimary: false },
      { name: "active", type: "BOOLEAN", nullable: true, isPrimary: false },
      { name: "qty", type: "INTEGER", nullable: true, isPrimary: false },
      { name: "price", type: "NUMERIC(10,2)", nullable: true, isPrimary: false },
      { name: "born", type: "DATE", nullable: true, isPrimary: false },
      { name: "created_at", type: "TIMESTAMP", nullable: true, isPrimary: false },
      { name: "ref", type: "UUID", nullable: true, isPrimary: false },
      { name: "tags", type: "TEXT", nullable: true, isPrimary: false },
      { name: "meta", type: "JSONB", nullable: true, isPrimary: false },
    ],
  };

  test("the SQL arm's statement is byte for byte what it was before the JSON arm was typed", () => {
    const statement = withDeterministicRandom(() => executed(sqlEverything, postgresCaps));
    expect(statement).toBe(SQL_EVERYTHING_BEFORE_1468);
  });

  test("a dotted SQL column keeps the generator its whole name picks", () => {
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={sqlEverything.path}
        tableSchema={sqlEverything}
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(container.textContent).toContain("address.zip: address");
  });
});

describe("TestDataGenerator name rules for people, pictures and secrets", () => {
  afterEach(() => {
    cleanup();
  });

  const profile: DetailedObject = {
    name: "people",
    kind: "table",
    path: ["public", "people"],
    indexes: [],
    columns: [
      { name: "surname", type: "VARCHAR(100)", nullable: true, isPrimary: false },
      { name: "avatar", type: "TEXT", nullable: true, isPrimary: false },
      { name: "password_hash", type: "VARCHAR(64)", nullable: true, isPrimary: false },
    ],
  };

  test("a surname, an avatar and a password hash column each get their own generator", () => {
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={profile.path}
        tableSchema={profile}
        databaseType="postgres"
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const text = container.textContent || "";
    expect(text).toContain("surname: lastName");
    expect(text).toContain("avatar: imageUrl");
    expect(text).toContain("password_hash: hash");
  });

  test("their generated values are a family name, a picture URL and a hex digest", () => {
    const statement = executed(profile, postgresCaps);
    const firstRow = statement.split("\n")[2];
    expect(firstRow).toMatch(/^ {2}\('[A-Z][a-z]+', 'https:\/\/picsum\.photos\/200\?id=\d+', '[0-9a-f]+'\),$/);
  });
});

const SQL_EVERYTHING_BEFORE_1468 = [
  'INSERT INTO public.everything ("address.zip", "geo.lat", email, city, active, qty, price, born, created_at, ref, tags, meta)',
  "VALUES",
  "  ('100 Oak St', 877.24, 'user1@example.com', 'London', true, 7897, 271.39, '2026-04-18', '2025-12-17 16:51:09', 'c8f14acf-8414-4c79-a317-7c5479e9d9f7', 'Sample text', '{}'),",
  "  ('200 Maple St', 186.30, 'user2@example.com', 'Chicago', true, 9269, 968.47, '2025-11-11', '2026-08-25 04:26:46', '6a56b0f2-84dc-4c73-806d-1ff3ffa79cd1', 'Test data', '{}'),",
  "  ('300 Elm St', 815.66, 'user3@example.com', 'Tokyo', false, 2207, 166.56, '2026-07-14', '2026-05-12 08:35:11', '4c20d6f5-0601-4aab-9eae-8117f063d979', 'Sample text', '{}'),",
  "  ('400 Oak St', 112.23, 'user4@example.com', 'London', true, 4658, 944.72, '2026-05-29', '2026-03-22 06:19:26', '110a9192-4f10-4ebd-a7e2-e55f0514120a', 'Test data', '{}'),",
  "  ('500 Maple St', 385.34, 'user5@example.com', 'Los Angeles', false, 7661, 62.15, '2026-04-21', '2026-04-13 00:05:38', 'b63dd27d-a3ef-4143-a4ae-53a97afc5b80', 'Example value', '{}'),",
  "  ('600 Main St', 317.50, 'user6@example.com', 'London', true, 6378, 431.86, '2026-06-30', '2026-07-22 04:39:24', '7ec9df1a-3f31-4376-9359-32493e9e15d4', 'Example value', '{}'),",
  "  ('700 Oak St', 315.43, 'user7@example.com', 'Sydney', true, 3984, 206.11, '2026-01-27', '2026-03-26 10:55:41', '2122e045-40c7-4d68-8b64-8485ab416e45', 'Sample text', '{}'),",
  "  ('800 Elm St', 604.01, 'user8@example.com', 'London', false, 2995, 621.84, '2026-04-01', '2026-03-26 10:05:48', '5435446f-5577-4f4c-8b2a-09e2aeb103ce', 'Test data', '{}'),",
  "  ('900 Pine St', 670.53, 'user9@example.com', 'Sydney', true, 293, 387.18, '2026-02-15', '2026-06-05 07:36:01', '2f0f31ca-24f8-467d-86b4-7bb10a7b6274', 'Test data', '{}'),",
  "  ('1000 Elm St', 800.76, 'user10@example.com', 'Berlin', false, 9696, 390.98, '2026-07-05', '2026-08-14 05:52:04', 'be2fe558-2ff0-4123-9174-763827c9f36e', 'Test data', '{}');",
].join("\n");

describe("TestDataGenerator foreign keys and unique columns (#1400)", () => {
  afterEach(() => {
    cleanup();
  });

  const column = (name: string, type: string, extra: Partial<DetailedObject["columns"][number]> = {}) => ({
    name,
    type,
    nullable: true,
    isPrimary: false,
    ...extra,
  });

  const employees: DetailedObject = {
    name: "emp",
    kind: "table",
    path: ["app", "emp"],
    indexes: [],
    columns: [
      column("id", "serial", { nullable: false, isPrimary: true }),
      column("name", "varchar(100)"),
      column("dept_id", "int"),
      column("manager", "int"),
    ],
    foreignKeys: [
      { columnName: "dept_id", referencedTable: "dept", referencedColumn: "id" },
      { columnName: "manager", referencedTable: "emp", referencedColumn: "id" },
    ],
  };

  function renderGenerator(tableSchema: DetailedObject) {
    return render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={tableSchema.path}
        tableSchema={tableSchema}
        databaseType="postgres"
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
  }

  test("a foreign key column is left out of the INSERT, whatever its name", () => {
    const statement = executed(employees, postgresCaps);
    expect(statement).toContain("(name)");
    expect(statement).not.toContain("dept_id");
    expect(statement).not.toContain("manager");
  });

  test("a foreign key column is labelled as one, not as auto-increment, and the dialog says why", () => {
    const { container } = renderGenerator(employees);
    const text = container.textContent || "";
    expect(text).toContain("dept_id: foreignKey");
    expect(text).toContain("manager: foreignKey");
    expect(text).not.toContain("dept_id: autoIncrement");
    expect(text).toContain("Foreign key columns are left out of the INSERT (dept_id, manager)");
    expect(text).toContain("1 columns");
    const struck = Array.from(container.querySelectorAll("span.line-through")).map((s) => s.textContent);
    expect(struck).toContain("dept_id: foreignKey");
  });

  test("a table with no foreign keys shows no foreign key note", () => {
    const { container } = renderGenerator({ ...employees, foreignKeys: undefined });
    expect(container.textContent).not.toContain("Foreign key columns are left out");
  });

  const accounts: DetailedObject = {
    name: "accounts",
    kind: "table",
    path: ["app", "accounts"],
    indexes: [
      { name: "accounts_email_key", columns: ["email"], unique: true },
      { name: "accounts_nick_idx", columns: ["nick"], unique: false },
      { name: "accounts_pair_key", columns: ["handle", "age"], unique: true },
    ],
    columns: [
      column("code", "varchar(20)", { nullable: false, isPrimary: true }),
      column("email", "varchar(255)"),
      column("handle", "varchar(40)", { baseType: "varchar" }),
      column("age", "int"),
      column("nick", "varchar(40)"),
      column("website", "varchar(255)"),
    ],
  };

  const emailsOf = (statement: string): string[] => statement.match(/'user\d+(?:\.[0-9a-f]{6})?@example\.com'/g) ?? [];

  test("emails of a UNIQUE column are distinct within a run and across runs", () => {
    const first = emailsOf(executed(accounts, postgresCaps));
    cleanup();
    const second = emailsOf(executed(accounts, postgresCaps));
    expect(first).toHaveLength(10);
    for (const email of first) expect(email).toMatch(/^'user\d+\.[0-9a-f]{6}@example\.com'$/);
    expect(new Set(first).size).toBe(10);
    expect(first.filter((email) => second.includes(email))).toEqual([]);
  });

  test("Regenerate gives the UNIQUE column new values", () => {
    const { container, getByTitle } = renderGenerator(accounts);
    const before = emailsOf(container.textContent || "");
    fireEvent.click(getByTitle("Regenerate random data"));
    const after = emailsOf(container.textContent || "");
    expect(after).toHaveLength(10);
    expect(after.filter((email) => before.includes(email))).toEqual([]);
  });

  test("free-text values of unique and primary key columns carry a per-run, per-row suffix", () => {
    const statement = withDeterministicRandom(() => executed(accounts, postgresCaps));
    const suffixed = statement.match(/'[^']*-[0-9a-f]{6}-\d+'/g) ?? [];
    // `code` is the primary key and `handle` sits in a unique index: 10 rows each. `website` and
    // `nick` are in no unique index, so they stay what they were.
    expect(suffixed).toHaveLength(20);
    expect(statement).toContain("'https://example.com/page/1'");
    expect(statement).not.toContain("page/1-");
  });

  test("a numeric column of a unique index is not given a text suffix", () => {
    const statement = executed(accounts, postgresCaps);
    expect(statement).not.toMatch(/\d-[0-9a-f]{6}-\d/);
    expect(statement).toMatch(/', \d{2}, '/);
  });

  test("a table whose index list could not be read still writes rows, suffixing only its primary key", () => {
    const unreadable: DetailedObject = {
      ...accounts,
      indexes: { unavailable: "The user lacks the grant to read system tables." },
      columns: [column("code", "varchar(20)", { nullable: false, isPrimary: true }), column("email", "varchar(255)")],
    };
    const statement = executed(unreadable, postgresCaps);
    expect(statement).toMatch(/^INSERT INTO app\.accounts \(code, email\)/);
    expect(statement.match(/'[^']*-[0-9a-f]{6}-\d+'/g) ?? []).toHaveLength(10);
    expect(statement).toContain("'user1@example.com'");
  });

  test("a column in no unique index keeps the plain email", () => {
    const plain: DetailedObject = { ...accounts, indexes: [] };
    const statement = executed({ ...plain, columns: [column("email", "varchar(255)")] }, postgresCaps);
    expect(statement).toContain("'user1@example.com'");
    expect(statement).toContain("'user10@example.com'");
  });

  test("short pick-list values of a UNIQUE column are distinct within one run", () => {
    // Every pick lands on the first entry, the worst case for a short list: without a suffix all
    // ten rows would carry the same city, country, status and paragraph.
    const random = spyOn(Math, "random").mockReturnValue(0);
    try {
      const places: DetailedObject = {
        name: "places",
        kind: "table",
        path: ["app", "places"],
        indexes: [
          { name: "places_city_key", columns: ["city"], unique: true },
          { name: "places_country_key", columns: ["country"], unique: true },
          { name: "places_status_key", columns: ["status"], unique: true },
          { name: "places_description_key", columns: ["description"], unique: true },
        ],
        columns: [
          column("city", "varchar(50)"),
          column("country", "varchar(50)"),
          column("status", "varchar(20)"),
          column("description", "text", { baseType: "text" }),
        ],
      };
      const rows = executed(places, postgresCaps)
        .split("\n")
        .filter((line) => line.startsWith("  ("));
      expect(rows).toHaveLength(10);
      for (let position = 0; position < 4; position++) {
        const values = rows.map((row) => row.match(/'[^']*'/g)![position]);
        expect(new Set(values).size).toBe(10);
      }
    } finally {
      random.mockRestore();
    }
  });

  /**
   * Math.random answers every value twice in a row, so each row's first draw repeats the row
   * before it: a generator that does not look at what the column already holds writes duplicates.
   */
  function pairedRandom() {
    let calls = 0;
    return spyOn(Math, "random").mockImplementation(() => Math.floor(calls++ / 2) / 100);
  }

  test("a numeric UNIQUE column is distinct within one run even where the draws repeat", () => {
    const random = pairedRandom();
    try {
      const stock: DetailedObject = {
        name: "stock",
        kind: "table",
        path: ["app", "stock"],
        indexes: [{ name: "stock_qty_key", columns: ["qty"], unique: true }],
        columns: [column("qty", "int")],
      };
      const quantities = executed(stock, postgresCaps)
        .split("\n")
        .filter((line) => line.startsWith("  ("))
        .map((line) => line.replace(/[,;]$/, ""));
      expect(quantities).toHaveLength(10);
      expect(new Set(quantities).size).toBe(10);
    } finally {
      random.mockRestore();
    }
  });

  test("a UNIQUE column whose generator has only two values gives up after a few draws instead of looping", () => {
    const flags: DetailedObject = {
      name: "flags",
      kind: "table",
      path: ["app", "flags"],
      indexes: [{ name: "flags_active_key", columns: ["active"], unique: true }],
      columns: [column("active", "boolean")],
    };
    const rows = executed(flags, postgresCaps)
      .split("\n")
      .filter((line) => line.startsWith("  ("))
      .map((line) => line.replace(/[,;]$/, ""));
    expect(rows).toHaveLength(10);
    expect(new Set(rows).size).toBeLessThanOrEqual(2);
  });
});

// A date and a timestamp are written as the engine's SQL writing states a temporal literal: an engine reading quoted ISO
// text the same way under every session setting states none and writes the quoted text; Oracle (#1400) and SQL Server
// state the literal that reads it under none of the session's formats.
describe("TestDataGenerator temporal literals", () => {
  afterEach(() => {
    cleanup();
  });

  const events: DetailedObject = {
    name: "events",
    kind: "table",
    path: ["APP", "EVENTS"],
    indexes: [],
    columns: [
      { name: "on_day", type: "date", nullable: true, isPrimary: false },
      { name: "at", type: "timestamp", nullable: true, isPrimary: false },
    ],
  };

  test("an engine stating no temporal literal writes a date and a timestamp as quoted text", () => {
    const statement = executed(events, postgresCaps);
    expect(statement).not.toContain("TO_DATE");
    expect(statement).not.toContain("TO_TIMESTAMP");
    expect(statement.match(/\('\d{4}-\d{2}-\d{2}', '\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}'\)/g)).toHaveLength(10);
  });

  test("Oracle's Generate Test Data writes a date through TO_DATE and a timestamp through TO_TIMESTAMP", () => {
    const statement = executed(events, publishedEngine("oracle").capabilities, "oracle");
    // ORACLE_TEMPORAL_LITERAL's output at 06446c4c0, so the session's NLS_DATE_FORMAT reads nothing.
    expect(
      statement.match(
        /\(TO_DATE\('\d{4}-\d{2}-\d{2}', 'YYYY-MM-DD'\), TO_TIMESTAMP\('\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}', 'YYYY-MM-DD HH24:MI:SS'\)\)/g,
      ),
    ).toHaveLength(10);
  });

  test("SQL Server's Generate Test Data writes a timestamp through CONVERT style 120, and a date as quoted ISO text", () => {
    const statement = executed(events, publishedEngine("mssql").capabilities, "mssql");
    // Style 120 reads yyyy-mm-dd hh:mi:ss under every SET LANGUAGE and SET DATEFORMAT, which quoted text read into a
    // datetime or smalldatetime does not; a date column reads quoted yyyy-mm-dd the same way under every setting.
    expect(
      statement.match(/\(N?'\d{4}-\d{2}-\d{2}', CONVERT\(DATETIME2, N?'\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}', 120\)\)/g),
    ).toHaveLength(10);
  });
});

// A host hands this published dialog the connection's type as a plain string (FND-1, Q2). A value that is not a type
// id, the empty string and null included, is refused by name in place of the statement, so nothing is written under
// another engine's rules or the SQL defaults and nothing can be copied or run. An omitted databaseType beside
// capabilities is refused the same way; with neither, the dialog writes as with no connection, as before.
describe("TestDataGenerator and a databaseType outside the union (FND-1)", () => {
  afterEach(() => {
    cleanup();
  });

  function renderWithType(
    databaseType: unknown,
    overrides: { capabilities?: ProviderCapabilities; isOpen?: boolean } = {},
  ) {
    const onClose = mock(() => {});
    const onExecuteQuery = mock(() => {});
    const view = (type: unknown) => (
      <TestDataGenerator
        isOpen={overrides.isOpen ?? true}
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        databaseType={type as string}
        capabilities={overrides.capabilities ?? postgresCaps}
        onExecuteQuery={onExecuteQuery}
      />
    );
    const rendered = render(view(databaseType));
    return { ...rendered, onClose, onExecuteQuery, rerenderWithType: (type: unknown) => rendered.rerender(view(type)) };
  }

  test.each(OUTSIDE_THE_UNION)(
    "draws the refusal for %s in place of the statement, with no Copy and no Execute",
    (_label, value) => {
      const { getByTestId, queryByTestId, queryByText, container } = renderWithType(value);
      expect(getByTestId("test-data-refusal").textContent).toBe(`This connection: ${refusalOf(value).message}`);
      expect(container.textContent).not.toContain("INSERT");
      expect(queryByTestId("test-data-copy")).toBeNull();
      expect(queryByText("Execute")).toBeNull();
    },
  );

  test("a JSON language is refused the same way, before its writing row is read", () => {
    const { getByTestId, container } = renderWithType("acmefoo", { capabilities: capsOf({ queryLanguage: "json" }) });
    expect(getByTestId("test-data-refusal").textContent).toBe(`This connection: ${refusalOf("acmefoo").message}`);
    expect(container.textContent).not.toContain("insertMany");
  });

  test("Close still closes it, and nothing is run", () => {
    const { getByLabelText, onClose, onExecuteQuery } = renderWithType("constructor");
    fireEvent.click(getByLabelText("Close"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onExecuteQuery).not.toHaveBeenCalled();
  });

  test("closed, handed such a value, it renders nothing and does not throw", () => {
    const { container } = renderWithType("__proto__", { isOpen: false });
    expect(container.textContent).toBe("");
  });

  test("a host that swaps the type for one outside the union while it is open withdraws the statement", () => {
    const { container, getByTestId, queryByTestId, rerenderWithType } = renderWithType("postgres");
    expect(container.textContent).toContain("INSERT INTO");
    rerenderWithType("acmefoo");
    expect(container.textContent).not.toContain("INSERT");
    expect(getByTestId("test-data-refusal").textContent).toBe(`This connection: ${refusalOf("acmefoo").message}`);
    expect(queryByTestId("test-data-copy")).toBeNull();
  });

  test("a type id writes its statement as before", () => {
    const { container, queryByTestId, getByText } = renderWithType("postgres");
    expect(container.textContent).toContain("INSERT INTO employees (email, name, salary)");
    expect(queryByTestId("test-data-refusal")).toBeNull();
    expect(queryByTestId("test-data-copy")).not.toBeNull();
    expect(getByText("Execute")).not.toBeNull();
  });

  test("an omitted databaseType beside capabilities is refused by name, since the call needs the connection's type", () => {
    const { container, getByTestId, queryByTestId } = renderWithType(undefined);
    expect(getByTestId("test-data-refusal").textContent).toBe(`This connection: ${UNTYPED_CAPABILITIES_SENTENCE}`);
    expect(container.textContent).not.toContain("INSERT");
    expect(queryByTestId("test-data-copy")).toBeNull();
  });

  test("with neither a databaseType nor capabilities the statement is written as with no connection, as before", () => {
    const { container, queryByTestId } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(container.textContent).toContain("INSERT INTO employees");
    expect(queryByTestId("test-data-refusal")).toBeNull();
    expect(queryByTestId("test-data-copy")).not.toBeNull();
  });

  test("the published TestDataGenerator renders inside the catalog the library serves", () => {
    // Rendered alone, as a host renders it: no catalog value above it, so it reads the library's catalog it carries.
    const published = (databaseType: string) => (
      <PublishedTestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        databaseType={databaseType}
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />
    );
    const served = renderBare(published("postgres"));
    expect(served.container.textContent).toContain("INSERT INTO employees (email, name, salary)");
    expect(served.queryByTestId("test-data-refusal")).toBeNull();
    cleanup();

    const unknown = renderBare(published("acmefoo"));
    expect(unknown.getByTestId("test-data-refusal").textContent).toBe(
      `This connection: ${refusalOf("acmefoo").message}`,
    );
    expect(unknown.container.textContent).not.toContain("INSERT");
  });

  test("an engine only refused packages name is refused as unavailable", () => {
    const { client } = plantedClientCatalog([], ["acmetestgone"]);
    const { container, getByTestId, queryByTestId } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        databaseType="acmetestgone"
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
      { catalog: client },
    );
    expect(getByTestId("test-data-refusal").textContent).toBe(
      `This connection: ${unavailableTypeSentence("acmetestgone", [PLANTED_REFUSAL_CODE])}`,
    );
    expect(container.textContent).not.toContain("INSERT");
    expect(queryByTestId("test-data-copy")).toBeNull();
  });
});

/**
 * Generate Test Data on an engine whose provider package writes the request (its dialect row names
 * `requestFunctions.insert`): the dialog asks the shell's writer for the whole request with the object's path, its
 * columns as names and types, and the scope `{ rows, unique }`, asks again on a row count change and on Regenerate, and
 * shows the answer as written. MongoDB is such an engine; the planted SQL engine below shows the path is keyed on the
 * function the row names and never on the query language.
 */
describe("TestDataGenerator on an engine whose package writes the request", () => {
  afterEach(() => {
    cleanup();
  });

  const column = (name: string, type: string, extra: Partial<DetailedObject["columns"][number]> = {}) => ({
    name,
    type,
    nullable: true,
    isPrimary: false,
    ...extra,
  });

  const users: DetailedObject = {
    name: "users",
    kind: "collection",
    path: ["shop", "users"],
    indexes: [{ name: "email_1", columns: ["email"], unique: true }],
    columns: [
      column("_id", "objectId", { isPrimary: true }),
      column("address.city", "string"),
      column("email", "string"),
    ],
  };

  type Asked = [
    readonly string[],
    readonly { name: string; type: string }[],
    { readonly rows: number; readonly unique: readonly string[] },
  ];

  /** A writer that records each ask and answers a request naming the ask's row count and a marker. */
  function recordingWriter(marker: string) {
    const asked: Asked[] = [];
    const writer = (...args: Asked) => {
      asked.push(args);
      return Promise.resolve(`request ${marker} for ${args[2].rows} rows, ask ${asked.length}`);
    };
    return { asked, writer };
  }

  test("asks the writer for the whole request with the path, the columns and the scope, and shows the answer as written", async () => {
    const marker = randomUUID();
    const { asked, writer } = recordingWriter(marker);
    const onExecuteQuery = mock((query: string) => {
      void query;
    });
    const { findByText, container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={users.path}
        tableSchema={users}
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={writer}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await findByText(`request ${marker} for 10 rows, ask 1`);
    expect(asked).toEqual([
      [
        ["shop", "users"],
        [
          { name: "_id", type: "objectId" },
          { name: "address.city", type: "string" },
          { name: "email", type: "string" },
        ],
        { rows: 10, unique: ["_id", "email"] },
      ],
    ]);
    // The columns panel names each column and its type: the package picks each value, so no generator is drawn.
    expect(container.textContent).toContain("address.city: string");
    expect(container.textContent).not.toContain("INSERT");
    fireEvent.click(await findByText("Execute"));
    expect(onExecuteQuery.mock.calls[0]?.[0]).toBe(`request ${marker} for 10 rows, ask 1`);
  });

  test("where the engine could not read the object's indexes, asks with the primary key alone as unique", async () => {
    const marker = randomUUID();
    const { asked, writer } = recordingWriter(marker);
    const unread: DetailedObject = { ...users, indexes: { unavailable: "The user lacks the grant to read indexes." } };
    const { findByText } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={unread.path}
        tableSchema={unread}
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={writer}
        onExecuteQuery={mock(() => {})}
      />,
    );
    await findByText(`request ${marker} for 10 rows, ask 1`);
    expect(asked.map(([, , scope]) => scope)).toEqual([{ rows: 10, unique: ["_id"] }]);
  });

  test("asks again on a row count change and on Regenerate", async () => {
    const marker = randomUUID();
    const { asked, writer } = recordingWriter(marker);
    const { findByText, getByText, getByTitle } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={users.path}
        tableSchema={users}
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={writer}
        onExecuteQuery={mock(() => {})}
      />,
    );
    await findByText(`request ${marker} for 10 rows, ask 1`);
    fireEvent.click(getByText("25"));
    await findByText(`request ${marker} for 25 rows, ask 2`);
    fireEvent.click(getByTitle("Regenerate random data"));
    await findByText(`request ${marker} for 25 rows, ask 3`);
    expect(asked.map(([, , scope]) => scope.rows)).toEqual([10, 25, 25]);
  });

  test("an equal path in a new array asks nothing again, and another object's path does", async () => {
    const marker = randomUUID();
    const { asked, writer } = recordingWriter(marker);
    const view = (tablePath: readonly string[]) => (
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={tablePath}
        tableSchema={users}
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={writer}
        onExecuteQuery={mock(() => {})}
      />
    );
    const { findByText, queryByText, rerender } = render(view(["shop", "users"]));
    await findByText(`request ${marker} for 10 rows, ask 1`);

    rerender(view(["shop", "users"]));
    expect(queryByText(`request ${marker} for 10 rows, ask 1`)).not.toBeNull();
    expect(asked).toHaveLength(1);

    rerender(view(["archive", "users"]));
    await findByText(`request ${marker} for 10 rows, ask 2`);
    expect(asked.map(([path]) => path)).toEqual([
      ["shop", "users"],
      ["archive", "users"],
    ]);
  });

  test("offers neither Copy nor Execute while the request is asked for", () => {
    const { queryByText, queryByTestId } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={users.path}
        tableSchema={users}
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={() => new Promise<string>(() => {})}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(queryByText("Execute")).toBeNull();
    expect(queryByTestId("test-data-copy")).toBeNull();
  });

  test("an answer for an earlier ask is never shown: Copy and Execute wait for the answer to the current ask", async () => {
    const marker = randomUUID();
    const pending: { rows: number; resolve: (text: string) => void }[] = [];
    const writer = (...[, , scope]: Asked) =>
      new Promise<string>((resolve) => {
        pending.push({ rows: scope.rows, resolve });
      });
    const { getByText, queryByText, queryByTestId, findByText, container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={users.path}
        tableSchema={users}
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={writer}
        onExecuteQuery={mock(() => {})}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(1));
    fireEvent.click(getByText("25"));
    fireEvent.click(getByText("50"));
    await waitFor(() => expect(pending.map(({ rows }) => rows)).toEqual([10, 25, 50]));

    // The first ask answers after the row count changed: its text is not the current request.
    pending[0]?.resolve(`request ${marker} for 10 rows`);
    await new Promise((settle) => setTimeout(settle, 0));
    expect(container.textContent).not.toContain(`request ${marker} for 10 rows`);
    expect(queryByText("Execute")).toBeNull();
    expect(queryByTestId("test-data-copy")).toBeNull();

    // The current ask answers, then the one before it: the later arrival does not replace the current answer.
    pending[2]?.resolve(`request ${marker} for 50 rows`);
    await findByText(`request ${marker} for 50 rows`);
    pending[1]?.resolve(`request ${marker} for 25 rows`);
    await new Promise((settle) => setTimeout(settle, 0));
    expect(container.textContent).toContain(`request ${marker} for 50 rows`);
    expect(container.textContent).not.toContain(`request ${marker} for 25 rows`);
    expect(queryByText("Execute")).not.toBeNull();

    // An answered ask is not the request once the row count changes: nothing is offered until the new ask answers.
    fireEvent.click(getByText("100"));
    await waitFor(() => expect(pending).toHaveLength(4));
    expect(container.textContent).not.toContain(`request ${marker} for 50 rows`);
    expect(queryByText("Execute")).toBeNull();
    expect(queryByTestId("test-data-copy")).toBeNull();
  });

  test("a unique index naming a column that is not among the asked columns is not handed to the writer", async () => {
    const marker = randomUUID();
    const { asked, writer } = recordingWriter(marker);
    const sampled: DetailedObject = {
      ...users,
      indexes: [
        { name: "email_1", columns: ["email"], unique: true },
        { name: "sku_1", columns: ["sku"], unique: true },
      ],
    };
    const { findByText } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={sampled.path}
        tableSchema={sampled}
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={writer}
        onExecuteQuery={mock(() => {})}
      />,
    );
    await findByText(`request ${marker} for 10 rows, ask 1`);
    expect(asked[0]?.[2].unique).toEqual(["_id", "email"]);
  });

  test("a failed schema read asks the package for no request of an object with unknown columns (#3749)", () => {
    const writer = mock(() => Promise.resolve("a request"));
    const { getByTestId } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={users.path}
        tableSchema={null}
        schemaError="permission denied"
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={writer}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(getByTestId("test-data-schema-error").textContent).toContain("permission denied");
    expect(writer).not.toHaveBeenCalled();
  });

  test("a refused request draws the writer's sentence in place of the request, and offers neither Copy nor Execute", async () => {
    const { findByTestId, queryByText, queryByTestId } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={users.path}
        tableSchema={users}
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={() => Promise.reject(new Error("The server refused the request."))}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect((await findByTestId("test-data-refusal")).textContent).toBe("The server refused the request.");
    expect(queryByText("Execute")).toBeNull();
    expect(queryByTestId("test-data-copy")).toBeNull();
  });

  test("a rejection that carries no sentence is drawn as the request being unavailable", async () => {
    const { findByTestId } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={users.path}
        tableSchema={users}
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={() => Promise.reject("no error")}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect((await findByTestId("test-data-refusal")).textContent).toContain(
      "Studio cannot ask for this engine's test data request here",
    );
  });

  test("a shell that cannot ask for the request draws why, and offers neither Copy nor Execute", () => {
    const { getByTestId, queryByText } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={users.path}
        tableSchema={users}
        databaseType="mongodb"
        capabilities={jsonCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(getByTestId("test-data-refusal").textContent).toContain(
      "Studio cannot ask for this engine's test data request here",
    );
    expect(queryByText("Execute")).toBeNull();
  });

  test("the published dialog without a writer refuses explicitly too", () => {
    const { getByTestId, queryByText } = renderBare(
      <PublishedTestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={users.path}
        tableSchema={users}
        databaseType="mongodb"
        capabilities={jsonCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
    expect(getByTestId("test-data-refusal").textContent).toContain(
      "Studio cannot ask for this engine's test data request here",
    );
    expect(queryByText("Execute")).toBeNull();
  });

  test("an engine of the sql query language whose row names the function is asked the same way, never written an INSERT", async () => {
    const marker = randomUUID();
    const unused = () => {
      throw new Error("the dialog never calls a package function in the browser");
    };
    const planted = plantedSqlEngine({
      edit: (engine) => {
        (engine as unknown as Record<string, unknown>).editor = {
          ...(engine as unknown as { editor: Record<string, unknown> }).editor,
          dialect: {
            name: `acmex${marker.replaceAll("-", "").slice(0, 8)}`,
            requestFunctions: { table: "treeClick", select: "generateQuery", insert: "testData" },
          },
        };
      },
      functions: { treeClick: unused, generateQuery: unused, testData: unused },
    });
    const { asked, writer } = recordingWriter(marker);
    const table: DetailedObject = {
      name: "events",
      kind: "table",
      path: ["events"],
      indexes: [],
      columns: [column("id", "INTEGER", { isPrimary: true }), column("title", "VARCHAR(10)")],
    };
    const { findByText, container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={table.path}
        tableSchema={table}
        databaseType={planted.engine.id}
        capabilities={planted.capabilities}
        writeTestDataRequest={writer}
        onExecuteQuery={mock(() => {})}
      />,
      { catalog: planted.catalog },
    );
    await findByText(`request ${marker} for 10 rows, ask 1`);
    expect(asked[0]?.[2]).toEqual({ rows: 10, unique: ["id"] });
    expect(container.textContent).not.toContain("INSERT");
  });
});

/**
 * The Execute contract the Import dialog keeps (#1396), applied to this dialog (#3316): Execute hands the host the
 * statement and a failure channel, waits for the answer, shows a running state while it is in flight, and keeps the
 * dialog open with the statement, the row count and the message when the host refuses with a message or rejects.
 * Anything else closes the dialog, as before, a host that takes the statement alone and reports no outcome included. A
 * host whose promise rejects is a failure (the owner's decision on #3316), and a statement there is none of sends
 * nothing, since the shells' `executeQuery` falls back to the editor's own query on an empty string.
 */
describe("TestDataGenerator waits for the run and stays open on a refusal (#3316)", () => {
  afterEach(() => cleanup());

  /** The sentence a rejection without a message of its own is drawn with. */
  const RUN_FAILED_SENTENCE = "The test data statement failed and the host gave no message.";

  /** A promise a test settles when it chooses, so a run in flight can be inspected while it is pending. */
  function deferred<T>() {
    let settle!: (value: T) => void;
    let fail!: (reason: unknown) => void;
    const promise = new Promise<T>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    return { promise, resolve: settle, reject: fail };
  }

  /**
   * Renders the dialog with its own open state, the way both shells mount it (`isOpen` toggles and the component stays
   * mounted), so a test can close it and open it again while a run is in flight.
   */
  function DialogHost({
    onClose,
    onExecuteQuery,
    tableSchema = schema,
  }: {
    onClose: () => void;
    onExecuteQuery: React.ComponentProps<typeof TestDataGenerator>["onExecuteQuery"];
    tableSchema?: DetailedObject | null;
  }) {
    const [open, setOpen] = React.useState(true);
    return (
      <>
        <button onClick={() => setOpen(true)}>reopen the harness</button>
        <TestDataGenerator
          isOpen={open}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
          tablePath={["employees"]}
          tableSchema={tableSchema}
          onExecuteQuery={onExecuteQuery}
        />
      </>
    );
  }

  async function clickExecute(queries: { getByText: (text: string) => HTMLElement }): Promise<void> {
    await act(async () => {
      fireEvent.click(queries.getByText("Execute"));
    });
  }

  function statementOf(container: HTMLElement): string {
    return container.querySelector("pre")?.textContent ?? "";
  }

  test("Execute hands the host the statement and a failure channel, and closes only once the run lands", async () => {
    const pending = deferred<boolean>();
    const order: string[] = [];
    const onExecuteQuery = mock((sql: string, onFailure?: (message: string) => void) => {
      void onFailure;
      order.push(`run:${sql.slice(0, 16)}`);
      return pending.promise.then((landed) => {
        order.push("settled");
        return landed;
      });
    });
    const onClose = mock(() => {
      order.push("closed");
    });
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    const statement = statementOf(view.container);

    await clickExecute(view);
    expect(onExecuteQuery).toHaveBeenCalledTimes(1);
    expect(onExecuteQuery.mock.calls[0]?.[0]).toBe(statement);
    expect(typeof onExecuteQuery.mock.calls[0]?.[1]).toBe("function");
    // While the run is in flight the dialog stays and says it is running; it has not closed.
    expect(view.queryByText("Test Data Generator")).not.toBeNull();
    expect(view.getByText("Running...")).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve(true);
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(view.queryByText("Running...")).toBeNull();
    expect(view.getByText("Execute")).not.toBeNull();
    expect(order.at(-1)).toBe("closed");
  });

  test("a host that reports no outcome still closes the dialog, as the old one-argument host does", async () => {
    const oneArgument: (sql: string) => void = mock((sql: string) => {
      void sql;
    });
    const onClose = mock(() => {});
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={oneArgument}
      />,
    );
    await clickExecute(view);
    expect(oneArgument).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.getByText("Execute")).not.toBeNull();
  });

  test("false with no message closes the dialog", async () => {
    const onExecuteQuery = mock(async () => false);
    const onClose = mock(() => {});
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await clickExecute(view);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.getByText("Execute")).not.toBeNull();
  });

  test("a message beside an outcome that is not false does not keep the dialog open", async () => {
    const onExecuteQuery = mock(async (_sql: string, onFailure?: (message: string) => void) => {
      onFailure?.("The engine refused the rows.");
      return true;
    });
    const onClose = mock(() => {});
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await clickExecute(view);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.getByText("Execute")).not.toBeNull();
  });

  test("a refusal with a message keeps the dialog open with the message, the statement and the row count", async () => {
    const message = `The engine refused the rows (${randomUUID()}).`;
    const onExecuteQuery = mock(async (_sql: string, onFailure?: (message: string) => void) => {
      onFailure?.(message);
      return false;
    });
    const onClose = mock(() => {});
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    fireEvent.click(view.getByText("25"));
    const statement = statementOf(view.container);
    expect(statement).toContain("VALUES");

    await clickExecute(view);
    expect(view.getByRole("dialog")).not.toBeNull();
    expect(view.getByRole("alert").textContent).toContain(message);
    expect(statementOf(view.container)).toBe(statement);
    expect(view.container.textContent).toContain("25 rows");
    // The button leaves the running state, so a second run can be asked for after the first was refused.
    const button = view.getByText("Execute").closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  test("a second refusal replaces the first message", async () => {
    const messages = ["first refusal", "second refusal"];
    const onExecuteQuery = mock(async (_sql: string, onFailure?: (message: string) => void) => {
      onFailure?.(messages.shift() ?? "no refusal left");
      return false;
    });
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await clickExecute(view);
    expect(view.getByRole("alert").textContent).toContain("first refusal");
    await clickExecute(view);
    const alert = view.getByRole("alert");
    expect(alert.textContent).toContain("second refusal");
    expect(alert.textContent).not.toContain("first refusal");
  });

  test("a rejection is treated as a failure and keeps the dialog open with the error's message", async () => {
    const message = `The host rejected the run (${randomUUID()}).`;
    const onExecuteQuery = mock(() => Promise.reject(new Error(message)));
    const onClose = mock(() => {});
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await clickExecute(view);
    expect(view.getByText("Test Data Generator")).not.toBeNull();
    expect(view.getByRole("alert").textContent).toContain(message);
    expect(onClose).not.toHaveBeenCalled();
    const button = view.getByText("Execute").closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  test("a rejection with no message draws the sentence that says so", async () => {
    const onExecuteQuery = mock(() => Promise.reject(new Error("")));
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await clickExecute(view);
    expect(view.getByRole("alert").textContent).toBe(RUN_FAILED_SENTENCE);
  });

  test("a rejection that is not an Error draws the sentence that says so", async () => {
    const onExecuteQuery = mock(() => Promise.reject("no error"));
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await clickExecute(view);
    expect(view.getByRole("alert").textContent).toBe(RUN_FAILED_SENTENCE);
  });

  test("a synchronous throw from the host is treated as a failure with its message", async () => {
    const message = `The host threw before answering (${randomUUID()}).`;
    const onExecuteQuery = mock((_sql: string): Promise<boolean | void> | void => {
      throw new Error(message);
    });
    const onClose = mock(() => {});
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await clickExecute(view);
    expect(view.getByRole("alert").textContent).toContain(message);
    expect(onClose).not.toHaveBeenCalled();
  });

  test("while a run is in flight Execute is disabled, says it is running, and a second click sends nothing", async () => {
    const pending = deferred<boolean>();
    const onExecuteQuery = mock(() => pending.promise);
    const onClose = mock(() => {});
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await act(async () => {
      fireEvent.click(view.getByText("Execute"));
    });
    const button = view.getByText("Running...").closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onExecuteQuery).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(true);
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  test("a refusal clears from the dialog once it is closed and opened again", async () => {
    const onExecuteQuery = mock(async (_sql: string, onFailure?: (message: string) => void) => {
      onFailure?.("The engine refused the rows.");
      return false;
    });
    const onClose = mock(() => {});
    const view = render(<DialogHost onClose={onClose} onExecuteQuery={onExecuteQuery} />);
    await clickExecute(view);
    expect(view.getByRole("alert").textContent).toContain("The engine refused the rows.");

    fireEvent.click(view.getByLabelText("Close"));
    expect(view.queryByText("Test Data Generator")).toBeNull();
    fireEvent.click(view.getByText("reopen the harness"));
    expect(view.queryByRole("alert")).toBeNull();
    const button = view.getByText("Execute").closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  test("a run that settles after the dialog was closed changes nothing", async () => {
    const pending = deferred<boolean>();
    let said: ((message: string) => void) | undefined;
    const onExecuteQuery = mock((_sql: string, onFailure?: (message: string) => void) => {
      said = onFailure;
      return pending.promise;
    });
    const onClose = mock(() => {});
    const view = render(<DialogHost onClose={onClose} onExecuteQuery={onExecuteQuery} />);
    await act(async () => {
      fireEvent.click(view.getByText("Execute"));
    });
    fireEvent.click(view.getByLabelText("Close"));
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => {
      said?.("A late refusal.");
      pending.resolve(false);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.queryByText("Test Data Generator")).toBeNull();

    fireEvent.click(view.getByText("reopen the harness"));
    expect(view.queryByRole("alert")).toBeNull();
    const button = view.getByText("Execute").closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  test("a run that settles after the dialog was closed and reopened leaves the new opening alone", async () => {
    const pending = deferred<boolean>();
    let said: ((message: string) => void) | undefined;
    const onExecuteQuery = mock((_sql: string, onFailure?: (message: string) => void) => {
      said = onFailure;
      return pending.promise;
    });
    const onClose = mock(() => {});
    const view = render(<DialogHost onClose={onClose} onExecuteQuery={onExecuteQuery} />);
    await act(async () => {
      fireEvent.click(view.getByText("Execute"));
    });
    fireEvent.click(view.getByLabelText("Close"));
    fireEvent.click(view.getByText("reopen the harness"));
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.getByText("Execute")).not.toBeNull();

    await act(async () => {
      said?.("A late refusal.");
      pending.resolve(false);
    });
    // Still open and still clean: the dropped run neither closed this opening nor drew its message.
    expect(view.getByText("Test Data Generator")).not.toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.getByText("Execute")).not.toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);

    // The new opening runs on its own outcome.
    onExecuteQuery.mockImplementationOnce(async () => true);
    await clickExecute(view);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(view.queryByText("Test Data Generator")).toBeNull();
  });

  test("Escape during a run drops it: its late failure is neither drawn nor closes the dialog again (#3825)", async () => {
    const pending = deferred<boolean>();
    const onClose = mock(() => {});
    // The host keeps the dialog open, so a run Escape did not drop would draw its failure in it.
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={() => pending.promise}
      />,
    );
    await clickExecute(view);
    expect(view.queryByText("Running...")).not.toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.queryByText("Running...")).toBeNull();

    await act(async () => {
      pending.reject(new Error("A late rejection."));
    });
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByText("A late rejection.")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("a rejection that arrives after the dialog was closed changes nothing", async () => {
    const pending = deferred<boolean>();
    const onExecuteQuery = mock(() => pending.promise);
    const onClose = mock(() => {});
    const view = render(<DialogHost onClose={onClose} onExecuteQuery={onExecuteQuery} />);
    await act(async () => {
      fireEvent.click(view.getByText("Execute"));
    });
    fireEvent.click(view.getByLabelText("Close"));
    await act(async () => {
      pending.reject(new Error("A late rejection."));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.queryByText("Test Data Generator")).toBeNull();
    fireEvent.click(view.getByText("reopen the harness"));
    expect(view.queryByRole("alert")).toBeNull();
  });

  test("closing while a run is in flight leaves Execute enabled the next time the dialog opens", async () => {
    const pending = deferred<boolean>();
    const onExecuteQuery = mock(() => pending.promise);
    const onClose = mock(() => {});
    const view = render(<DialogHost onClose={onClose} onExecuteQuery={onExecuteQuery} />);
    await act(async () => {
      fireEvent.click(view.getByText("Execute"));
    });
    fireEvent.click(view.getByLabelText("Close"));
    fireEvent.click(view.getByText("reopen the harness"));
    expect(view.queryByText("Running...")).toBeNull();
    const button = view.getByText("Execute").closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(false);

    // The dropped run settling later does not close this opening either.
    await act(async () => {
      pending.resolve(true);
    });
    expect(view.queryByText("Test Data Generator")).not.toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Execute is disabled, and sends nothing, when there is no statement to run", async () => {
    const onExecuteQuery = mock(() => {});
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={{ ...schema, columns: [] }}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    expect(statementOf(view.container)).toBe("");
    const button = view.getByText("Execute").closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    await act(async () => {});
    expect(onExecuteQuery).not.toHaveBeenCalled();
  });

  test("an engine whose package answers with a blank request offers no run", async () => {
    const onExecuteQuery = mock(() => {});
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        databaseType="mongodb"
        capabilities={jsonCaps}
        writeTestDataRequest={() => Promise.resolve("  \n ")}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    const button = (await view.findByText("Execute")).closest("button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    await act(async () => {});
    expect(onExecuteQuery).not.toHaveBeenCalled();
  });

  test("the published TestDataGenerator keeps the one-argument host's behaviour", async () => {
    const oneArgument = mock((sql: string) => {
      void sql;
    });
    const onClose = mock(() => {});
    const view = renderBare(
      <PublishedTestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        databaseType="postgres"
        capabilities={postgresCaps}
        onExecuteQuery={oneArgument}
      />,
    );
    await act(async () => {
      fireEvent.click(view.getByText("Execute"));
    });
    expect(oneArgument).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("a refusal is drawn as text, never as markup", async () => {
    const message = `<img src=x onerror="window.__testDataRefusal = true"> refused (${randomUUID()})`;
    const onExecuteQuery = mock(async (_sql: string, onFailure?: (message: string) => void) => {
      onFailure?.(message);
      return false;
    });
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await clickExecute(view);
    const alert = view.getByRole("alert");
    expect(alert.textContent).toContain(message);
    expect(view.container.querySelector("img")).toBeNull();
  });

  test("a long refusal is drawn whole", async () => {
    const message = Array.from({ length: 200 }, (_, i) => `row ${i} refused at the engine`).join("\n");
    const onExecuteQuery = mock(async (_sql: string, onFailure?: (message: string) => void) => {
      onFailure?.(message);
      return false;
    });
    const view = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={onExecuteQuery}
      />,
    );
    await clickExecute(view);
    expect(view.getByRole("alert").textContent).toContain(message);
  });
});

describe("TestDataGenerator closes on Escape, as the Code Generator does (#3748)", () => {
  afterEach(() => cleanup());

  function renderOpen(onClose: () => void) {
    return render(
      <TestDataGenerator
        isOpen
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
  }

  test("Escape closes the test data generator", () => {
    const onClose = mock(() => {});
    renderOpen(onClose);

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("a key other than Escape leaves the test data generator open", () => {
    const onClose = mock(() => {});
    renderOpen(onClose);

    fireEvent.keyDown(document, { key: "Enter" });

    expect(onClose).not.toHaveBeenCalled();
  });

  test("a handled Escape does not close the test data generator underneath", () => {
    const onClose = mock(() => {});
    renderOpen(onClose);
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    event.preventDefault();

    document.dispatchEvent(event);

    expect(onClose).not.toHaveBeenCalled();
  });

  test("removes the Escape listener when the test data generator closes", () => {
    const onClose = mock(() => {});
    const { rerender } = renderOpen(onClose);

    rerender(
      <TestDataGenerator
        isOpen={false}
        onClose={onClose}
        tablePath={["employees"]}
        tableSchema={schema}
        onExecuteQuery={mock(() => {})}
      />,
    );
    fireEvent.keyDown(document, { key: "Escape" });

    expect(onClose).not.toHaveBeenCalled();
  });
});

// A name picks a generator only where its values fit the column's type (#3748): measured on a SQLite connection,
// `price_cents INTEGER` was written `701.28` by the price generator its name picks.
describe("TestDataGenerator writes each column a value of its type's kind (#3748)", () => {
  afterEach(() => cleanup());

  const column = (name: string, type: string) => ({ name, type, nullable: false, isPrimary: false });

  const products: DetailedObject = {
    name: "products",
    kind: "table",
    path: ["products"],
    indexes: [],
    columns: [
      column("price_cents", "INTEGER"),
      column("hotel_rating", "DECIMAL(3,1)"),
      column("shipping_date", "DATE"),
      column("status", "BOOLEAN"),
      column("company_id", "INTEGER"),
      column("sku", "TEXT"),
      column("zip", "INTEGER"),
    ],
  };

  function statementOf(tableSchema: DetailedObject): { text: string; rows: string[][] } {
    const { container } = render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={tableSchema.path}
        tableSchema={tableSchema}
        databaseType="postgres"
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
    const text = container.querySelector("pre")?.textContent ?? "";
    const rows = text
      .split("\n")
      .filter((line) => line.startsWith("  ("))
      .map((line) => line.replace(/^ {2}\(|\)[,;]?$/g, "").split(", "));
    return { text: container.textContent ?? "", rows };
  }

  test("a column's type overrides a name generator whose values are of another kind", () => {
    const { text } = statementOf(products);
    for (const chip of [
      "price_cents: integer",
      "hotel_rating: decimal",
      "shipping_date: date",
      "status: boolean",
      "sku: text",
      "zip: zipCode",
    ]) {
      expect(text).toContain(chip);
    }
    // `company_id` is a key by its name once its type refuses the company generator, so the INSERT leaves it out.
    expect(text).toContain("company_id: autoIncrement");
  });

  test("an integer column is written integers, a decimal one numbers, a date dates and a boolean booleans", () => {
    const { rows } = statementOf(products);
    expect(rows).toHaveLength(10);
    for (const [priceCents, rating, shipped, status, sku, zip] of rows) {
      expect(priceCents).toMatch(/^\d+$/);
      expect(rating).toMatch(/^\d+(\.\d+)?$/);
      expect(shipped).toMatch(/^'\d{4}-\d{2}-\d{2}'$/);
      expect(status).toMatch(/^(true|false)$/);
      expect(sku).toMatch(/^'.+'$/);
      expect(zip).toMatch(/^\d+$/);
    }
  });
});

// A type Studio generates no value of (#3825): `sample_point POINT` was written an integer, which every engine refuses.
describe("TestDataGenerator leaves out a column whose type has no generator (#3825)", () => {
  afterEach(() => cleanup());

  const column = (name: string, type: string, extra: Partial<DetailedObject["columns"][number]> = {}) => ({
    name,
    type,
    nullable: true,
    isPrimary: false,
    ...extra,
  });

  const places = (columns: DetailedObject["columns"]): DetailedObject => ({
    name: "places",
    kind: "table",
    path: ["places"],
    indexes: [],
    columns,
  });

  function renderGenerator(tableSchema: DetailedObject) {
    return render(
      <TestDataGenerator
        isOpen
        onClose={mock(() => {})}
        tablePath={tableSchema.path}
        tableSchema={tableSchema}
        databaseType="postgres"
        capabilities={postgresCaps}
        onExecuteQuery={mock(() => {})}
      />,
    );
  }

  test("the INSERT leaves the column out, and the dialog names it, its type and why", () => {
    const view = renderGenerator(
      places([column("label", "text"), column("home", "point"), column("stay", "interval"), column("tags", "text[]")]),
    );
    expect(view.container.querySelector("pre")?.textContent).toContain("INSERT INTO places (label)\n");
    expect(view.getByTestId("test-data-no-generator").textContent).toBe(
      "Left out of the INSERT, because Studio generates no values of their type: home (point), stay (interval), tags (text[]).",
    );
    const struck = Array.from(view.container.querySelectorAll("span.line-through")).map((s) => s.textContent);
    expect(struck).toEqual(["home: none", "stay: none", "tags: none"]);
    expect(view.container.textContent).toContain("1 columns");
  });

  test("a NOT NULL column with no default is named as one the INSERT fails without", () => {
    const view = renderGenerator(
      places([
        column("label", "text"),
        column("home", "point", { nullable: false }),
        column("stay", "interval", { nullable: false, defaultValue: "'1 day'::interval" }),
        column("tags", "text[]"),
      ]),
    );
    expect(view.getByTestId("test-data-no-generator").textContent).toContain(
      "The INSERT fails until you add a value for each that is NOT NULL, has no default and is not computed by the engine: home.",
    );
  });

  test("a table whose every type has a generator shows no such note", () => {
    const view = renderGenerator(places([column("label", "text"), column("weight", "real")]));
    expect(view.queryByTestId("test-data-no-generator")).toBeNull();
  });

  test("a table with no column left to write has no statement to copy or run", () => {
    const view = renderGenerator(places([column("home", "point")]));
    expect(view.container.querySelector("pre")?.textContent).toBe("");
    expect((view.getByText("Execute").closest("button") as HTMLButtonElement).disabled).toBe(true);
    expect(view.queryByTestId("test-data-copy")).toBeNull();
    expect(view.getByTestId("test-data-no-generator").textContent).toContain("home (point)");
  });

  // Some engines read an INSERT that names no column, one row of defaults per empty pair of parentheses.
  test("a table whose only column is its auto-increment key keeps the statement that names none", () => {
    const view = renderGenerator(places([column("id", "integer", { isPrimary: true, nullable: false })]));
    expect(view.container.querySelector("pre")?.textContent).toBe(
      `INSERT INTO places ()\nVALUES\n  ${Array(10).fill("()").join(",\n  ")};`,
    );
    expect((view.getByText("Execute").closest("button") as HTMLButtonElement).disabled).toBe(false);
    expect(view.getByTestId("test-data-copy")).toBeTruthy();
  });

  test("an integer domain is written unquoted integers, whatever the column's name", () => {
    const statement = executed(
      places([column("phone", "positive_int"), column("hits", "app.point_count")]),
      postgresCaps,
    );
    const rows = statement.split("\n").filter((line) => line.startsWith("  ("));
    expect(rows).toHaveLength(10);
    for (const row of rows) expect(row).toMatch(/^ {2}\(\d+, \d+\)[,;]$/);
  });

  test("a REAL and a MONEY column are written unquoted numbers, whatever their names", () => {
    const statement = executed(places([column("phone", "real"), column("state", "money")]), postgresCaps);
    const rows = statement.split("\n").filter((line) => line.startsWith("  ("));
    expect(rows).toHaveLength(10);
    for (const row of rows) expect(row).toMatch(/^ {2}\(\d+\.\d{2}, \d+\.\d{2}\)[,;]$/);
  });
});
