/**
 * The Create Table form on SQLite's grammar: SQLite's cases moved out of the shared test
 * tests/components/CreateTableModal.test.tsx, each with its title, describe path, inputs and assertions kept, and SQLite's
 * line of two multi-engine cases under the same titles, the shared cases keeping their other engines' lines. The form
 * is mounted as that file mounts it, on one engine here: SQLite's provider's create-table grammar and quoting, and the
 * name quoting bound to its served engine. The form's rules over every engine stay in that file. SQLite's switch
 * removes tests/unit/db/sqlite/ whole and names each title here in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import React from "react";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { CreateTableModal, type CreateTableNames } from "@/components/CreateTableModal";
import { quoteObjectPath, quoteTypedName } from "@/lib/query-generators";
import type { ProviderCapabilities } from "@/lib/db/types";
import { SQLITE_CREATE_TABLE } from "@/lib/db/providers/sql/sqlite-create-table";
import { generatorEngine } from "../../../helpers/generator-engine";

/** The one engine of this file. */
type Engine = "sqlite";

/** The fields of SQLite's capabilities the form reads, as its provider declares them, with its very grammar. */
const CAPS = {
  sqlite: { queryLanguage: "sql", defaultPort: null, createTable: SQLITE_CREATE_TABLE },
} as unknown as Record<Engine, ProviderCapabilities>;

/** The modal as the app mounts it on a SQLite connection, with the name quoting bound to its served engine. */
function Modal({ engine = "sqlite", ...props }: React.ComponentProps<typeof CreateTableModal> & { engine?: Engine }) {
  const capabilities = CAPS[engine];
  const names: CreateTableNames = {
    typed: (name) => quoteTypedName(name, generatorEngine(engine), capabilities),
    container: (path) => quoteObjectPath(path, generatorEngine(engine), capabilities),
  };
  return <CreateTableModal capabilities={capabilities} names={names} {...props} />;
}

describe("CreateTableModal", () => {
  afterEach(() => {
    cleanup();
  });

  /** Render for one engine, type a table name and the first column's name, return the preview and the page. */
  function typeNames(dbType: Engine, table: string, column: string, onTableCreated = mock((_sql: string) => {})) {
    const { baseElement } = render(
      <Modal isOpen engine={dbType} onClose={mock(() => {})} onTableCreated={onTableCreated} />,
    );
    act(() => {
      fireEvent.change(baseElement.querySelector("#tableName") as HTMLInputElement, { target: { value: table } });
      fireEvent.change(baseElement.querySelector('input[placeholder="column_name"]') as HTMLInputElement, {
        target: { value: column },
      });
    });
    return { baseElement, sql: (baseElement.querySelector("pre") as HTMLElement).textContent || "" };
  }

  for (const [dbType, name, quoted] of [["sqlite", 'A"B', '"A""B"']] as Array<[Engine, string, string]>) {
    test(`${dbType}: a quote character inside a typed name is escaped`, () => {
      const { sql } = typeNames(dbType, name, name);
      expect(sql).toContain(`CREATE TABLE ${quoted} (\n  ${quoted} `);
    });
  }

  /** Render for one engine, name the table, and return the SQL the preview shows. */
  function previewFor(dbType: Engine): string {
    const { baseElement } = render(
      <Modal isOpen engine={dbType} onClose={mock(() => {})} onTableCreated={mock(() => {})} />,
    );
    act(() => {
      fireEvent.change(baseElement.querySelector("#tableName") as HTMLInputElement, {
        target: { value: "widgets" },
      });
    });
    return (baseElement.querySelector("pre") as HTMLElement).textContent || "";
  }

  const AUTO_INCREMENT_BY_ENGINE: ReadonlyArray<[Engine, string]> = [
    // AUTOINCREMENT has to follow PRIMARY KEY and the type has to be exactly INTEGER;
    // both were measured on SQLite 3.53.4, where the other orderings are syntax errors.
    ["sqlite", "id INTEGER PRIMARY KEY AUTOINCREMENT"],
  ];

  for (const [dbType, expected] of AUTO_INCREMENT_BY_ENGINE) {
    test(`${dbType}: default id column is that engine's auto-increment key`, () => {
      const sql = previewFor(dbType);
      expect(sql).toContain(`CREATE TABLE widgets (\n  ${expected}\n);`);
      expect(sql).not.toContain("SERIAL");
    });
  }

  /** Open the first column's type dropdown and return the type names it lists. */
  function typeOptionsFor(dbType: Engine): string[] {
    const { baseElement } = render(
      <Modal isOpen engine={dbType} onClose={mock(() => {})} onTableCreated={mock(() => {})} />,
    );
    act(() => {
      fireEvent.keyDown(baseElement.querySelectorAll('[role="combobox"]')[0], { key: "ArrowDown" });
    });
    return Array.from(baseElement.querySelectorAll('[role="option"]'))
      .map((o) => o.textContent || "")
      .filter((label) => label !== "Auto-Increment");
  }

  test("JSONB is offered only on the engine that has it", () => {
    // SQLite has no JSON type of its own and stores JSON in TEXT.
    for (const [dbType, textType] of [["sqlite", "TEXT"]] as Array<[Engine, string]>) {
      const options = typeOptionsFor(dbType);
      expect(options).not.toContain("JSONB");
      expect(options).toContain(textType);
      cleanup();
    }
  });

  test("the type list drops the spellings each engine does not have", () => {
    // SQLite has type affinities rather than types: it accepts any word, which is why the
    // old list looked fine there and silently mis-filed every column.
    expect(typeOptionsFor("sqlite")).toEqual(["TEXT", "INTEGER", "REAL", "BLOB", "NUMERIC"]);
  });

  test("an added column starts on a type the engine has", () => {
    const { baseElement } = render(
      <Modal isOpen engine="sqlite" onClose={mock(() => {})} onTableCreated={mock(() => {})} />,
    );
    const body = within(baseElement);
    act(() => {
      fireEvent.change(baseElement.querySelector("#tableName") as HTMLInputElement, {
        target: { value: "notes" },
      });
      fireEvent.click(body.getByText("Add Column"));
    });
    const colInputs = baseElement.querySelectorAll('input[placeholder="column_name"]');
    act(() => {
      fireEvent.change(colInputs[1], { target: { value: "body" } });
    });
    // SQLite's list starts at TEXT; "VARCHAR(255)" is not one of its affinity spellings.
    expect(baseElement.querySelector("pre")?.textContent).toContain("body TEXT");
  });
});
