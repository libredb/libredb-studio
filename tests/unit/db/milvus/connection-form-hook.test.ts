/**
 * Milvus's connection dialog through the real form hook and the real composer: the describe moved whole out of the
 * shared test tests/hooks/use-connection-form-host-uri.test.ts, with its titles, inputs and assertions kept, and
 * `renderForm` copied. The rules over every engine stay in that file: the paste split on its "an address in the Host box"
 * and "an address pasted into a Host box that already holds text" describes, and the pair warning on "the declared
 * credential warning", which reads the synthetic warnings of tests/helpers/synthetic-credential-warnings.ts. Milvus's
 * switch removes tests/unit/db/milvus/ whole and names each title here in its case table.
 */
import "../../../setup-dom";

import { describe, test, expect, mock } from "bun:test";
import { act } from "@testing-library/react";
import { renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";

import { useConnectionForm } from "@/hooks/use-connection-form";
import type { DatabaseConnection } from "@/lib/types";
import { CREDENTIAL_WARNINGS } from "@/lib/db/credential-warnings";

function renderForm(editConnection: DatabaseConnection | null = null) {
  const onConnect = mock((_connection: DatabaseConnection) => {});
  const onTestConnection = mock(async (_connection: DatabaseConnection) => ({ success: true }));
  const view = renderHook(() =>
    useConnectionForm({ isOpen: true, onClose: () => {}, onConnect, editConnection, onTestConnection }),
  );
  // A new connection names no engine until one is chosen (M-91): these start from PostgreSQL's form.
  if (editConnection === null) act(() => view.result.current.setType("postgres"));
  return { ...view, onConnect, onTestConnection };
}

describe("useConnectionForm: the real milvus row (vector-family spec 3.12, 5.2)", () => {
  test("the real milvus row splits a pasted https address in the Host box and keeps 443", () => {
    const { result } = renderForm();
    act(() => result.current.setType("milvus"));
    act(() => result.current.setHost("https://in03-abc.serverless.example.com:443", "insertFromPaste"));
    expect([result.current.type, result.current.host, result.current.port, result.current.sslMode]).toEqual([
      "milvus",
      "in03-abc.serverless.example.com",
      "443",
      "verify-system",
    ]);
  });

  test("the real milvus row warns for the declared pair before Test Connection", () => {
    const pair = CREDENTIAL_WARNINGS.milvus?.find((entry) => entry.kind === "pair");
    if (pair?.kind !== "pair") throw new Error("the milvus record declares no pair");
    const { result } = renderForm();
    act(() => result.current.setType("milvus"));
    act(() => result.current.setUser(pair.user));
    act(() => result.current.setPassword(pair.password));
    expect(result.current.credentialWarning).toBe(`Credential warning: ${pair.message}`);
  });
});
