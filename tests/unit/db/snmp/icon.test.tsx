/**
 * SNMP's own mark: its half of the shared test tests/components/icons/DeclaredIcon.test.tsx ("DeclaredIcon > a declared
 * icon is drawn from its shapes inside Studio's own frame and stroke, equal to a legacy mark of the same shapes"), moved
 * here with its title, describe path, inputs and assertions kept, and that file's `SNMP_SHAPES` and `markup` copied.
 * The rule over every declared icon (its shapes drawn inside Studio's own frame and stroke, one component per icon
 * object) stays in that file, on planted shapes. SNMP's switch removes tests/unit/db/snmp/ whole and names the title
 * here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createElement } from "react";
import ReactDOMServer from "react-dom/server";
import type { PresentationIcon } from "@libredb/provider-sdk/manifest";
import { DeclaredIcon, declaredIconComponent } from "@/components/icons/declared-icon";
import { SnmpIcon } from "@/components/icons/db-icons";

/**
 * The shapes of `SnmpIcon` (src/components/icons/db-icons.tsx) in its element order: paths, circles, one filled in the
 * mark's colour, and a rounded rectangle, so every member but the ellipse's and the polyline's is drawn.
 */
const SNMP_SHAPES: PresentationIcon = {
  shapes: [
    { path: { d: "M3 19 H21" } },
    { path: { d: "M7 19 V13" } },
    { path: { d: "M12 19 V6" } },
    { path: { d: "M17 19 V10" } },
    { circle: { cx: 7, cy: 11, r: 1.4 } },
    { circle: { cx: 12, cy: 4, r: 1.4 } },
    { circle: { cx: 17, cy: 8, r: 1.4 } },
    { circle: { cx: 5, cy: 5, r: 2 } },
    { path: { d: "M5 7 V17" } },
    { path: { d: "M5 9.5 H11" } },
    { path: { d: "M5 13.5 H11" } },
    { path: { d: "M5 17 H11" } },
    { circle: { cx: 13.5, cy: 9.5, r: 1.6 } },
    { circle: { cx: 13.5, cy: 13.5, r: 1.6 } },
    { circle: { cx: 13.5, cy: 17, r: 1.6, fill: "currentColor" } },
    { rect: { x: 17.5, y: 3, width: 4, height: 5.5, rx: 1 } },
    { path: { d: "M19.5 8.5 V11 H13.5" } },
  ],
};

function markup(element: React.ReactElement): string {
  return ReactDOMServer.renderToStaticMarkup(element);
}

describe("DeclaredIcon", () => {
  test("a declared icon is drawn from its shapes inside Studio's own frame and stroke, equal to a legacy mark of the same shapes", () => {
    const className = `h-4 w-4 ${randomUUID()}`;
    expect(markup(<DeclaredIcon icon={SNMP_SHAPES} className={className} />)).toBe(
      markup(<SnmpIcon className={className} />),
    );

    // One component per icon object, so a surface drawing the same served engine keeps one component identity.
    const component = declaredIconComponent(SNMP_SHAPES);
    expect(markup(createElement(component, { className }))).toBe(markup(<SnmpIcon className={className} />));
  });
});
