import "../setup-dom";
import { beforeEach, expect, test } from "bun:test";
import { act, waitFor } from "@testing-library/react";
import { WorkspaceOwnerGate } from "@/components/auth/WorkspaceOwnerGate";
import { useConnectionManager } from "@/hooks/use-connection-manager";
import { useStorageSync } from "@/hooks/use-storage-sync";
import { holdWorkspaceOwner } from "@/lib/config/base-path";
import { storage } from "@/lib/storage";
import type { DatabaseConnection } from "@/lib/types";
import { renderHookWithEngineCatalog as renderHook } from "../helpers/engine-catalog";
import { heldCopy, openOwnerServer, pastDebounce, server } from "../helpers/storage-owner-browser";

openOwnerServer();

const connection = (id: string, more: Partial<DatabaseConnection> = {}) =>
  ({ id, name: id, type: "postgres", host: "db", createdAt: "2026-12-01", ...more }) as unknown as DatabaseConnection;
const seedCopy = connection("seed:shop", { seedId: "shop", managed: false });
/** What another computer of the same person saved after this browser's last pull. */
const addedElsewhere = connection("added-elsewhere");
const turnOnInFile = () => void (server.seeds = [{ ...seedCopy, agentColumnValues: true }]);
const serverIds = () => (server.rows.connections as DatabaseConnection[]).map(({ id }) => id);
const copyFollowed = () => waitFor(() => expect(storage.getConnections()[0].agentColumnValues).toBe(true));

beforeEach(() => {
  server.owner = { state: "ready", claims: [] };
  server.rows = { connections: [seedCopy] };
  server.seeds = [seedCopy];
  heldCopy();
  storage.saveConnection(seedCopy);
});

async function load() {
  holdWorkspaceOwner(null);
  const { result } = renderHook(() => useConnectionManager(useStorageSync().isReady), { wrapper: WorkspaceOwnerGate });
  await waitFor(() => expect(result.current.activeConnection?.id).toBe("seed:shop"));
}

test("a tab left open follows the file, and the list on the server stays", async () => {
  await load();
  server.rows.connections = [seedCopy, addedElsewhere];
  turnOnInFile();
  act(() => void window.dispatchEvent(new Event("focus")));
  await copyFollowed();
  await pastDebounce();
  expect(serverIds()).toEqual(["seed:shop", "added-elsewhere"]);
});

test("a load whose pull failed follows the file, and the list on the server stays", async () => {
  server.rows.connections = [seedCopy, addedElsewhere];
  server.pullAnswer = () => ({ status: 503, json: { error: "Storage is not reachable" } });
  turnOnInFile();
  await load();
  await copyFollowed();
  await pastDebounce();
  expect(serverIds()).toEqual(["seed:shop", "added-elsewhere"]);
});
