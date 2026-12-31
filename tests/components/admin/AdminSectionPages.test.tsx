import "../../setup-dom";
import { mock } from "bun:test";
import React from "react";

mock.module("@/components/admin/tabs/OperationsTab", () => ({
  OperationsTab: () => React.createElement("div", { "data-testid": "operations-tab" }, "OperationsTab"),
}));

mock.module("@/components/admin/tabs/MonitoringEmbed", () => ({
  MonitoringEmbed: () => React.createElement("div", { "data-testid": "monitoring-embed" }, "MonitoringEmbed"),
}));

mock.module("@/components/admin/tabs/SecurityTab", () => ({
  SecurityTab: () => React.createElement("div", { "data-testid": "security-tab" }, "SecurityTab"),
}));

mock.module("@/components/admin/tabs/AuditTab", () => ({
  AuditTab: () => React.createElement("div", { "data-testid": "audit-tab" }, "AuditTab"),
}));

mock.module("@/components/admin/tabs/ProviderPackagesTab", () => ({
  ProviderPackagesTab: () =>
    React.createElement("div", { "data-testid": "provider-packages-tab" }, "ProviderPackagesTab"),
}));

mock.module("@/components/admin/tabs/StorageOwnersTab", () => ({
  StorageOwnersTab: () => React.createElement("div", { "data-testid": "storage-owners-tab" }, "StorageOwnersTab"),
}));

mock.module("@/components/admin/tabs/SettingsTab", () => ({
  SettingsTab: () => React.createElement("div", { "data-testid": "settings-tab" }, "SettingsTab"),
}));

mock.module("@/components/admin/tabs/AccountsTab", () => ({
  AccountsTab: () => React.createElement("div", { "data-testid": "accounts-tab" }, "AccountsTab"),
}));

const { default: AdminOperationsPage } = await import("@/app/admin/operations/page");
const { default: AdminMonitoringPage } = await import("@/app/admin/monitoring/page");
const { default: AdminSecurityPage } = await import("@/app/admin/security/page");
const { default: AdminAuditPage } = await import("@/app/admin/audit/page");
const { default: AdminAccountsPage } = await import("@/app/admin/accounts/page");
const { default: AdminStorageOwnersPage } = await import("@/app/admin/storage-owners/page");
const { default: AdminProvidersPage } = await import("@/app/admin/providers/page");
const { default: AdminSettingsPage } = await import("@/app/admin/settings/page");

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";

describe("Admin section pages", () => {
  afterEach(() => {
    cleanup();
  });

  test("operations page renders OperationsTab", () => {
    const { getByTestId } = render(<AdminOperationsPage />);
    expect(getByTestId("admin-content-operations")).not.toBeNull();
    expect(getByTestId("operations-tab")).not.toBeNull();
  });

  test("monitoring page renders MonitoringEmbed", () => {
    const { getByTestId } = render(<AdminMonitoringPage />);
    expect(getByTestId("admin-content-monitoring")).not.toBeNull();
    expect(getByTestId("monitoring-embed")).not.toBeNull();
  });

  test("security page renders SecurityTab", () => {
    const { getByTestId } = render(<AdminSecurityPage />);
    expect(getByTestId("admin-content-security")).not.toBeNull();
    expect(getByTestId("security-tab")).not.toBeNull();
  });

  test("audit page renders AuditTab", () => {
    const { getByTestId } = render(<AdminAuditPage />);
    expect(getByTestId("admin-content-audit")).not.toBeNull();
    expect(getByTestId("audit-tab")).not.toBeNull();
  });

  test("accounts page renders AccountsTab", () => {
    const { getByTestId } = render(<AdminAccountsPage />);
    expect(getByTestId("admin-content-accounts")).not.toBeNull();
    expect(getByTestId("accounts-tab")).not.toBeNull();
  });

  test("storage owners page renders StorageOwnersTab", () => {
    const { getByTestId } = render(<AdminStorageOwnersPage />);
    expect(getByTestId("admin-content-storage-owners")).not.toBeNull();
    expect(getByTestId("storage-owners-tab")).not.toBeNull();
  });

  test("providers page renders ProviderPackagesTab", () => {
    const { getByTestId } = render(<AdminProvidersPage />);
    expect(getByTestId("admin-content-providers")).not.toBeNull();
    expect(getByTestId("provider-packages-tab")).not.toBeNull();
  });

  test("settings page renders SettingsTab", () => {
    const { getByTestId } = render(<AdminSettingsPage />);
    expect(getByTestId("admin-content-settings")).not.toBeNull();
    expect(getByTestId("settings-tab")).not.toBeNull();
  });
});
