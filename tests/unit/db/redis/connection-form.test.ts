/**
 * The connection dialog's form saving a Redis ACL user: Redis's case moved out of the shared test
 * tests/hooks/use-connection-form.test.ts, with its title, describe path, inputs and assertions kept (the password is
 * generated at run time), and the file-local `defaultProps` it reads copied. That file mocks `@/lib/db-ui-config` with
 * a hand table of each engine's fields; this one reads the real config in the bundled catalog, so it pins Redis's
 * list as well as the mechanism. The rule over every engine, that a field is written when and only when the engine
 * takes it, stays in that file on its other engines' rows. Redis's switch removes tests/unit/db/redis/ whole and names
 * this title in its case table.
 */
import "../../../setup-dom";

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act } from "@testing-library/react";
import { renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";
import { mockGlobalFetch, restoreGlobalFetch } from "../../../helpers/mock-fetch";
import { mockToastError, mockToastSuccess } from "../../../helpers/mock-sonner";
import "../../../helpers/mock-navigation";

import { useConnectionForm } from "@/hooks/use-connection-form";
import type { DatabaseConnection } from "@/lib/types";

describe("useConnectionForm", () => {
  const defaultProps = {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock(() => {}),
    editConnection: null as DatabaseConnection | null,
  };

  beforeEach(() => {
    defaultProps.onClose.mockClear();
    defaultProps.onConnect.mockClear();
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
  });

  afterEach(() => {
    restoreGlobalFetch();
  });

  test("a Redis ACL username reaches the saved connection", async () => {
    // `RedisProvider.connect()` passes `config.user` to ioredis as `username`, and its
    // docblock records the two-arm measurement behind it (#502): without it `ACL WHOAMI`
    // answered `default`, so a restricted principal reported full health. That repair is
    // only reachable if the write list names the field, and it did not - the value was
    // discarded between the box the user typed it into and the driver that needed it.
    mockGlobalFetch({
      "/api/db/test-connection": { ok: true, json: { success: true, latency: 5 } },
    });
    const password = randomUUID();

    const onConnect = mock(() => {});
    const { result } = renderHook(() => useConnectionForm({ ...defaultProps, onConnect }));
    act(() => result.current.setType("postgres"));

    act(() => {
      result.current.setType("redis");
      result.current.setUser("probe");
      result.current.setPassword(password);
    });

    await act(async () => {
      await result.current.handleConnect();
    });

    const saved = (onConnect.mock.calls as unknown[][])[0][0] as DatabaseConnection;
    expect(saved.user).toBe("probe");
    expect(saved.password).toBe(password);
  });
});
