import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { mock } from "bun:test";
import { withFieldAccess } from "../helpers/mock-connection-form-fields";
import React from "react";
import type { DatabaseType } from "@/lib/types";
import { legacyRegisterTable } from "../helpers/legacy-register";

const sshTunnel = legacyRegisterTable("sshTunnel");

// ── Mock framer-motion before component imports ─────────────────────────────
mock.module("framer-motion", () => {
  const passthrough = ({ children, ...props }: Record<string, unknown>) =>
    React.createElement("div", props, children as React.ReactNode);

  return {
    motion: new Proxy(
      {},
      {
        get: () => passthrough,
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    useAnimation: () => ({ start: mock(() => {}), stop: mock(() => {}) }),
    useInView: () => true,
  };
});

// ── Mock Drawer (vaul) — captures onOpenChange callback ─────────────────────
let capturedDrawerOnOpenChange: ((open: boolean) => void) | undefined;

mock.module("@/components/ui/drawer", () => ({
  Drawer: ({
    open,
    children,
    onOpenChange,
  }: {
    open?: boolean;
    children: React.ReactNode;
    onOpenChange?: (open: boolean) => void;
  }) => {
    capturedDrawerOnOpenChange = onOpenChange;
    if (!open) return null;
    return React.createElement("div", { "data-testid": "drawer" }, children);
  },
  DrawerContent: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "drawer-content", className }, children),
  DrawerHeader: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "drawer-header", className }, children),
  DrawerTitle: ({ children }: { children: React.ReactNode }) =>
    React.createElement("h2", { "data-testid": "drawer-title" }, children),
  DrawerDescription: ({ children }: { children: React.ReactNode }) => React.createElement("p", null, children),
  DrawerFooter: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "drawer-footer", className }, children),
}));

// ── Mock useIsMobile — always returns true (mobile path) ────────────────────
mock.module("@/hooks/use-mobile", () => ({
  useIsMobile: () => true,
}));

// ── Mock Radix Dialog via @/components/ui/dialog ────────────────────────────
mock.module("@/components/ui/dialog", () => ({
  Dialog: ({
    open,
    children,
  }: {
    open?: boolean;
    children: React.ReactNode;
    onOpenChange?: (open: boolean) => void;
  }) => {
    if (!open) return null;
    return React.createElement("div", { "data-testid": "dialog", "data-open": open }, children);
  },
  DialogContent: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "dialog-content", className }, children),
  DialogHeader: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "dialog-header", className }, children),
  DialogTitle: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("h2", { "data-testid": "dialog-title", className }, children),
  DialogFooter: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    React.createElement("div", { "data-testid": "dialog-footer", className }, children),
  DialogDescription: ({ children }: { children: React.ReactNode }) => React.createElement("p", null, children),
  DialogClose: ({ children }: { children: React.ReactNode }) => React.createElement("button", null, children),
  DialogTrigger: ({ children }: { children: React.ReactNode }) => children,
  DialogPortal: ({ children }: { children: React.ReactNode }) => children,
  DialogOverlay: () => null,
}));

// ── Mock Shadcn UI primitives ───────────────────────────────────────────────
mock.module("@/components/ui/button", () => ({
  Button: ({ children, onClick, className, disabled, ...rest }: Record<string, unknown>) =>
    React.createElement(
      "button",
      { onClick: onClick as () => void, className, disabled, ...rest },
      children as React.ReactNode,
    ),
}));

mock.module("@/components/ui/input", () => ({
  Input: (props: Record<string, unknown>) => React.createElement("input", props),
}));

mock.module("@/components/ui/label", () => ({
  Label: ({ children, className, htmlFor }: Record<string, unknown>) =>
    React.createElement("label", { className, htmlFor }, children as React.ReactNode),
}));

// ── Mock useConnectionForm hook ─────────────────────────────────────────────
let mockFormOverrides: Record<string, unknown> = {};

function getDefaultForm() {
  return withFieldAccess({
    // An edit target a provider can open, or none: the refusal is driven in ConnectionModal.unavailable.test.tsx,
    // through the real hook.
    editRefusal: null,
    type: "postgres" as const,
    setType: mock(() => {}),
    name: "",
    setName: mock(() => {}),
    host: "localhost",
    setHost: mock(() => {}),
    settleHost: mock(() => {}),
    port: "5432",
    setPort: mock(() => {}),
    user: "",
    setUser: mock(() => {}),
    password: "",
    setPassword: mock(() => {}),
    database: "",
    setDatabase: mock(() => {}),
    connectionString: "",
    setConnectionString: mock(() => {}),
    mongoConnectionMode: "host" as const,
    setMongoConnectionMode: mock(() => {}),
    environment: "local" as const,
    setEnvironment: mock(() => {}),
    isTesting: false,
    testResult: null,
    setTestResult: mock(() => {}),
    pasteInput: "",
    setPasteInput: mock(() => {}),
    showPasteInput: false,
    setShowPasteInput: mock(() => {}),
    isEditMode: false,
    showSSL: false,
    setShowSSL: mock(() => {}),
    sslMode: "disable" as const,
    setSSLMode: mock(() => {}),
    caCert: "",
    setCaCert: mock(() => {}),
    clientCert: "",
    setClientCert: mock(() => {}),
    clientKey: "",
    setClientKey: mock(() => {}),
    showAdvanced: false,
    setShowAdvanced: mock(() => {}),
    serviceName: "",
    setServiceName: mock(() => {}),
    instanceName: "",
    setInstanceName: mock(() => {}),
    apiKeyId: "",
    setApiKeyId: mock(() => {}),
    apiKeySecret: "",
    setApiKeySecret: mock(() => {}),
    // The value of each field the engine declares for itself, Kafka's mechanism among them.
    declaredValues: {},
    setSaslMechanism: mock(() => {}),
    showSSH: false,
    setShowSSH: mock(() => {}),
    sshEnabled: false,
    setSSHEnabled: mock(() => {}),
    sshHost: "",
    setSSHHost: mock(() => {}),
    sshPort: "22",
    setSSHPort: mock(() => {}),
    sshUsername: "",
    setSSHUsername: mock(() => {}),
    sshAuthMethod: "password" as const,
    setSSHAuthMethod: mock(() => {}),
    sshPassword: "",
    setSSHPassword: mock(() => {}),
    sshPrivateKey: "",
    setSSHPrivateKey: mock(() => {}),
    sshPassphrase: "",
    setSSHPassphrase: mock(() => {}),
    handleTestConnection: mock(async () => {}),
    handleConnect: mock(async () => {}),
    handlePasteConnectionString: mock(() => {}),
    pasteFormats: "postgres://",
    dbTypes: [
      {
        value: "postgres",
        label: "PostgreSQL",
        icon: () => React.createElement("span", null, "PG"),
        color: "text-hue-blue",
        location: "external",
      },
      {
        value: "mysql",
        label: "MySQL",
        icon: () => React.createElement("span", null, "MY"),
        color: "text-hue-amber",
        location: "external",
      },
    ],
    ...mockFormOverrides,
  });
}

mock.module("@/hooks/use-connection-form", () => ({
  useConnectionForm: mock(() => getDefaultForm()),
}));

// ── Mock @/lib/db-ui-config ─────────────────────────────────────────────────
// See the same table in ConnectionModal.test.tsx: the engines that diverge from the
// networked default are spelled out, because an "the input is absent" assertion is only as
// true as this list.
const MOCK_CONNECTION_FIELDS: Record<string, string[]> = {
  sqlite: ["database"],
  libredb: ["database"],
  duckdb: ["database"],
  libsql: ["host", "port", "user", "password", "connectionString"],
  druid: ["host", "port", "user", "password"],
  elasticsearch: ["host", "port", "user", "password", "apiKeyId", "apiKeySecret"],
  opensearch: ["host", "port", "user", "password"],
  kafka: ["host", "port", "saslMechanism", "user", "password"],
  etcd: ["host", "port", "user", "password"],
};
const mockFields = (type: string): string[] =>
  MOCK_CONNECTION_FIELDS[type] ?? ["host", "port", "user", "password", "database"];

/**
 * The `kafka` entry's declarations, mirrored as ConnectionModal.test.tsx mirrors them (#1088): its mechanism a field it
 * declares for itself, granted identity.
 */
const MOCK_KAFKA_DECLARATIONS = {
  declaredFields: {
    saslMechanism: {
      slot: "body",
      save: "nonEmpty",
      label: "SASL mechanism",
      icon: "key",
      control: { kind: "select", offerNone: true },
    },
  },
  fieldClasses: { saslMechanism: "identity" },
  fieldLabels: { saslMechanism: "SASL mechanism" },
  fieldHints: { saslMechanism: "PLAIN and SCRAM require TLS" },
  fieldOptions: {
    saslMechanism: [
      { value: "PLAIN", label: "PLAIN" },
      { value: "SCRAM-SHA-256", label: "SCRAM-SHA-256" },
      { value: "SCRAM-SHA-512", label: "SCRAM-SHA-512" },
    ],
  },
} as const;

mock.module("@/lib/db-ui-config", () => ({
  // The form the modal reads for an engine, from the catalog it is rendered in; the mock answers by type alone.
  engineConnectionForm: (_catalog: unknown, type: string) => ({
    label: type,
    defaultPort: type === "mysql" ? "3306" : type === "mongodb" ? "27017" : "5432",
    showConnectionStringToggle: type === "mongodb",
    connectionFields: mockFields(type),
    tlsModes: ["disable", "require", "verify-system", "verify-ca", "verify-full"],
    ...(type === "kafka" ? MOCK_KAFKA_DECLARATIONS : {}),
  }),
  takesConnectionField: (type: string, field: string) => mockFields(type).includes(field),
  // The real rule: the engine's legacy register row of the tunnel claim, which refuses Kafka's tunnel.
  offersSshTunnel: (_catalog: unknown, type: string) => sshTunnel[type as DatabaseType] === null,
  // The modal reads its field copy through these; this table declares copy for Kafka alone, so
  // every other engine reads the modal's own words. See the same pair in ConnectionModal.test.tsx.
  connectionFieldLabel: (config: { fieldLabels?: Record<string, string> }, field: string, fallback: string) =>
    config.fieldLabels?.[field] ?? fallback,
  connectionFieldHint: (config: { fieldHints?: Record<string, string> }, field: string) => config.fieldHints?.[field],
  connectionFieldPlaceholder: (
    config: { fieldPlaceholders?: Record<string, string> },
    field: string,
    fallback: string,
  ) => config.fieldPlaceholders?.[field] ?? fallback,
  getDBIcon: () => () => null,
  getDBColor: () => "text-hue-blue",
  // The real rules over the form the mock hands the modal, as in ConnectionModal.test.tsx.
  isFileBased: (config: { readonly connectionFields: readonly string[] }) =>
    config.connectionFields.length === 1 && config.connectionFields[0] === "database",
  sslPanelOffered: (config: { readonly showSslPanel?: false }) => config.showSslPanel !== false,
  DB_UI_CONFIG: {},
}));

// ── Mock lucide-react icons as simple spans ─────────────────────────────────
mock.module("lucide-react", () => {
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === "__esModule") return true;
        return (props: Record<string, unknown>) =>
          React.createElement("span", { "data-icon": prop, className: props.className as string });
      },
    },
  );
});

// ── Imports AFTER mocks ─────────────────────────────────────────────────────
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { cleanup } from "@testing-library/react";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { ConnectionModal } from "@/components/ConnectionModal";

// =============================================================================
// ConnectionModal Mobile (Drawer) Tests
// =============================================================================

function createDefaultProps(overrides: Partial<Parameters<typeof ConnectionModal>[0]> = {}) {
  return {
    isOpen: true,
    onClose: mock(() => {}),
    onConnect: mock(() => {}),
    editConnection: null,
    ...overrides,
  };
}

describe("ConnectionModal (mobile Drawer path)", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockFormOverrides = {};
    capturedDrawerOnOpenChange = undefined;
  });

  test("isMobile=true renders Drawer, not Dialog", () => {
    const props = createDefaultProps();
    const { queryByTestId } = render(React.createElement(ConnectionModal, props));

    expect(queryByTestId("drawer")).not.toBeNull();
    expect(queryByTestId("dialog")).toBeNull();
  });

  test("isOpen=false does not render Drawer", () => {
    const props = createDefaultProps({ isOpen: false });
    const { queryByTestId } = render(React.createElement(ConnectionModal, props));

    expect(queryByTestId("drawer")).toBeNull();
  });

  test("Drawer onOpenChange(false) calls onClose", () => {
    const onClose = mock(() => {});
    const props = createDefaultProps({ onClose });
    render(React.createElement(ConnectionModal, props));

    expect(capturedDrawerOnOpenChange).toBeDefined();
    capturedDrawerOnOpenChange!(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Drawer onOpenChange(true) does not call onClose", () => {
    const onClose = mock(() => {});
    const props = createDefaultProps({ onClose });
    render(React.createElement(ConnectionModal, props));

    expect(capturedDrawerOnOpenChange).toBeDefined();
    capturedDrawerOnOpenChange!(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  test('new connection mode shows "New Connection" in DrawerTitle', () => {
    const props = createDefaultProps({ editConnection: null });
    const { getByTestId } = render(React.createElement(ConnectionModal, props));

    const title = getByTestId("drawer-title");
    expect(title.textContent).toBe("New Connection");
  });

  test('edit mode shows "Edit Connection" in DrawerTitle', () => {
    mockFormOverrides = { isEditMode: true };
    const editConn = {
      id: "e1",
      name: "My PG",
      type: "postgres" as const,
      host: "localhost",
      port: 5432,
      createdAt: new Date(),
    };
    const props = createDefaultProps({ editConnection: editConn });
    const { getByTestId } = render(React.createElement(ConnectionModal, props));

    const title = getByTestId("drawer-title");
    expect(title.textContent).toBe("Edit Connection");
  });

  test("the Drawer draws Kafka's SASL select and TLS panel and withholds the SSH toggle, as the Dialog does", () => {
    mockFormOverrides = { type: "kafka", sshEnabled: true, showSSH: true };
    const { container, queryByTestId, queryByText } = render(
      React.createElement(ConnectionModal, createDefaultProps()),
    );

    expect(queryByTestId("drawer")).not.toBeNull();
    expect(container.querySelector("#saslMechanism")?.tagName).toBe("SELECT");
    expect(queryByText("SSL / TLS")).not.toBeNull();
    expect(queryByText("SSH Tunnel")).toBeNull();
  });
});
