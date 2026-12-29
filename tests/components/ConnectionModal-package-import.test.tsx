import "../setup-dom";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import type { ConnectionImportEntry, ProviderFunction } from "@libredb/provider-sdk/calls";

import { CONNECTION_IMPORT_ACTION_ID } from "@/components/ConnectionImportPanel";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import type { ServerImportAnswer } from "@/lib/connection-import";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { agentRailOfRecords } from "../helpers/bundled-agent-registry";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { admittedFor, admittedManifest, withDialogFacts } from "../helpers/package-catalog";
import { importing, PLANTED_IMPORTER } from "../helpers/planted-connection-importers";

/**
 * A provider package's engine's connection import from the page's connection dialog, through the real dialog, the real
 * form hook and the real POST /api/connections/import handler, which reads the text with the importer the planted
 * package exports, and through a library host's import adapter in place of the post.
 *
 * Only the network and the session are stood in for: `fetch` is a bridge that hands the dialog's request to the route's
 * `POST` and fails by name on any other URL, the form of tests/components/ConnectionModal-package-engine.test.tsx, and
 * `@/lib/auth` is the real module with its two session readers answering a user. The planted engine is
 * `withDialogFacts` (tests/helpers/package-catalog.ts), whose import names `importer`. Every secret is generated at run
 * time.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => ({ role: "user", username: "reader" })),
  readSession: mock(async () => ({ kind: "authenticated", session: { role: "user", username: "reader" } })),
}));

const { POST } = await import("@/app/api/connections/import/route");
const { ConnectionModal } = await import("@/components/ConnectionModal");

const PACKAGE_ENGINE = "acmeimported";
/** The SSL panel's hint while `verify-full` is the chosen mode. */
const VERIFY_FULL_HINT =
  "Encrypts and verifies the chain against the CA certificate below, and that it names the host you typed.";
const CA = "-----BEGIN CERTIFICATE-----\nMIIBplanted\n-----END CERTIFICATE-----\n";

/** The importer the planted package's table calls, set per case, and every text it was handed. */
let importer: ProviderFunction = importing([]);
const handed: unknown[] = [];

let catalog: ClientCatalog;
beforeAll(() => {
  const functions = {
    [PACKAGE_ENGINE]: {
      [PLANTED_IMPORTER]: (text: never) => {
        handed.push(text);
        return Reflect.apply(importer, undefined, [text]);
      },
    },
  };
  const server = composeServerCatalog(
    [admittedFor("acme-imported", admittedManifest(PACKAGE_ENGINE, withDialogFacts), { functions })],
    [],
    STUDIO_GRANT_REGISTER,
  );
  installServerCatalog(server);
  catalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "planted catalog",
    ),
  );
});
afterAll(forgetServerCatalog);

beforeEach(() => {
  handed.length = 0;
  importer = importing([]);
});
afterEach(cleanup);

/** The URL and body of every request the dialog fetched while `bridged` ran. */
const fetched: { url: string; body: unknown }[] = [];

/**
 * Runs `run` with `fetch` handing a request to /api/connections/import to the route's `POST`, and failing by name on
 * any other URL, or on every URL where `serve` is false.
 */
async function bridged(run: () => Promise<void>, serve = true): Promise<void> {
  const original = globalThis.fetch;
  fetched.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetched.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
    if (!serve || !url.endsWith("/api/connections/import")) {
      throw new Error(`the dialog fetched ${url}, which this test does not serve`);
    }
    clearRateLimitState();
    return POST(
      new Request("http://localhost:3000/api/connections/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: init?.body,
      }),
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

/** Two entries of the planted engine's form: one filling the host, the port, a secret and the SSL settings. */
function plantedEntries(secret: string): ConnectionImportEntry[] {
  return [
    {
      name: "staging",
      fields: { host: "db.acme.example", port: "7000", password: secret },
      ssl: { mode: "verify-full", caCert: CA },
      notices: [],
    },
    { name: "local", fields: { host: "127.0.0.1" }, notices: [] },
  ];
}

/** Chooses the planted engine, opens its import, pastes `text`, reads it and fills the form from the first entry. */
async function importFirst(text: string): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Acme Form" }));
  await act(async () => {
    fireEvent.click(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID));
  });
  expect(screen.getByTestId("connection-import-disclosure")).toBeTruthy();
  fireEvent.change(screen.getByTestId("connection-import-text"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByTestId("connection-import-read"));
  });
  const [entry] = await screen.findAllByTestId("connection-import-context");
  fireEvent.click(entry);
}

describe("ConnectionModal: a provider package's engine's connection import", () => {
  test("a package engine's import posts the text and fills the form from the chosen entry", async () => {
    const secret = randomUUID();
    importer = importing(plantedEntries(secret));
    const text = `profile ${randomUUID()}`;

    await bridged(async () => {
      render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog });
      await importFirst(text);
    });

    // One post of exactly the type and the text, which the package's importer was handed as it is.
    expect(fetched).toEqual([{ url: "/api/connections/import", body: { type: PACKAGE_ENGINE, text } }]);
    expect(handed).toEqual([text]);
    // The entry's fields and SSL settings are filled, its name used where none was typed, and nothing else.
    expect([box("name").value, box("host").value, box("port").value, box("password").value]).toEqual([
      "staging",
      "db.acme.example",
      "7000",
      secret,
    ]);
    expect([box("user").value, box("database").value]).toEqual(["", ""]);
    await waitFor(() => expect(screen.getByTestId("ssl-mode-hint").textContent).toBe(VERIFY_FULL_HINT));
    expect((screen.getByPlaceholderText(/Paste CA cert content here/) as HTMLTextAreaElement).value).toBe(CA);
    expect(screen.queryByTestId("connection-import-text")).toBeNull();
  });

  test("an answer the route refuses draws its sentence, and a failed reading the fixed one", async () => {
    importer = () => {
      throw new Error("the importer failed");
    };
    await bridged(async () => {
      render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog });
      fireEvent.click(screen.getByRole("button", { name: "Acme Form" }));
      await act(async () => {
        fireEvent.click(screen.getByTestId(CONNECTION_IMPORT_ACTION_ID));
      });
      fireEvent.change(screen.getByTestId("connection-import-text"), { target: { value: "profile" } });
      await act(async () => {
        fireEvent.click(screen.getByTestId("connection-import-read"));
      });
      await waitFor(() =>
        expect(screen.getByTestId("connection-import-error").textContent).toBe(
          "The import could not read the text, so nothing was filled.",
        ),
      );
    });
    expect(handed).toEqual(["profile"]);
  });

  test("a host's import adapter replaces the post", async () => {
    const secret = randomUUID();
    const text = `profile ${randomUUID()}`;
    const onReadConnectionImport = mock<(type: string, text: string) => Promise<ServerImportAnswer>>(async () => ({
      outcome: "read",
      entries: plantedEntries(secret),
      refusals: [],
    }));

    await bridged(async () => {
      render(
        <ConnectionModal
          isOpen
          onClose={() => {}}
          onConnect={() => {}}
          onReadConnectionImport={onReadConnectionImport}
        />,
        { catalog },
      );
      await importFirst(text);
    }, false);

    expect(onReadConnectionImport.mock.calls).toEqual([[PACKAGE_ENGINE, text]]);
    expect(fetched).toEqual([]);
    expect(handed).toEqual([]);
    expect([box("host").value, box("password").value]).toEqual(["db.acme.example", secret]);
  });
});
