import "../../setup-dom";
import "../../helpers/mock-sonner";
import "../../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { useEffect } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { defaultClientCatalog, renderWithEngineCatalog as render } from "../../helpers/engine-catalog";
import { withClientConnection, withGrants } from "../../helpers/planted-client-catalog";
import { ConnectionAiAccess } from "@/components/agent/ConnectionAiAccess";
import { type ConnectionForm, useConnectionForm } from "@/hooks/use-connection-form";
import type { ClientCatalog } from "@/lib/catalog/client-catalog";
import type { OwnConnectionsKnown } from "@/lib/connection-policy";
import {
  OWN_CONNECTIONS_AVAILABLE_SENTENCE,
  ownAgentCredentialSentence,
  ownConnectionsUnavailableSentence,
  ownEngineLimitSentences,
  ownAgentFieldNotTextSentence,
  ownMcpCredentialRequiredSentence,
  ownNoAgentCredentialSentence,
  SEED_CONNECTION_AI_ACCESS_SENTENCE,
} from "@/lib/own-connections/sentences";
import type { DatabaseConnection } from "@/lib/types";

/**
 * The AI access panel of the standalone app's connection dialog (#3632), rendered over the real form hook and the
 * published catalog, each engine's grants planted with `withGrants`, as a server would serve them.
 */

afterEach(cleanup);

const ENGINE = "postgres";

/** The engine's display name, as the catalog serves it. */
const LABEL = defaultClientCatalog().engines.find((engine) => engine.id === ENGINE)?.client.displayName as string;

/** The published catalog with `grants` over the engine's own. */
const catalogWith = (grants: Parameters<typeof withGrants>[2]): ClientCatalog =>
  withGrants(defaultClientCatalog(), ENGINE, grants);

const AVAILABLE: OwnConnectionsKnown = { state: "answered", availability: { available: true, unmet: [] } };

const OWN: DatabaseConnection = {
  id: "own-pg",
  name: "Own",
  type: ENGINE,
  host: "db.example.com",
  port: 5432,
  user: "app",
  database: "app",
  createdAt: new Date(0),
};

interface PanelProps {
  readonly edit?: DatabaseConnection;
  readonly fromSeedFile?: boolean;
  readonly ownConnections?: OwnConnectionsKnown;
  readonly catalog?: ClientCatalog;
  readonly onConnect?: (connection: DatabaseConnection) => void;
}

/** The form the last render drew the panel over. */
let latestForm: ConnectionForm | undefined;

function Harness({ edit, fromSeedFile, ownConnections, onConnect }: Omit<PanelProps, "catalog">) {
  const form = useConnectionForm({
    isOpen: true,
    onClose: () => {},
    onConnect: onConnect ?? (() => {}),
    editConnection: edit ?? OWN,
    onTestConnection: async () => ({ success: true }),
  });
  useEffect(() => {
    latestForm = form;
  });
  return (
    <ConnectionAiAccess form={form} fromSeedFile={fromSeedFile ?? false} ownConnections={ownConnections ?? AVAILABLE} />
  );
}

/** The panel, opened. */
function renderOpen(props: PanelProps = {}) {
  const { catalog = catalogWith({ agentCredential: { form: "pair", supersededBy: [] } }), ...rest } = props;
  const rendered = render(<Harness {...rest} />, { catalog });
  fireEvent.click(screen.getByTestId("connection-ai-access-toggle"));
  return rendered;
}

const LABELS = ["Agent user", "Agent password", "Agent secret"];

/** The input type of each agent credential field: the user in clear text, the password and the secret masked. */
const INPUT_TYPES: Record<string, string> = {
  "Agent user": "text",
  "Agent password": "password",
  "Agent secret": "password",
};

/** The labels of the agent credential fields drawn, in their order. */
const drawnLabels = () => LABELS.filter((label) => screen.queryByLabelText(label) !== null);

/** Every text input and box in the panel. */
const controls = () => [...screen.getByTestId("connection-ai-access").querySelectorAll("input")] as HTMLInputElement[];

describe("ConnectionAiAccess", () => {
  test("is closed until its toggle is pressed", () => {
    render(<Harness />, { catalog: catalogWith({ agentCredential: { form: "pair", supersededBy: [] } }) });
    expect(screen.queryByTestId("connection-ai-access")).toBeNull();
    fireEvent.click(screen.getByTestId("connection-ai-access-toggle"));
    expect(screen.getByTestId("connection-ai-access")).toBeTruthy();
  });

  test.each([
    [null, []],
    [{ form: "pair", supersededBy: [] }, ["Agent user", "Agent password"]],
    [{ form: "dedicated-pair", supersededBy: [] }, ["Agent user", "Agent password"]],
    [{ form: "secret", supersededBy: [] }, ["Agent secret"]],
  ] as const)(
    "the agent credential grant %j draws %j, the password and the secret masked",
    (agentCredential, labels) => {
      renderOpen({ catalog: catalogWith({ agentCredential }) });
      expect(drawnLabels()).toEqual([...labels]);
      expect(labels.map((label) => (screen.getByLabelText(label) as HTMLInputElement).type)).toEqual(
        labels.map((label) => INPUT_TYPES[label]),
      );
    },
  );

  test("an engine that takes no agent credential says it reads under the connection's own login", () => {
    renderOpen({ catalog: catalogWith({ agentCredential: null }) });
    expect(screen.getByText(ownNoAgentCredentialSentence(LABEL))).toBeTruthy();
  });

  test("a held value the engine's form does not take is drawn with its refusal, so it can be cleared", () => {
    renderOpen({
      edit: { ...OWN, agentUser: "reader", agentPassword: ["held", "secret"].join("-") },
      catalog: catalogWith({ agentCredential: { form: "secret", supersededBy: [] } }),
    });
    expect(drawnLabels()).toEqual(["Agent user", "Agent secret"]);
    expect(screen.getByTestId("connection-ai-access-refusal-agentUser").textContent).toBe(
      `An agent credential on ${LABEL} is a secret alone. Clear Agent user in this connection's AI access.`,
    );
    fireEvent.change(screen.getByLabelText("Agent user"), { target: { value: "" } });
    expect(drawnLabels()).toEqual(["Agent secret"]);
    expect(screen.queryByTestId("connection-ai-access-refusal-agentUser")).toBeNull();
  });

  test("a ticked connection its engine lets MCP read only under an agent credential says so while it sets none", () => {
    const required = catalogWith({
      agentCredential: { form: "dedicated-pair", supersededBy: [] },
      agentCredentialRequired: true,
    });
    renderOpen({ edit: { ...OWN, mcp: true }, catalog: required });
    const mcpRefusal = () => screen.queryByTestId("connection-ai-access-mcp-refusal")?.textContent ?? null;
    expect(mcpRefusal()).toBe(ownMcpCredentialRequiredSentence(LABEL));
    fireEvent.change(screen.getByLabelText("Agent user"), { target: { value: "reader" } });
    expect(mcpRefusal()).toBeNull();
    fireEvent.change(screen.getByLabelText("Agent user"), { target: { value: "" } });
    expect(mcpRefusal()).toBe(ownMcpCredentialRequiredSentence(LABEL));
    fireEvent.click(screen.getByTestId("connection-ai-access-mcp"));
    expect(mcpRefusal()).toBeNull();
  });

  test("a ticked connection with no agent credential is not refused where its engine does not require one", () => {
    renderOpen({ edit: { ...OWN, mcp: true }, catalog: catalogWith({ agentCredentialRequired: false }) });
    expect(screen.queryByTestId("connection-ai-access-mcp-refusal")).toBeNull();
  });

  test("available: the state line says what this server allows for a user's own connections", () => {
    renderOpen();
    expect(screen.getByTestId("connection-ai-access-state").textContent).toBe(OWN_CONNECTIONS_AVAILABLE_SENTENCE);
  });

  test("unavailable: every unmet condition is named, and the controls stay editable", () => {
    renderOpen({
      ownConnections: {
        state: "answered",
        availability: { available: false, unmet: ["STORAGE_LOCAL", "SWITCH_OFF"] },
      },
    });
    const sentences = [...screen.getByTestId("connection-ai-access-state").querySelectorAll("p")].map(
      (line) => line.textContent,
    );
    expect(sentences).toEqual([
      ownConnectionsUnavailableSentence("STORAGE_LOCAL"),
      ownConnectionsUnavailableSentence("SWITCH_OFF"),
    ]);
    expect(controls().length).toBe(3);
    expect(controls().map((control) => control.disabled)).toEqual([false, false, false]);
  });

  test("an unread policy is named, and the controls stay editable", () => {
    renderOpen({ ownConnections: { state: "unread" } });
    expect(screen.getByTestId("connection-ai-access-state").textContent).toBe(
      ownConnectionsUnavailableSentence("POLICY_UNREAD"),
    );
    expect(controls().map((control) => control.disabled)).toEqual([false, false, false]);
  });

  test("before the first policy read settles no state line is drawn, and the controls stay editable", () => {
    renderOpen({ ownConnections: { state: "pending" } });
    expect(screen.queryByTestId("connection-ai-access-state")).toBeNull();
    expect(screen.queryByText(ownConnectionsUnavailableSentence("POLICY_UNREAD"))).toBeNull();
    expect(controls().map((control) => control.disabled)).toEqual([false, false, false]);
  });

  test("a connection from the seed file shows one line and no controls", () => {
    renderOpen({ fromSeedFile: true });
    const panel = screen.getByTestId("connection-ai-access");
    expect(panel.textContent).toBe(SEED_CONNECTION_AI_ACCESS_SENTENCE);
    expect(panel.querySelectorAll("input").length).toBe(0);
  });

  test("a half pair is refused under its field in the owner's words, and the form still saves the connection", async () => {
    const onConnect = mock((_connection: DatabaseConnection) => {});
    renderOpen({ onConnect });
    fireEvent.change(screen.getByLabelText("Agent user"), { target: { value: "reader" } });
    expect(screen.getByTestId("connection-ai-access-refusal-agentUser").textContent).toBe(
      ownAgentCredentialSentence(
        { rule: "half-pair", field: "agentUser", missing: "agentPassword" },
        LABEL,
        [],
        "pair",
      ),
    );
    expect(screen.queryByTestId("connection-ai-access-refusal-agentPassword")).toBeNull();
    await act(async () => {
      await latestForm?.handleConnect();
    });
    expect(onConnect.mock.calls.map(([saved]) => saved.agentUser)).toEqual(["reader"]);
  });

  test("a refusal of a field the panel does not draw is named below the fields", () => {
    const pair = catalogWith({ agentCredential: { form: "pair", supersededBy: [] } });
    renderOpen({
      edit: { ...OWN, connectionString: "postgres://db.example.com/app", agentUser: "reader" },
      catalog: withClientConnection(pair, ENGINE, { connection: { dialogOffersUri: true } }),
    });
    const separate = ["host", "port", "user", "password", "database"];
    expect(screen.getByTestId("connection-ai-access-refusal-connectionString").textContent).toBe(
      ownAgentCredentialSentence(
        { rule: "beside-connection-string", field: "connectionString" },
        LABEL,
        separate,
        "pair",
      ),
    );
  });

  test("a secret beside the connection's user is refused naming the Agent secret box the panel draws", () => {
    renderOpen({
      edit: { ...OWN, agentPassword: ["held", "secret"].join("-") },
      catalog: catalogWith({ agentCredential: { form: "secret", supersededBy: [] } }),
    });
    expect(drawnLabels()).toEqual(["Agent secret"]);
    expect(screen.getByTestId("connection-ai-access-refusal-agentPassword").textContent).toBe(
      `${LABEL} signs in with this connection's user beside the agent's secret, which has no read-only form. Remove the user from this connection, or clear Agent secret in this connection's AI access.`,
    );
  });

  test.each(["pair", "dedicated-pair"] as const)(
    "a stored %s agent user that is not text is named as the server names it, and can be entered again",
    (form) => {
      renderOpen({
        edit: { ...OWN, agentUser: 7 as unknown as string, agentPassword: ["x", "y"].join("-") },
        catalog: catalogWith({ agentCredential: { form, supersededBy: [] } }),
      });
      expect(screen.getByTestId("connection-ai-access-refusal-agentUser").textContent).toBe(
        ownAgentFieldNotTextSentence("agentUser", form),
      );
      expect(screen.queryByTestId("connection-ai-access-refusal-agentPassword")).toBeNull();
      fireEvent.change(screen.getByLabelText("Agent user"), { target: { value: "reader" } });
      expect(latestForm?.agentUser).toBe("reader");
      expect(screen.queryByTestId("connection-ai-access-refusal-agentUser")).toBeNull();
    },
  );

  test("ticking Expose to MCP clients sets the form's mcp", () => {
    renderOpen();
    const box = screen.getByTestId("connection-ai-access-mcp") as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(latestForm?.mcp).toBe(true);
    expect(box.checked).toBe(true);
  });

  test("typing a secret sets the form's agent password", () => {
    renderOpen({ catalog: catalogWith({ agentCredential: { form: "secret", supersededBy: [] } }) });
    fireEvent.change(screen.getByLabelText("Agent secret"), { target: { value: "s3" } });
    expect(latestForm?.agentPassword).toBe("s3");
  });

  test("an engine that offers no agent read, needs read roots or is not offered to MCP says so", () => {
    const grants = { agentExecution: false, readRootsRequired: true, exposable: false } as const;
    renderOpen({ catalog: catalogWith({ ...grants, agentCredential: { form: "pair", supersededBy: [] } }) });
    const lines = [...screen.getByTestId("connection-ai-access-engine").querySelectorAll("p")].map(
      (line) => line.textContent,
    );
    expect(lines).toEqual([...ownEngineLimitSentences(LABEL, grants)]);
    expect(lines.length).toBe(3);
  });

  test("an engine with no limit draws no limit line", () => {
    renderOpen({
      catalog: catalogWith({
        agentExecution: true,
        readRootsRequired: false,
        exposable: true,
        agentCredential: { form: "pair", supersededBy: [] },
      }),
    });
    expect(screen.queryByTestId("connection-ai-access-engine")).toBeNull();
  });
});
