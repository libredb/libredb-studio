/**
 * Qdrant's connection dialog through the real form hook and the real composer: the describe moved whole out of the
 * shared test tests/hooks/use-connection-form-host-uri.test.ts, with its titles, inputs and assertions kept, and
 * `renderForm` copied (the password is generated at run time). The rules over every engine stay in that file: the paste
 * split on its "an address in the Host box" and "an address pasted into a Host box that already holds text" describes,
 * and the declared warnings on "the declared credential warning", which reads the synthetic warnings of
 * tests/helpers/synthetic-credential-warnings.ts; the JWT reading itself is held by
 * tests/unit/lib/db/credential-warnings.test.ts on its synthetic JWT entry. Qdrant's switch removes
 * tests/unit/db/qdrant/ whole and names each title here in its case table.
 */
import "../../../setup-dom";

import { describe, test, expect, mock } from "bun:test";
import { randomUUID } from "node:crypto";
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

describe("useConnectionForm: the real qdrant row (vector-family spec 3.12, 6.2)", () => {
  const TEST_PASSWORD = randomUUID();

  test("the real qdrant row splits a pasted address in the Host box and keeps the port as typed", () => {
    const { result } = renderForm();
    act(() => result.current.setType("qdrant"));
    act(() => result.current.setHost("http://localhost:6333", "insertFromPaste"));
    expect([result.current.type, result.current.host, result.current.port, result.current.sslMode]).toEqual([
      "qdrant",
      "localhost",
      "6333",
      "disable",
    ]);
    act(() => result.current.setHost("https://xyz-example.cloud.example.com:443", "insertFromPaste"));
    expect([result.current.host, result.current.port, result.current.sslMode]).toEqual([
      "xyz-example.cloud.example.com",
      "443",
      "verify-system",
    ]);
  });

  test("the real qdrant row warns for a JWT that declares no expiry, before Test Connection", () => {
    const jwt = CREDENTIAL_WARNINGS.qdrant?.find((entry) => entry.kind === "jwt");
    if (jwt?.kind !== "jwt") throw new Error("the qdrant record declares no jwt entry");
    const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const token = `${b64url({ alg: "HS256" })}.${b64url({ access: "r" })}.c2ln`;
    const { result, onTestConnection } = renderForm();
    act(() => result.current.setType("qdrant"));
    act(() => result.current.setPassword(token));
    expect(result.current.credentialWarning).toBe(`Credential warning: ${jwt.message}`);
    expect(onTestConnection).not.toHaveBeenCalled();
  });

  test("a user typed for another engine is neither saved nor tested on a Qdrant connection", async () => {
    const { result, onConnect, onTestConnection } = renderForm();
    act(() => result.current.setUser("root"));
    act(() => result.current.setType("qdrant"));
    act(() => result.current.setHost("127.0.0.1"));
    act(() => result.current.setPassword(TEST_PASSWORD));
    await act(async () => {
      await result.current.handleTestConnection();
    });
    await act(async () => {
      await result.current.handleConnect();
    });
    expect(onTestConnection.mock.calls[0][0].user).toBeUndefined();
    expect(onConnect.mock.calls[0][0].user).toBeUndefined();
    expect(onConnect.mock.calls[0][0].database).toBeUndefined();
  });
});
