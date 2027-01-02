import "../../setup-dom";

/**
 * The login hero (src/components/login/hero-proof.tsx) and the wire-compatible line
 * (src/components/login/wire-compatible-line.tsx) draw the engine facts the login page's server component composes from
 * the served records (`loginCatalogFacts` in src/lib/catalog/served-client-catalog.ts) and passes as props, so neither
 * reaches the grant reader or the bundled engine lists. The facts here are fixed values no catalog holds, so a figure
 * drawn from anything but the props fails.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { HeroProof, heroClaims } from "@/components/login/hero-proof";
import { WireCompatibleLine } from "@/components/login/wire-compatible-line";
import type { LoginCatalogFacts } from "@/lib/catalog/client-catalog";
import { valueImportClosure } from "../../helpers/value-import-closure";

const FACTS: LoginCatalogFacts = {
  databaseEngines: 5,
  agentExecutionEngines: 3,
  wireCompatibleNames: ["Acme Wire One", "Acme Wire Two"],
  showcase: [],
};

afterEach(() => {
  cleanup();
});

describe("login hero props", () => {
  test("the hero reads the engines agent mode executes on from its props", () => {
    const { getByTestId } = render(<HeroProof catalog={FACTS} />);
    const figure = getByTestId("hero-proof").textContent ?? "";
    expect(figure).toContain("5database engines");
    expect(getByTestId("agent-claim").textContent).toContain("runs read-only on 3 engines");

    const claims = heroClaims(FACTS);
    expect(claims.map(({ key }) => key)).toEqual(["engines", "channels", "agent"]);
    expect(claims.find(({ key }) => key === "engines")?.value).toBe(5);
    expect(claims.find(({ key }) => key === "agent")?.detail).toContain("runs read-only on 3 engines");
  });

  test("the wire-compatible line draws the names its props hold", () => {
    for (const variant of ["desktop", "mobile"] as const) {
      const { getByTestId } = render(<WireCompatibleLine variant={variant} names={FACTS.wireCompatibleNames} />);
      const line = getByTestId(`wire-compatible-${variant}`);
      expect(line.textContent).toContain("Plus 2 wire-compatible engines");
      expect([...line.querySelectorAll("[data-relative-name]")].map((node) => node.textContent)).toEqual([
        "Acme Wire One",
        "Acme Wire Two",
      ]);
      cleanup();
    }
  });

  test("the claims count one engine in the singular, and none and two in the plural", () => {
    const claimsOf = (count: number) => {
      const claims = heroClaims({ ...FACTS, databaseEngines: count, agentExecutionEngines: count });
      const engines = claims.find(({ key }) => key === "engines");
      return [
        `${engines?.value} ${engines?.unit}`,
        claims
          .find(({ key }) => key === "agent")
          ?.detail.split(": ")
          .at(-1),
      ];
    };
    expect(claimsOf(0)).toEqual(["0 database engines", "runs read-only on 0 engines"]);
    expect(claimsOf(1)).toEqual(["1 database engine", "runs read-only on 1 engine"]);
    expect(claimsOf(2)).toEqual(["2 database engines", "runs read-only on 2 engines"]);
  });

  test("the wire-compatible line is not drawn without a name, and counts one in the singular", () => {
    for (const variant of ["desktop", "mobile"] as const) {
      const { container, rerender } = render(<WireCompatibleLine variant={variant} names={[]} />);
      expect(container.innerHTML).toBe("");
      rerender(<WireCompatibleLine variant={variant} names={["Acme Wire One"]} />);
      expect(container.textContent).toBe("Plus 1 wire-compatible engine, measured on a live instance: Acme Wire One.");
      rerender(<WireCompatibleLine variant={variant} names={FACTS.wireCompatibleNames} />);
      expect(container.textContent).toBe(
        "Plus 2 wire-compatible engines, each measured on a live instance: Acme Wire One, Acme Wire Two.",
      );
      cleanup();
    }
  });

  test("the hero and the wire-compatible line reach neither the grant reader nor the bundled engine lists", () => {
    for (const entry of ["src/components/login/hero-proof.tsx", "src/components/login/wire-compatible-line.tsx"]) {
      const { modules, unresolved } = valueImportClosure(entry);
      expect([entry, unresolved]).toEqual([entry, []]);
      expect(modules).toContain(entry);
      const reached = modules.filter(
        (module) =>
          module === "src/lib/db/claim-grants.ts" ||
          module === "src/lib/db/compatibility.ts" ||
          module.startsWith("src/lib/grant-register/"),
      );
      expect([entry, reached]).toEqual([entry, []]);
    }
  });
});
