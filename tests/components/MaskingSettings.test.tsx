import "../setup-dom";
import { mockToastSuccess, mockToastError } from "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import { mock } from "bun:test";
import {
  DEFAULT_MASKING_CONFIG,
  detectSensitiveColumnsFromConfig,
  type MaskingConfig,
  type MaskingPolicyResponse,
} from "@/lib/data-masking";

const mockConfig: MaskingConfig = {
  enabled: true,
  patterns: [
    {
      id: "p1",
      name: "Email",
      maskType: "email" as const,
      columnPatterns: ["email"],
      enabled: true,
      isBuiltin: true,
    },
    {
      id: "p2",
      name: "Phone",
      maskType: "phone" as const,
      columnPatterns: ["phone"],
      enabled: false,
      isBuiltin: false,
    },
  ],
  roleSettings: {
    admin: { canToggle: true, canReveal: true },
    user: { canToggle: false, canReveal: false },
  },
};

const realDefaults = DEFAULT_MASKING_CONFIG;
const presetConfig = structuredClone(realDefaults);
const detectColumns = detectSensitiveColumnsFromConfig;

const mockFetchMaskingPolicy = mock(async (): Promise<MaskingPolicyResponse> => ({
  policy: structuredClone(mockConfig),
  writable: true,
  source: "server",
}));

const mockUpdateMaskingPolicy = mock(async (policy: MaskingConfig): Promise<MaskingPolicyResponse> => ({
  policy: structuredClone(policy),
  writable: true,
  source: "server",
}));

mock.module("@/lib/masking-policy-client", () => ({
  fetchMaskingPolicy: mockFetchMaskingPolicy,
  updateMaskingPolicy: mockUpdateMaskingPolicy,
}));

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { render, fireEvent, within, cleanup, act, waitFor } from "@testing-library/react";
import React from "react";

import { MaskingSettings } from "@/components/MaskingSettings";

async function renderLoaded() {
  const rendered = render(<MaskingSettings />);
  await waitFor(() => {
    expect(rendered.container.textContent).not.toContain("Loading masking policy");
  });
  return rendered;
}

describe("MaskingSettings", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockFetchMaskingPolicy.mockClear();
    mockUpdateMaskingPolicy.mockClear();
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
    mockFetchMaskingPolicy.mockImplementation(async () => ({
      policy: structuredClone(mockConfig),
      writable: true,
      source: "server",
    }));
    mockUpdateMaskingPolicy.mockImplementation(async (policy: MaskingConfig) => ({
      policy: structuredClone(policy),
      writable: true,
      source: "server",
    }));
  });

  test('renders "Data Masking Settings" title and global enable toggle in server mode', async () => {
    const { container } = await renderLoaded();
    const view = within(container);
    expect(view.queryByText("Data Masking Settings")).not.toBeNull();
    expect(view.queryByText("Enable Data Masking Globally")).not.toBeNull();
    expect(container.textContent).toContain("Applies to all users in this deployment");
    expect(container.textContent).toContain("API responses still return full values");
    expect(view.queryByText("Read-only")).toBeNull();
  });

  test("renders existing patterns, badges, column patterns, role permissions, and preview", async () => {
    const { container } = await renderLoaded();
    const view = within(container);

    expect(view.queryByText("Email")).not.toBeNull();
    expect(view.queryByText("Phone")).not.toBeNull();
    expect(view.queryByText("builtin")).not.toBeNull();
    expect(view.queryByText("Role Permissions")).not.toBeNull();
    expect(view.queryByText("Admin")).not.toBeNull();
    expect(view.queryByText("User")).not.toBeNull();
    expect(view.getAllByText("Can toggle")).toHaveLength(2);
    expect(view.getAllByText("Can reveal")).toHaveLength(2);
    expect(view.queryByText("Preview")).not.toBeNull();
    expect(container.textContent).toContain("email");
    expect(container.textContent).toContain("phone");
    expect(container.textContent).toContain("j*******@e**********");

    const switches = container.querySelectorAll('button[role="switch"]');
    expect(switches.length).toBe(7);
    expect(container.querySelectorAll(".lucide-pencil").length).toBe(2);
  });

  test("shows Unsaved changes banner when global toggle changes, Discard reverts, and Save persists", async () => {
    const { container } = await renderLoaded();
    const view = within(container);

    const saveButton = view.getByRole("button", { name: "Save Config" }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    expect(view.queryByText(/Unsaved changes/)).toBeNull();

    const globalSwitch = view.getByLabelText("Enable Data Masking Globally");
    fireEvent.click(globalSwitch);

    expect(view.queryByText(/Unsaved changes/)).not.toBeNull();
    expect(saveButton.disabled).toBe(false);
    expect(mockUpdateMaskingPolicy).not.toHaveBeenCalled();

    // Discard reverts the toggle and clears the unsaved banner
    fireEvent.click(view.getByRole("button", { name: "Discard" }));
    expect(view.queryByText(/Unsaved changes/)).toBeNull();
    expect(saveButton.disabled).toBe(true);
    expect(globalSwitch.getAttribute("data-state")).toBe("checked");

    // Toggle off again and Save
    fireEvent.click(globalSwitch);
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(mockUpdateMaskingPolicy).toHaveBeenCalledTimes(1);
    });
    expect(mockUpdateMaskingPolicy.mock.calls[0][0].enabled).toBe(false);
    expect(mockToastSuccess).toHaveBeenCalledWith("Masking configuration saved");
    await waitFor(() => {
      expect(view.queryByText(/Unsaved changes/)).toBeNull();
    });
  });

  test("shows error toast and keeps unsaved state if Save fails", async () => {
    mockUpdateMaskingPolicy.mockImplementationOnce(async () => {
      throw new Error("Database write failed");
    });

    const { container } = await renderLoaded();
    const view = within(container);

    fireEvent.click(view.getByLabelText("Enable Data Masking Globally"));
    fireEvent.click(view.getByRole("button", { name: "Save Config" }));

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith("Database write failed");
    });
    expect(view.queryByText(/Unsaved changes/)).not.toBeNull();
  });

  test("Reset Defaults stages DEFAULT_MASKING_CONFIG in the draft and waits for Save Config", async () => {
    const { container } = await renderLoaded();
    const view = within(container);

    fireEvent.click(view.getByRole("button", { name: "Reset Defaults" }));
    expect(mockUpdateMaskingPolicy).not.toHaveBeenCalled();
    expect(view.queryByText(/Unsaved changes/)).not.toBeNull();

    // Discard restores the previously saved configuration without calling the API
    fireEvent.click(view.getByRole("button", { name: "Discard" }));
    expect(view.queryByText(/Unsaved changes/)).toBeNull();
    expect(mockUpdateMaskingPolicy).not.toHaveBeenCalled();

    // Reset again and explicitly Save Config to persist defaults
    fireEvent.click(view.getByRole("button", { name: "Reset Defaults" }));
    fireEvent.click(view.getByRole("button", { name: "Save Config" }));
    await waitFor(() => {
      expect(mockUpdateMaskingPolicy).toHaveBeenCalledTimes(1);
    });
    expect(mockUpdateMaskingPolicy.mock.calls[0][0]).toEqual(DEFAULT_MASKING_CONFIG);
    expect(mockToastSuccess).toHaveBeenCalledWith("Masking configuration saved");
  });

  test("shows load error with Retry button and recovers when retry succeeds", async () => {
    mockFetchMaskingPolicy
      .mockImplementationOnce(async () => {
        throw new Error("Policy service unavailable");
      })
      .mockImplementationOnce(async () => {
        throw new Error("Still unavailable");
      });

    const { container } = await renderLoaded();
    const view = within(container);
    expect(view.queryByText("Policy service unavailable")).not.toBeNull();

    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(view.queryByText("Still unavailable")).not.toBeNull();
    });

    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(view.queryByText("Enable Data Masking Globally")).not.toBeNull();
    });
  });

  // ── Zero-config (local) read-only mode ────────────────────────────────────

  test("renders read-only mode for built-in defaults in zero-config (local) storage", async () => {
    mockFetchMaskingPolicy.mockImplementation(async () => ({
      policy: structuredClone(mockConfig),
      writable: false,
      source: "default",
    }));

    const { container } = await renderLoaded();
    const view = within(container);

    expect(view.queryByText("Read-only")).not.toBeNull();
    const banner = view.getByRole("status");
    expect(banner.textContent).toContain("MASKING_POLICY_PATH");
    expect(banner.textContent).toContain("STORAGE_PROVIDER");

    // No mutating controls are offered in read-only mode
    expect(view.queryByRole("button", { name: "Save Config" })).toBeNull();
    expect(view.queryByRole("button", { name: "Reset Defaults" })).toBeNull();
    expect(view.queryByRole("button", { name: "Add Pattern" })).toBeNull();
    expect(container.querySelectorAll(".lucide-pencil").length).toBe(0);
    expect(container.querySelectorAll("button.text-danger").length).toBe(0);

    // Every switch is disabled
    const switches = Array.from(container.querySelectorAll('button[role="switch"]')) as HTMLButtonElement[];
    expect(switches.length).toBe(7);
    for (const sw of switches) {
      expect(sw.disabled).toBe(true);
    }
  });

  test("renders read-only mode showing MASKING_POLICY_PATH when loaded from file", async () => {
    mockFetchMaskingPolicy.mockImplementation(async () => ({
      policy: structuredClone(mockConfig),
      writable: false,
      source: "file",
      filePath: "/etc/libredb/masking.yaml",
    }));

    const { container } = await renderLoaded();
    const view = within(container);

    expect(view.queryByText("Read-only")).not.toBeNull();
    const banner = view.getByRole("status");
    expect(banner.textContent).toContain("/etc/libredb/masking.yaml");
    expect(banner.textContent).toContain("restart Studio");
    expect(view.queryByRole("button", { name: "Save Config" })).toBeNull();
  });

  // ── Pattern & role toggles, delete, add, edit, presets ────────────────────

  test("toggling pattern and role switches updates draft state", async () => {
    const { container } = await renderLoaded();
    const switches = container.querySelectorAll('button[role="switch"]');
    // Order: global(0), admin-toggle(1), admin-reveal(2), user-toggle(3), user-reveal(4), email(5), phone(6)
    fireEvent.click(switches[1]);
    expect(switches[1].getAttribute("data-state")).toBe("unchecked");
    fireEvent.click(switches[2]);
    expect(switches[2].getAttribute("data-state")).toBe("unchecked");
    fireEvent.click(switches[3]);
    expect(switches[3].getAttribute("data-state")).toBe("checked");
    fireEvent.click(switches[4]);
    expect(switches[4].getAttribute("data-state")).toBe("checked");
    fireEvent.click(switches[5]);
    expect(switches[5].getAttribute("data-state")).toBe("unchecked");
    fireEvent.click(switches[6]);
    expect(switches[6].getAttribute("data-state")).toBe("checked");
  });

  test("delete button only appears on non-builtin patterns and removes it", async () => {
    const { container } = await renderLoaded();
    const view = within(container);

    const deleteButtons = container.querySelectorAll("button.text-danger");
    expect(deleteButtons.length).toBe(1);
    fireEvent.click(deleteButtons[0]);

    expect(view.queryByText("Phone")).toBeNull();
    expect(view.queryByText("Email")).not.toBeNull();
  });

  test.each(["Email", "Phone", "Credit Card", "SSN"])(
    "prefills an editable %s preset before creating a pattern",
    async (name) => {
      const preset = presetConfig.patterns.find((pattern) => pattern.name === name)!;
      const { container, baseElement } = await renderLoaded();
      const view = within(container);
      fireEvent.click(view.getByText("Add Pattern"));
      fireEvent.click(within(baseElement).getByRole("button", { name: `Use ${preset.name} preset` }));

      expect((within(baseElement).getByLabelText("Name") as HTMLInputElement).value).toBe(preset.name);
      expect((within(baseElement).getByLabelText("Column Patterns (one per line)") as HTMLTextAreaElement).value).toBe(
        preset.columnPatterns.join("\n"),
      );
      expect(mockUpdateMaskingPolicy).not.toHaveBeenCalled();

      fireEvent.click(within(baseElement).getByRole("button", { name: "Save" }));
      fireEvent.click(view.getByRole("button", { name: "Save Config" }));

      await waitFor(() => {
        expect(mockUpdateMaskingPolicy).toHaveBeenCalledTimes(1);
      });
      const saved = mockUpdateMaskingPolicy.mock.calls[0][0];
      const added = saved.patterns.at(-1)!;
      expect(added).toMatchObject({
        name: preset.name,
        maskType: preset.maskType,
        columnPatterns: preset.columnPatterns,
        enabled: true,
        isBuiltin: false,
      });
      expect(added.id).not.toBe(preset.id);
    },
  );

  test("adapting a preset from the real defaults masks a new column without shadowing the builtin", async () => {
    mockFetchMaskingPolicy.mockImplementation(async () => ({
      policy: structuredClone(presetConfig),
      writable: true,
      source: "server",
    }));

    const { container, baseElement } = await renderLoaded();
    const view = within(container);
    fireEvent.click(view.getByText("Add Pattern"));
    fireEvent.click(within(baseElement).getByRole("button", { name: "Use Email preset" }));
    fireEvent.change(within(baseElement).getByLabelText("Name"), { target: { value: "Billing contact" } });
    fireEvent.change(within(baseElement).getByLabelText("Column Patterns (one per line)"), {
      target: { value: "billing_contact" },
    });
    fireEvent.click(within(baseElement).getByRole("button", { name: "Save" }));
    fireEvent.click(view.getByRole("button", { name: "Save Config" }));

    await waitFor(() => {
      expect(mockUpdateMaskingPolicy).toHaveBeenCalledTimes(1);
    });
    const saved = mockUpdateMaskingPolicy.mock.calls[0][0];
    const matches = detectColumns(["email", "billing_contact"], saved);
    expect(matches.get("email")?.id).toBe("builtin-email");
    expect(matches.get("billing_contact")?.isBuiltin).toBe(false);
  });

  test("dialog validation rejects empty name or empty patterns, and cancel discards draft", async () => {
    const { container, baseElement } = await renderLoaded();
    fireEvent.click(within(container).getByText("Add Pattern"));

    const saveBtn = within(baseElement)
      .getAllByText("Save")
      .find((el) => el.closest('[data-slot="dialog-content"]'))!;
    fireEvent.click(saveBtn);
    expect(mockToastError).toHaveBeenCalledWith("Pattern name is required");

    const nameInput = baseElement.querySelector('input[placeholder="Pattern name"]') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "Test Pattern" } });
    fireEvent.click(saveBtn);
    expect(mockToastError).toHaveBeenCalledWith("At least one column pattern is required");

    const cancelBtn = within(baseElement)
      .getAllByText("Cancel")
      .find((el) => el.closest('[data-slot="dialog-content"]'))!;
    fireEvent.click(cancelBtn);
    expect(within(container).queryByText("Test Pattern")).toBeNull();
  });

  test("editing an existing pattern and custom mask string updates and saves it", async () => {
    mockFetchMaskingPolicy.mockImplementation(async () => ({
      policy: {
        ...structuredClone(mockConfig),
        patterns: [
          {
            id: "p3",
            name: "Badge",
            maskType: "custom",
            customMask: "###",
            columnPatterns: ["badge"],
            enabled: true,
            isBuiltin: false,
          },
          structuredClone(mockConfig.patterns[0]),
        ],
      },
      writable: true,
      source: "server",
    }));

    const { container, baseElement } = await renderLoaded();
    fireEvent.click(container.querySelector(".lucide-pencil")!.closest("button")!);

    const customInput = within(baseElement).getByLabelText("Custom Mask String") as HTMLInputElement;
    expect(customInput.value).toBe("###");
    fireEvent.change(customInput, { target: { value: "XX" } });
    fireEvent.change(within(baseElement).getByLabelText("Name"), { target: { value: "Staff Badge" } });

    const saveBtn = within(baseElement)
      .getAllByText("Save")
      .find((el) => el.closest('[data-slot="dialog-content"]'))!;
    fireEvent.click(saveBtn);
    fireEvent.click(within(container).getByRole("button", { name: "Save Config" }));

    await waitFor(() => {
      expect(mockUpdateMaskingPolicy).toHaveBeenCalledTimes(1);
    });
    expect(mockUpdateMaskingPolicy.mock.calls[0][0].patterns[0]).toMatchObject({
      id: "p3",
      name: "Staff Badge",
      customMask: "XX",
    });
  });

  test("a11y semantics: role switches and dialog fields carry accessible names", async () => {
    const { container, baseElement, getByLabelText } = await renderLoaded();
    expect(getByLabelText("Enable Data Masking Globally")).not.toBeNull();
    expect(getByLabelText("Admin can toggle")).not.toBeNull();
    expect(getByLabelText("Admin can reveal")).not.toBeNull();
    expect(getByLabelText("User can toggle")).not.toBeNull();
    expect(getByLabelText("User can reveal")).not.toBeNull();

    act(() => {
      fireEvent.click(within(container).getByText("Add Pattern"));
    });
    const body = within(baseElement);
    expect(body.getByLabelText("Name")).not.toBeNull();
    expect(body.getByLabelText("Mask Type")).not.toBeNull();
    expect(body.getByLabelText("Column Patterns (one per line)")).not.toBeNull();
  });
});
