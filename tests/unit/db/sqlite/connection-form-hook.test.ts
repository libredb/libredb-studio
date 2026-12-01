/**
 * The connection dialog's hook on SQLite's seeded sample: SQLite's case moved out of the shared test
 * tests/hooks/use-connection-form.test.ts, with its title, describe path, inputs and assertions kept, here on the real
 * bundled catalog and the real `@/lib/db-ui-config` (that file stands the config in for every engine). The hook's rule
 * that every engine the catalog serves is listed stays in that file ("dbTypes lists the catalog's engines in the
 * picker's order, with their locations"). SQLite's switch removes tests/unit/db/sqlite/ whole and names the title here
 * in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { describe, expect, mock, test } from "bun:test";
import { useConnectionForm } from "@/hooks/use-connection-form";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";

describe("useConnectionForm", () => {
  const defaultProps = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock(() => {}),
    editConnection: null as DatabaseConnection | null,
  };

  test("dbTypes includes sqlite so the seeded sample connection can be edited", () => {
    const sampleConn: DatabaseConnection = {
      id: "seed:sqlite-embedded-sample",
      name: "Sample (Employees)",
      type: "sqlite",
      database: "/var/lib/libredb/sample-employees.db",
      createdAt: new Date(),
    };

    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, editConnection: sampleConn }));

    expect(result.current.type).toBe("sqlite");
    expect(result.current.dbTypes.some((t: { value: string }) => t.value === "sqlite")).toBe(true);
  });
});
