import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { mock } from "bun:test";
import { setupRechartssMock, setupFramerMotionMock } from "../../helpers/mock-monaco";

setupRechartssMock();
setupFramerMotionMock();

/*
 * FND-1: the admin overview posts the user's connections to the fleet health check and draws each answered item with
 * its engine's icon and colour. An item whose type names no provider threw in render and took the overview to the
 * admin error page. This file is the harness of OverviewTab.test.tsx without its `@/lib/db-ui-config` mock, so the
 * lookups meet that type for real.
 */

const unknown = {
  id: "u-1",
  name: "Acme Store",
  type: "acmefoo",
  host: "acme.example",
  port: 7000,
  createdAt: new Date(),
};

// The connections the overview posts to the fleet health check; a case may list others.
let storedConnections: Record<string, unknown>[] = [unknown];

mock.module("@/lib/storage", () => ({
  storage: {
    getConnections: mock(() => storedConnections),
    getHistory: mock(() => []),
    getDismissedSeeds: mock(() => []),
  },
}));

mock.module("next/link", () => ({
  default: ({ children, href, ...props }: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/no-require-imports
    const React = require("react");
    return React.createElement("a", { href, ...props }, children);
  },
}));

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { IDLE, IDLE_SENTENCE, withNotInUse } from "../../helpers/engine-not-in-use";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";
import { OverviewTab } from "@/components/admin/tabs/OverviewTab";
import { unknownTypeSentence } from "@/lib/db/type-id";
import { unavailableTypeSentence } from "@/lib/db/type-id-sentences";
import { PACKAGE_ENGINE_COLOR } from "@/lib/engine-presentation";
import { PLANTED_REFUSAL_CODE, plantedClientCatalog } from "../../helpers/planted-client-catalog";

afterEach(() => {
  cleanup();
  restoreGlobalFetch();
  storedConnections = [unknown];
});

/** The fleet card whose text holds `name`, once drawn. */
function fleetCard(container: HTMLElement, name: string): Element | undefined {
  return Array.from(container.querySelectorAll("[href]")).find((element) => element.textContent?.includes(name));
}

describe("the admin overview fleet card", () => {
  test("draws a fleet item whose type names no provider with the unavailable icon and its refusal", async () => {
    const sentence = unknownTypeSentence("acmefoo");
    mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "u-1",
              connectionName: "Acme Store",
              type: "acmefoo",
              status: "error",
              latencyMs: 0,
              error: sentence,
            },
          ],
        },
      },
    });

    const { container } = render(<OverviewTab user={{ username: "admin", role: "admin" }} />);

    await waitFor(() => {
      const card = Array.from(container.querySelectorAll("[href]")).find((element) =>
        element.textContent?.includes("Acme Store"),
      );
      expect(card?.textContent).toContain(sentence);
      expect(card?.querySelector("svg.lucide-unplug")).not.toBeNull();
      // Nothing was dialled, so nothing timed out: the latency slot is the Unavailable marker, whose tooltip is the
      // refusal, and the error line keeps the whole sentence in its own tooltip when it is cut short.
      expect(card?.textContent).not.toContain("timeout");
      const marker = Array.from(card?.querySelectorAll("span") ?? []).find(
        (span) => span.textContent === "Unavailable",
      );
      expect(marker?.getAttribute("title")).toBe(sentence);
      const errorLine = Array.from(card?.querySelectorAll("div") ?? []).find((div) => div.textContent === sentence);
      expect(errorLine?.getAttribute("title")).toBe(sentence);
    });
  });

  test("a fleet item of a served package engine draws the neutral icon and colour and its latency, never Unavailable", async () => {
    const planted = plantedClientCatalog(["acmeview"]);
    storedConnections = [{ ...unknown, id: "a-1", name: "Acme View", type: "acmeview" }];
    mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            { connectionId: "a-1", connectionName: "Acme View", type: "acmeview", status: "healthy", latencyMs: 42 },
          ],
        },
      },
    });

    const { container } = render(<OverviewTab user={{ username: "admin", role: "admin" }} />, {
      catalog: planted.client,
    });

    await waitFor(() => {
      const card = fleetCard(container, "Acme View");
      expect(card?.textContent).toContain("42ms");
      expect(card?.textContent).not.toContain("Unavailable");
      const icon = card?.querySelector("svg.lucide-database");
      expect(icon).not.toBeNull();
      expect(icon?.getAttribute("class")).toContain(PACKAGE_ENGINE_COLOR);
      expect(card?.querySelector("svg.lucide-unplug")).toBeNull();
    });
  });

  test("a fleet item of an engine only refused packages name draws the unavailable icon and the server's refusal", async () => {
    const planted = plantedClientCatalog([], ["acmeviewgone"]);
    const sentence = unavailableTypeSentence("acmeviewgone", [PLANTED_REFUSAL_CODE]);
    storedConnections = [{ ...unknown, id: "g-1", name: "Acme Gone", type: "acmeviewgone" }];
    mockGlobalFetch({
      "/api/admin/audit": { json: { events: [] } },
      "/api/admin/fleet-health": {
        json: {
          results: [
            {
              connectionId: "g-1",
              connectionName: "Acme Gone",
              type: "acmeviewgone",
              status: "error",
              latencyMs: 0,
              error: sentence,
            },
          ],
        },
      },
    });

    const { container } = render(<OverviewTab user={{ username: "admin", role: "admin" }} />, {
      catalog: planted.client,
    });

    await waitFor(() => {
      const card = fleetCard(container, "Acme Gone");
      expect(card?.querySelector("svg.lucide-unplug")).not.toBeNull();
      expect(card?.textContent).not.toContain("timeout");
      const marker = Array.from(card?.querySelectorAll("span") ?? []).find(
        (span) => span.textContent === "Unavailable",
      );
      expect(marker?.getAttribute("title")).toBe(sentence);
      for (const refused of planted.refused) expect(card?.innerHTML).not.toContain(refused.name);
    });
  });
});

test("a fleet item of an engine not in use says so in place of its latency, and is no error of the fleet", async () => {
  storedConnections = [{ ...unknown, id: "i-1", name: "Events", type: IDLE.id }];
  mockGlobalFetch({
    "/api/admin/audit": { json: { events: [] } },
    "/api/admin/fleet-health": {
      json: {
        results: [
          {
            connectionId: "i-1",
            connectionName: "Events",
            type: IDLE.id,
            status: "not-checked",
            reason: "not-in-use",
            latencyMs: 0,
          },
        ],
      },
    },
  });

  const { container, queryByText } = render(<OverviewTab user={{ username: "admin", role: "admin" }} />, {
    catalog: withNotInUse(plantedClientCatalog([]).client),
  });

  await waitFor(() => {
    const card = fleetCard(container, "Events");
    const marker = Array.from(card?.querySelectorAll("span") ?? []).find((span) => span.textContent === "Not in use");
    expect(marker?.getAttribute("title")).toBe(IDLE_SENTENCE);
    expect(card?.textContent).not.toContain("Unavailable");
    const line = Array.from(card?.querySelectorAll("div") ?? []).find((div) => div.textContent === IDLE_SENTENCE);
    expect(line?.className).toContain("text-fg-muted");
    expect(card?.textContent).not.toContain("billed compute");
    // Somebody left the engine out of use, so nothing asks for attention.
    expect(queryByText("Not checked")).not.toBeNull();
    expect(queryByText("1 not checked")).not.toBeNull();
    expect(queryByText("Attention Required")).toBeNull();
    expect(queryByText("1 error")).toBeNull();
  });
});
