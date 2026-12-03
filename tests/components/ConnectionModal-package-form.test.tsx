import "../setup-dom";

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";

import { ConnectionModal } from "@/components/ConnectionModal";
import { CONNECTION_IMPORT_ACTION_ID } from "@/components/ConnectionImportPanel";
import { expectNoBundledRows } from "../helpers/bundled-rows";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { withDialogFacts } from "../helpers/package-catalog";
import { plantedClientCatalog } from "../helpers/planted-client-catalog";

/**
 * The connection dialog over a provider package's engine, through the real dialog, the real form hook and the real
 * composer, with nothing mocked: choosing the planted engine (`withDialogFacts` in tests/helpers/package-catalog.ts)
 * draws exactly the form its catalog entry declares, and none of the functions it names by the names Studio's own
 * engines use (docs/providers/CONTRACT.md, clause M-32).
 */

// The dialog's banners animate in; happy-dom cancels an animation still running when the test ends.
MotionGlobalConfig.skipAnimations = true;

afterEach(cleanup);

const CATALOG = plantedClientCatalog(["acmeform"], [], { acmeform: withDialogFacts }).client;

function chooseAcmeForm(): void {
  render(
    <ConnectionModal
      isOpen
      onClose={() => {}}
      onConnect={() => {}}
      onTestConnection={async () => ({ success: true })}
    />,
    { catalog: CATALOG },
  );
  fireEvent.click(screen.getByRole("button", { name: "Acme Form" }));
}

function input(id: string): HTMLInputElement {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`no #${id} drawn`);
  return element as HTMLInputElement;
}

/** The ids of the drawn field boxes of the form body, in document order. */
function drawnBoxes(): string[] {
  return Array.from(screen.getByRole("dialog").querySelectorAll("input[id], textarea[id], select[id]"))
    .map((element) => element.id)
    .filter((id) =>
      ["host", "port", "user", "password", "privateKey", "saslMechanism", "database", "serviceName"].includes(id),
    );
}

describe("ConnectionModal: a provider package's engine", () => {
  test("choosing a package engine draws its form and logs nothing", () => {
    // The engine has no row in any table of bundled rows: the dialog draws it from its catalog entry alone.
    expectNoBundledRows("acmeform");
    const errors = spyOn(console, "error");
    try {
      chooseAcmeForm();
      expect(input("host").value).toBe("acme.example");
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  test("the form draws a package engine's declared fields, labels, hints, placeholders and choices", async () => {
    chooseAcmeForm();
    const select = document.getElementById("saslMechanism") as HTMLSelectElement;
    const choices = Array.from(select.options).map((option) => option.textContent);
    expect(choices).toEqual(["None", "Shared secret", "Key file"]);
    fireEvent.change(select, { target: { value: "secret" } });
    expect(drawnBoxes()).toEqual(["host", "port", "saslMechanism", "user", "password", "database"]);
    expect(input("host").value).toBe("acme.example");
    expect(input("host").placeholder).toBe("acme.example");
    expect(input("port").value).toBe("7443");
    expect(screen.getByText("Vault")).toBeDefined();
    expect(screen.getByText("Shared secret", { selector: "label" })).toBeDefined();
    expect(input("database").placeholder).toBe("main");
    expect(screen.getByTestId("database-hint").textContent).toBe("The vault every statement opens.");
    expect(screen.getByTestId("host-hint").textContent).toBe("The Acme server's host name.");
    expect(screen.queryByText("Realm")).toBeNull();

    fireEvent.change(select, { target: { value: "keyfile" } });
    expect(drawnBoxes()).toEqual(["host", "port", "saslMechanism", "user", "privateKey", "database"]);
    expect(screen.getByText("Key file", { selector: "label" })).toBeDefined();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    });
    // An Advanced field is the compact box, which has no id of its own: its declared label is what it draws.
    expect(screen.getByText("Realm")).toBeDefined();
  });

  test("a select left at None draws the fields its declared absent value shows, as the save reads it", () => {
    chooseAcmeForm();
    expect((document.getElementById("saslMechanism") as HTMLSelectElement).value).toBe("");
    expect(drawnBoxes()).toEqual(["host", "port", "saslMechanism", "user", "password", "database"]);
  });

  test("an https address in the Host box presses a TLS mode the engine declares", () => {
    chooseAcmeForm();
    fireEvent.input(input("host"), {
      target: { value: "https://vault.acme.example:9443" },
      inputType: "insertFromPaste",
    });
    // The panel opens for the raised mode, and its hint is the chosen mode's.
    expect(screen.getByTestId("ssl-mode-hint").textContent).toBe(
      "Encrypts and verifies the chain against the CA certificate below, and that it names the host you typed.",
    );
  });

  test("the SSL panel offers exactly the engine's declared TLS modes", () => {
    chooseAcmeForm();
    fireEvent.click(screen.getByRole("button", { name: /SSL \/ TLS/ }));
    for (const mode of ["disable", "verify-full"]) expect(screen.getByRole("button", { name: mode })).toBeDefined();
    for (const mode of ["require", "verify-system", "verify-ca"]) {
      expect(screen.queryByRole("button", { name: mode })).toBeNull();
    }
  });

  test("a pasted address in the Host box is split by the engine's declared schemes", () => {
    chooseAcmeForm();
    const host = input("host");
    fireEvent.input(host, { target: { value: "https://vault.acme.example:9443" }, inputType: "insertFromPaste" });
    expect(input("host").value).toBe("vault.acme.example");
    expect(input("port").value).toBe("9443");
  });

  test("the Host box draws the declared static hint and no derived one, and no import is offered", () => {
    chooseAcmeForm();
    for (const text of ["myorg-myaccount", "acme.example", ""]) {
      fireEvent.change(input("host"), { target: { value: text } });
      expect(screen.getByTestId("host-hint").textContent).toBe("The Acme server's host name.");
    }
    expect(screen.queryByTestId(CONNECTION_IMPORT_ACTION_ID)).toBeNull();
    expect(screen.queryByText("Import Acme profile")).toBeNull();
  });
});

/**
 * A provider package's engine addressed by its Host box alone: its form lists no port and declares no host default, so
 * the dialog draws no port box and puts no generic host into the box; an engine addressed by host and port, chosen
 * after it, gets its declared port and the generic host default back.
 */
describe("ConnectionModal: a provider package's engine whose form lists no port", () => {
  const catalog = plantedClientCatalog(["acmeendpoint", "acmeaddressed"], [], {
    acmeendpoint: (engine) => {
      (engine as Record<string, unknown>).displayName = "Acme Endpoint";
      engine.connection.fields = (engine.connection.fields as string[]).filter((field) => field !== "port");
      engine.connection.defaults = {};
    },
    acmeaddressed: (engine) => {
      (engine as Record<string, unknown>).displayName = "Acme Addressed";
      engine.connection.defaults = { port: 7443 };
    },
  }).client;

  function choose(name: string): void {
    fireEvent.click(screen.getByRole("button", { name }));
  }

  test("draws no port box, and does not pre-fill the Host box with a generic host default", () => {
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog });
    choose("Acme Endpoint");

    expect(document.getElementById("port")).toBeNull();
    expect(input("host").value).toBe("");
  });

  test("an engine addressed by host and port keeps both, and the host default comes back", () => {
    render(<ConnectionModal isOpen onClose={() => {}} onConnect={() => {}} />, { catalog });
    choose("Acme Endpoint");
    expect(input("host").value).toBe("");

    choose("Acme Addressed");
    expect(input("host").value).toBe("localhost");
    expect(input("port").value).toBe("7443");
  });
});
