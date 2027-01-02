import "../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { cleanup } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectionTypeLabel, UnavailableTypeMarker } from "@/components/connection-type-label";
import type { DBIcon } from "@/lib/db-ui-config";
import {
  ABSENT_TYPE_SENTENCE,
  MALFORMED_TYPE_SENTENCE,
  unavailableTypeSentence,
  unknownTypeSentence,
} from "@/lib/db/type-id-sentences";
import { PACKAGE_ENGINE_ICON } from "@/lib/engine-presentation";
import { renderWithEngineCatalog as render } from "../helpers/engine-catalog";
import { IDLE, IDLE_SENTENCE, withNotInUse } from "../helpers/engine-not-in-use";
import {
  PLANTED_REFUSAL_CODE,
  plantedClientCatalog,
  publishedEngine,
  publishedPlantedClientCatalog,
} from "../helpers/planted-client-catalog";
import { declaredIconComponent } from "@/components/icons/declared-icon";

/** The markup `icon` draws as the label draws it. */
function iconMarkup(icon: DBIcon): string {
  return renderToStaticMarkup(createElement(icon, { className: "w-3 h-3", "aria-hidden": "true" }));
}

/**
 * A picker entry's type (src/components/connection-type-label.tsx): the engine's icon and declared display name for an
 * engine the page's catalog serves, a provider package's included, otherwise the Unavailable marker with the refusal's
 * sentence.
 */
describe("ConnectionTypeLabel", () => {
  afterEach(() => cleanup());

  test("a package engine's label and icon come from the catalog, its icon the neutral one", () => {
    const planted = plantedClientCatalog(["acmeview"]);
    const { container } = render(<ConnectionTypeLabel type="acmeview" />, { catalog: planted.client });
    expect(container.textContent).toBe("(ExampleDB)");
    expect(container.textContent).not.toContain("Unavailable");
    const svg = container.querySelector("svg");
    expect(svg?.outerHTML).toBe(iconMarkup(PACKAGE_ENGINE_ICON));
  });

  // A bundled engine's label from Studio's own presentation table (`DB_UI_CONFIG`) left with LibreDB, the last bundled
  // engine, when it moved into its provider package (#3182): every engine's label and icon are its package's, held by
  // "a package engine that declares its icon draws its display name beside the declared icon" below; the table goes with
  // the legacy machinery in M18a (backlog PP398).

  test("a package engine that declares its icon draws its display name beside the declared icon", () => {
    // PostgreSQL, served by its provider package, whose presentation states its icon's shapes.
    const icon = publishedEngine("postgres").record.presentation?.icon;
    if (icon === undefined) throw new Error("PostgreSQL's package declares no icon");
    const { container } = render(<ConnectionTypeLabel type="postgres" />);
    expect(container.textContent).toBe("(PostgreSQL)");
    expect(container.querySelector("svg")?.outerHTML).toBe(iconMarkup(declaredIconComponent(icon)));
  });

  test("an engine only refused packages name is marked Unavailable with the server's sentence, which names no package", () => {
    const planted = plantedClientCatalog([], ["acmeviewgone"]);
    const { container } = render(<ConnectionTypeLabel type="acmeviewgone" />, { catalog: planted.client });
    const marker = container.querySelector("[title]");
    const sentence = unavailableTypeSentence("acmeviewgone", [PLANTED_REFUSAL_CODE]);
    expect(marker?.getAttribute("title")).toBe(sentence);
    expect(container.textContent).toBe(`Unavailable: ${sentence}`);
    expect(container.querySelector("svg")).toBeNull();
    for (const refused of planted.refused) {
      expect(container.innerHTML).not.toContain(refused.name);
      expect(container.innerHTML).not.toContain(refused.version);
    }
  });

  test("an absent, malformed or unknown type is marked with today's sentence", () => {
    const unknown = randomUUID();
    const cases: ReadonlyArray<readonly [unknown, string]> = [
      [undefined, ABSENT_TYPE_SENTENCE],
      [{ id: "postgres" }, MALFORMED_TYPE_SENTENCE],
      [unknown, unknownTypeSentence(unknown)],
    ];
    for (const [type, sentence] of cases) {
      const { container, unmount } = render(<ConnectionTypeLabel type={type} />);
      expect(container.querySelector("[title]")?.getAttribute("title")).toBe(sentence);
      expect(container.textContent).toBe(`Unavailable: ${sentence}`);
      unmount();
    }
  });
});

test("an engine not in use is marked Not in use, with the sentence for a mouse and a screen reader", () => {
  const { container } = render(<ConnectionTypeLabel type={IDLE.id} />, {
    catalog: withNotInUse(plantedClientCatalog([]).client),
  });
  expect(container.querySelector("[title]")?.getAttribute("title")).toBe(IDLE_SENTENCE);
  expect(container.textContent).toBe(`Not in use: ${IDLE_SENTENCE}`);
  cleanup();
});

describe("UnavailableTypeMarker", () => {
  afterEach(() => cleanup());

  test("UnavailableTypeMarker draws nothing for a served package engine and the marker for every refused type", () => {
    const planted = publishedPlantedClientCatalog(["acmeview"], ["acmeviewgone"]);
    const served = render(<UnavailableTypeMarker type="acmeview" />, { catalog: planted.client });
    expect(served.container.innerHTML).toBe("");
    served.unmount();

    const postgres = render(<UnavailableTypeMarker type="postgres" />, { catalog: planted.client });
    expect(postgres.container.innerHTML).toBe("");
    postgres.unmount();

    const unknown = randomUUID();
    const cases: ReadonlyArray<readonly [unknown, string]> = [
      ["acmeviewgone", unavailableTypeSentence("acmeviewgone", [PLANTED_REFUSAL_CODE])],
      [undefined, ABSENT_TYPE_SENTENCE],
      [42, MALFORMED_TYPE_SENTENCE],
      [unknown, unknownTypeSentence(unknown)],
    ];
    for (const [type, sentence] of cases) {
      const { container, unmount } = render(<UnavailableTypeMarker type={type} />, { catalog: planted.client });
      expect(container.querySelector("[title]")?.getAttribute("title")).toBe(sentence);
      expect(container.textContent).toBe(`Unavailable: ${sentence}`);
      unmount();
    }
  });
});
