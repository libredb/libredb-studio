import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import { defaultClientCatalog, renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { withGrants } from "../helpers/planted-client-catalog";
import { ConnectionAiAccess } from "@/components/agent/ConnectionAiAccess";
import { ConnectionModal } from "@/components/ConnectionModal";
import { DEFAULT_MASKING_CONFIG } from "@/lib/data-masking";
import { ownAgentCredentialSentence } from "@/lib/own-connections/sentences";
import type { DatabaseConnection } from "@/lib/types";

/**
 * The AI access panel inside the real connection dialog (#3632), through the real form hook, handed in as the
 * standalone app's shell hands it (src/components/studio/StudioOverlays.tsx): a refusal of the agent credential is drawn
 * under its field and never holds back the dialog's Save.
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

const ENGINE = "postgres";

/** The engine's display name, as the catalog serves it. */
const LABEL = defaultClientCatalog().engines.find((engine) => engine.id === ENGINE)?.client.displayName as string;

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

describe("ConnectionModal with the AI access panel", () => {
  test("a half pair refused in the panel leaves Save enabled, and pressing it saves the connection", async () => {
    const onConnect = mock((_connection: DatabaseConnection) => {});
    render(
      <ConnectionModal
        isOpen
        onClose={() => {}}
        onConnect={onConnect}
        editConnection={OWN}
        onTestConnection={async () => ({ success: true })}
        aiAccessPanel={(form) => (
          <ConnectionAiAccess
            form={form}
            fromSeedFile={false}
            ownConnections={{ state: "answered", availability: { available: true, unmet: [] } }}
            readMasking={() => DEFAULT_MASKING_CONFIG}
          />
        )}
      />,
      { catalog: withGrants(defaultClientCatalog(), ENGINE, { agentCredential: { form: "pair", supersededBy: [] } }) },
    );
    fireEvent.click(screen.getByTestId("connection-ai-access-toggle"));
    fireEvent.change(screen.getByLabelText("Agent user"), { target: { value: "reader" } });
    expect(screen.getByTestId("connection-ai-access-refusal-agentUser").textContent).toBe(
      ownAgentCredentialSentence(
        { rule: "half-pair", field: "agentUser", missing: "agentPassword" },
        LABEL,
        [],
        "pair",
      ),
    );
    const save = screen.getByRole("button", { name: "Save Changes" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(save);
    });
    await waitFor(() => expect(onConnect).toHaveBeenCalledTimes(1));
    expect(onConnect.mock.calls.map(([saved]) => [saved.id, saved.agentUser])).toEqual([["own-pg", "reader"]]);
  });
});
