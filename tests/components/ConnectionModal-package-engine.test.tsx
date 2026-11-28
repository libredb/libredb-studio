import "../setup-dom";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";

import { clearRateLimitState } from "@/lib/api/rate-limit";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { gateHoldsGrammar } from "@/lib/sql/dangerous-query";
import { storage } from "@/lib/storage";
import type { DatabaseConnection } from "@/lib/types";
import { agentRailOfRecords } from "../helpers/bundled-agent-registry";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { admittedFor, admittedManifest, type EditableEngine, withDialogFacts } from "../helpers/package-catalog";
import { PLANTED_REFUSAL_CODE } from "../helpers/planted-client-catalog";

/**
 * Test and Save of a provider package's engine's connection from the page's connection dialog, and the saved connection
 * reopened for edit, through the real dialog, the real form hook, the real storage facade and the real
 * POST /api/db/test-connection handler, which opens the planted package through the real host core.
 *
 * Only the network and the session are stood in for. `fetch` is a bridge that hands the dialog's request to the
 * route's `POST`, the pattern of tests/hooks/script-cancel-contract.test.ts "the id Stop posts is the id the route bound
 * for the unit in flight", and fails by name on any other URL; `@/lib/auth` is the real module with its two session
 * readers answering an admin, the form of tests/api/db/test-connection-package-engine.test.ts. The planted package's
 * implementation records the open context it is handed, so what reaches the package is asserted by value.
 *
 * The planted engine is `withDialogFacts` (tests/helpers/package-catalog.ts) with its named check on the shared secret
 * removed, since a typed secret must reach the route here and the named check's refusal is held by
 * tests/hooks/use-connection-form-package-engine.test.ts. The test fills each of these declared members: the Host box
 * (a declared pattern rule and default), a declared default port, the user (a declared length rule), the select
 * `saslMechanism` with its two choices, the shared secret it shows, the vault (a declared label), the realm placed
 * behind Advanced, and one of its two declared TLS modes other than `disable`.
 *
 * The browser's catalog and the route's catalog are one composition: the client catalog is the composed catalog's
 * canonical text parsed back, as the page reads GET /api/engines.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "admin", username: "admin" })),
  readSession: mock(async () => ({ kind: "authenticated", session: { role: "admin", username: "admin" } })),
}));

const { POST } = await import("@/app/api/db/test-connection/route");
const { ConnectionModal } = await import("@/components/ConnectionModal");

const PACKAGE_ENGINE = "acmesaved";
const REFUSED_ENGINE = "acmesavedgone";
/** The SSL panel's hint while `verify-full` is the chosen mode. */
const VERIFY_FULL_HINT =
  "Encrypts and verifies the chain against the CA certificate below, and that it names the host you typed.";

/** `withDialogFacts` with no named check on the shared secret, every other declared fact kept. */
function withTypedSecret(engine: EditableEngine): void {
  withDialogFacts(engine);
  engine.connection.fieldRules = (engine.connection.fieldRules as { field: string }[]).filter(
    (rule) => rule.field !== "password",
  );
}

/** The calls the planted package's implementation was made, by name, in order. */
const calls: string[] = [];
/** Every open context the planted package was handed. */
const opened: { connection: Record<string, unknown>; tls: unknown; connectionId: string }[] = [];

const recorder = {
  open: (context: (typeof opened)[number]) => {
    calls.push("open");
    opened.push(context);
    return Promise.resolve({ handle: { session: randomUUID() } });
  },
  health: () => {
    calls.push("health");
    return Promise.resolve({ databaseSize: "1 MB", cacheHitRatio: "99%", slowQueries: [], activeSessions: [] });
  },
  close: () => {
    calls.push("close");
    return Promise.resolve();
  },
  console: { execute: () => Promise.resolve(undefined) },
} as unknown as ProviderImpl<unknown>;

const refusedPackage = { name: `acme-gone-${randomUUID()}`, version: `1.0.0-${randomUUID()}` };

let catalog: ClientCatalog;
beforeAll(() => {
  const pkg = admittedFor("acme-saved", admittedManifest(PACKAGE_ENGINE, withTypedSecret));
  const withRecorder: AdmittedForCatalog = { ...pkg, record: { ...pkg.record, impl: recorder } };
  const server = composeServerCatalog(
    [withRecorder],
    [{ ...refusedPackage, engines: [REFUSED_ENGINE], code: PLANTED_REFUSAL_CODE }],
    STUDIO_GRANT_REGISTER,
  );
  installServerCatalog(server);
  installHostCore(createHostCore(), "test");
  catalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, gateHoldsGrammar, agentRailOfRecords(server.engines)),
      "planted catalog",
    ),
  );
});

afterAll(() => {
  forgetServerCatalog();
  forgetHostCore();
});

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  opened.length = 0;
});

afterEach(cleanup);

/** The URLs the dialog fetched while `bridged` ran. */
const fetched: string[] = [];

/**
 * Runs `run` with `fetch` handing a request to /api/db/test-connection to the route's `POST`, and failing by name on any
 * other URL, so a fetch the dialog was not expected to make is never answered by a silent 404. The rate limiter is
 * cleared before each post, as each test of the route does.
 */
async function bridged(run: () => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  fetched.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetched.push(url);
    if (!url.endsWith("/api/db/test-connection")) {
      throw new Error(`the dialog fetched ${url}, which this test does not serve`);
    }
    clearRateLimitState();
    return POST(
      new Request("http://localhost:3000/api/db/test-connection", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: init?.body,
      }) as never,
    );
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
}

function box(id: string): HTMLInputElement {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`no #${id} drawn`);
  return element as HTMLInputElement;
}

/** The realm's box, a compact box behind Advanced with no id of its own: the input beside its declared label. */
function realmBox(): HTMLInputElement {
  const input = screen.getByText("Realm", { selector: "label" }).parentElement?.querySelector("input");
  if (!input) throw new Error("no Realm box drawn");
  return input;
}

async function openAdvanced(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /Advanced/ }));
  });
}

describe("ConnectionModal: Test and Save of a provider package's engine's connection", () => {
  test("Test and Save of a package engine's connection go through the routes and the saved connection reopens with its values", async () => {
    const password = randomUUID();
    const onClose = mock(() => {});
    const onConnect = mock<(connection: DatabaseConnection) => void>((connection) => {
      // What Studio's `handleConnect` does first.
      storage.saveConnection(connection);
    });
    const dialog = (editConnection: DatabaseConnection | null, isOpen = true) => (
      <ConnectionModal isOpen={isOpen} onClose={onClose} onConnect={onConnect} editConnection={editConnection} />
    );

    await bridged(async () => {
      const view = render(dialog(null), { catalog });
      fireEvent.click(screen.getByRole("button", { name: "Acme Form" }));

      fireEvent.change(box("name"), { target: { value: "Acme Ledger" } });
      fireEvent.change(box("host"), { target: { value: "db.acme.example" } });
      fireEvent.change(box("port"), { target: { value: "7000" } });
      fireEvent.change(box("saslMechanism"), { target: { value: "secret" } });
      fireEvent.change(box("user"), { target: { value: "writer" } });
      fireEvent.change(box("password"), { target: { value: password } });
      fireEvent.change(box("database"), { target: { value: "ledger" } });
      await openAdvanced();
      fireEvent.change(realmBox(), { target: { value: "north" } });
      fireEvent.click(screen.getByRole("button", { name: /SSL \/ TLS/ }));
      fireEvent.click(screen.getByRole("button", { name: "verify-full" }));
      expect(screen.getByTestId("ssl-mode-hint").textContent).toBe(VERIFY_FULL_HINT);

      const typed = {
        host: "db.acme.example",
        port: 7000,
        user: "writer",
        password,
        saslMechanism: "secret",
        database: "ledger",
        serviceName: "north",
      };

      // Test: one request to the route, which opens the package with the typed values.
      fireEvent.click(screen.getByRole("button", { name: /Test Connection/ }));
      await waitFor(() => expect(screen.getByText(/Connected successfully/)).toBeTruthy());
      expect(fetched).toEqual(["/api/db/test-connection"]);
      expect(calls).toEqual(["open", "health", "close"]);
      expect(opened[0]?.connection).toEqual(typed);
      expect(opened[0]?.tls).toEqual({ mode: "verify-full" });

      // Save: the route is probed once more and the shell is handed the connection, which storage keeps as it is.
      fireEvent.click(screen.getByRole("button", { name: "Establish Connection" }));
      await waitFor(() => expect(onConnect).toHaveBeenCalledTimes(1));
      expect(fetched).toHaveLength(2);
      expect(opened[1]?.connection).toEqual(typed);
      const saved = onConnect.mock.calls[0]?.[0] as DatabaseConnection;
      expect(saved.type as string).toBe(PACKAGE_ENGINE);
      const stored = storage.getConnections();
      expect(JSON.parse(JSON.stringify(stored))).toEqual([JSON.parse(JSON.stringify(saved))]);

      // The reopen: Studio closes the dialog, then opens it on the stored record.
      view.rerender(dialog(null, false));
      view.rerender(dialog(stored[0] as DatabaseConnection));

      expect(screen.queryByTestId("connection-edit-refusal")).toBeNull();
      expect(screen.getAllByText("Edit Connection").length).toBeGreaterThan(0);
      expect(screen.getByRole("button", { name: "Acme Form" }).getAttribute("aria-pressed")).toBe("true");
      expect(box("name").value).toBe("Acme Ledger");
      expect(box("host").value).toBe("db.acme.example");
      expect(box("port").value).toBe("7000");
      expect((box("saslMechanism") as unknown as HTMLSelectElement).value).toBe("secret");
      expect(box("user").value).toBe("writer");
      expect(box("password").value).toBe(password);
      expect(box("database").value).toBe("ledger");
      // Advanced opens on its own for a target that holds a value behind it.
      expect(realmBox().value).toBe("north");
      // The SSL panel opens on its own for a saved mode other than disable, and its hint is the chosen mode's.
      expect(screen.getByTestId("ssl-mode-hint").textContent).toBe(VERIFY_FULL_HINT);

      // Save Changes: the same values under the same id.
      fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
      await waitFor(() => expect(onConnect).toHaveBeenCalledTimes(2));
      expect(fetched).toHaveLength(3);
      expect(opened[2]?.connection).toEqual(typed);
      expect(opened[2]?.connectionId).toBe(saved.id);
      const resaved = onConnect.mock.calls[1]?.[0] as DatabaseConnection;
      expect(JSON.parse(JSON.stringify(resaved))).toEqual(JSON.parse(JSON.stringify(stored[0])));
      expect(storage.getConnections()).toHaveLength(1);
    });
  });

  test("an edit target of an engine only refused packages name is refused with the server's sentence in place of the form, naming no package", () => {
    const target = {
      id: "gone",
      name: "Acme Gone",
      type: REFUSED_ENGINE,
      host: "gone.acme.example",
      createdAt: new Date(0),
    } as unknown as DatabaseConnection;

    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} editConnection={target} />, { catalog });

    expect(screen.getByRole("heading", { name: "Connection unavailable" })).toBeTruthy();
    expect(screen.getByTestId("connection-edit-refusal").textContent).toBe(
      `Acme Gone: ${unavailableTypeSentence(REFUSED_ENGINE, [PLANTED_REFUSAL_CODE])}`,
    );
    expect(screen.queryAllByRole("textbox")).toEqual([]);
    expect(screen.queryByRole("button", { name: "Save Changes" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Test Connection/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    const text = document.body.textContent ?? "";
    expect(text).not.toContain(refusedPackage.name);
    expect(text).not.toContain(refusedPackage.version);
  });
});
