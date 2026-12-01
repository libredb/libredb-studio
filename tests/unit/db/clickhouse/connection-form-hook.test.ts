/**
 * ClickHouse's paste through the connection form hook: ClickHouse's cases moved out of the shared tests
 * tests/hooks/use-connection-form.test.ts and tests/hooks/use-connection-form-host-uri.test.ts, each with its title,
 * describe path, inputs and assertions kept, but for the password written into a pasted URL, which is generated at run
 * time here. Nothing here mocks `@/lib/db-ui-config`: the form is composed from ClickHouse's entry in the bundled
 * catalog, as tests/hooks/use-connection-form-host-uri.test.ts composes it. ClickHouse's switch removes
 * tests/unit/db/clickhouse/ whole and names each title here in its case table.
 */
import "../../../setup-dom";
import "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act } from "@testing-library/react";
import { useConnectionForm } from "@/hooks/use-connection-form";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import type { DatabaseConnection } from "@/lib/types";
import { bundledClientCatalog, renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";
import { withClientConnection } from "../../../helpers/planted-client-catalog";

describe("useConnectionForm", () => {
  const defaultProps = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock(() => {}),
    editConnection: null as DatabaseConnection | null,
  };

  test("handlePasteConnectionString keeps the TLS intent of a pasted https ClickHouse URL", () => {
    // A ClickHouse Cloud endpoint is the common case. Losing the scheme here sends a
    // plaintext POST to the TLS port, which fails with a bare "fetch failed".
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput(`https://user:${randomUUID()}@abc.clickhouse.cloud/default`);
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.type).toBe("clickhouse");
    expect(result.current.port).toBe("8443");
    expect(result.current.sslMode).toBe("require");
  });

  test("handlePasteConnectionString leaves TLS off for a plaintext ClickHouse URL", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setPasteInput("http://ch-host:8123/demo");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.type).toBe("clickhouse");
    expect(result.current.sslMode).toBe("disable");
  });

  // Pasting is an overwrite, not a merge. After editing a TLS connection the form
  // still holds "require", and an explicit http:// URL that left it alone would be
  // saved as HTTPS against a plaintext endpoint.
  test("handlePasteConnectionString clears a stale TLS mode when the pasted URL is plaintext", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setSSLMode("require");
    });
    act(() => {
      result.current.setPasteInput("http://ch-host:8123/demo");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.sslMode).toBe("disable");
  });

  test("handlePasteConnectionString keeps the form's TLS mode for the scheme-neutral clickhouse:// form", () => {
    const { result } = renderHook(() => useConnectionForm(defaultProps));

    act(() => {
      result.current.setSSLMode("require");
    });
    act(() => {
      result.current.setPasteInput("clickhouse://ch-host:8123/demo");
    });
    act(() => {
      result.current.handlePasteConnectionString();
    });

    expect(result.current.sslMode).toBe("require");
  });
});

const BUNDLED = bundledClientCatalog();
/** The bundled catalog with etcd's Host box taking an `http://` or `https://` address. */
const ETCD_URI = withClientConnection(BUNDLED, "etcd", { form: { hostUriSchemes: ["http", "https"] } });

/** The form hook rendered in `catalog`, as tests/hooks/use-connection-form-host-uri.test.ts renders it. */
function renderForm(editConnection: DatabaseConnection | null = null, catalog: ClientCatalog = BUNDLED) {
  const onConnect = mock(() => {});
  const onTestConnection = mock(async () => ({ success: true }));
  const view = renderHook(
    () => useConnectionForm({ isOpen: true, onClose: () => {}, onConnect, editConnection, onTestConnection }),
    { catalog },
  );
  // A new connection names no engine until one is chosen (M-91): these start from PostgreSQL's form.
  if (editConnection === null) act(() => view.result.current.setType("postgres"));
  return { ...view, onConnect, onTestConnection };
}

describe("useConnectionForm: an address in the Host box", () => {
  test("the paste box and the Host box read one address differently, by design", () => {
    // The connection-string box reads http(s):// as ClickHouse for every form, whatever type it holds.
    const pasteBox = renderForm(null, ETCD_URI);
    act(() => pasteBox.result.current.setType("etcd"));
    act(() => pasteBox.result.current.setPasteInput("http://localhost:6333"));
    act(() => pasteBox.result.current.handlePasteConnectionString());
    expect([
      pasteBox.result.current.type,
      pasteBox.result.current.host,
      pasteBox.result.current.port,
      pasteBox.result.current.sslMode,
    ]).toEqual(["clickhouse", "localhost", "6333", "disable"]);
    // The Host box of a type that declares hostAcceptsUri keeps the type and takes the address.
    const hostBox = renderForm(null, ETCD_URI);
    act(() => hostBox.result.current.setType("etcd"));
    act(() => hostBox.result.current.setHost("http://localhost:6333", "insertFromPaste"));
    expect([hostBox.result.current.type, hostBox.result.current.host, hostBox.result.current.port]).toEqual([
      "etcd",
      "localhost",
      "6333",
    ]);
  });
});
