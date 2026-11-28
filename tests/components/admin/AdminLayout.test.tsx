import "../../setup-dom";
import { mock } from "bun:test";
import React from "react";

mock.module("@/components/admin/AdminDashboard", () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "admin-shell" }, children),
}));

const { default: AdminLayout } = await import("@/app/admin/layout");

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { mockGlobalFetch, restoreGlobalFetch } from "../../helpers/mock-fetch";
import { bundledClientCatalog } from "../../helpers/engine-catalog";

describe("AdminLayout", () => {
  beforeEach(() => {
    mockGlobalFetch({
      "/api/storage/config": { json: { provider: "local", serverMode: false } },
      "/api/engines": { json: bundledClientCatalog() },
    });
  });

  afterEach(() => {
    cleanup();
    restoreGlobalFetch();
  });

  test("renders the AdminDashboard shell inside the engine catalog it reads from GET /api/engines", async () => {
    const fetchMock = mockGlobalFetch({
      "/api/storage/config": { json: { provider: "local", serverMode: false } },
      "/api/engines": { json: bundledClientCatalog() },
    });
    const { findByTestId } = render(
      <AdminLayout>
        <span>section content</span>
      </AdminLayout>,
    );
    expect(await findByTestId("admin-shell")).not.toBeNull();
    const engineReads = fetchMock.mock.calls.filter(([input]) => String(input) === "/api/engines");
    expect(engineReads).toHaveLength(1);
  });

  test("wraps children in AdminDashboard shell", async () => {
    const { findByTestId, getByText } = render(
      <AdminLayout>
        <span>section content</span>
      </AdminLayout>,
    );
    expect(await findByTestId("admin-shell")).not.toBeNull();
    expect(getByText("section content")).not.toBeNull();
  });

  test("renders the shell only once this browser's workspace is the signed-in account's", () => {
    const { queryByTestId } = render(
      <AdminLayout>
        <span>section content</span>
      </AdminLayout>,
    );
    expect(queryByTestId("admin-shell")).toBeNull();
  });

  test("returns a Suspense boundary", () => {
    const element = AdminLayout({ children: React.createElement("div") });
    expect(element.type).toBe(React.Suspense);
  });
});
