/**
 * Studio draws a package's declared icon itself (docs/providers/CONTRACT.md, clause C-119,
 * src/components/icons/declared-icon.tsx): each shape becomes the one SVG element its key names, with only the members
 * the shape form names, inside Studio's own frame and stroke. No text a package wrote is rendered as markup.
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

    const ellipseAndPolyline: PresentationIcon = {
      shapes: [{ ellipse: { cx: 9, cy: 12, rx: 5, ry: 2 } }, { polyline: { points: "14 2 14 8 20 8", fill: "none" } }],
    };
    expect(markup(<DeclaredIcon icon={ellipseAndPolyline} />)).toBe(
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ' +
        'stroke-linejoin="round"><ellipse cx="9" cy="12" rx="5" ry="2"></ellipse>' +
        '<polyline points="14 2 14 8 20 8" fill="none"></polyline></svg>',
    );

    // One component per icon object, so a surface drawing the same served engine keeps one component identity.
    const component = declaredIconComponent(SNMP_SHAPES);
    expect(declaredIconComponent(SNMP_SHAPES)).toBe(component);
    expect(declaredIconComponent({ shapes: [...SNMP_SHAPES.shapes] })).not.toBe(component);
    expect(markup(createElement(component, { className }))).toBe(markup(<SnmpIcon className={className} />));
  });

  test("a key the shape form does not name never reaches the markup", () => {
    const marker = randomUUID();
    // Planted past the validator, which refuses each of these keys: the renderer reads only the members it names.
    const planted = {
      shapes: [
        {
          circle: {
            cx: 6,
            cy: 18,
            r: 1.5,
            onLoad: `alert('${marker}')`,
            href: `javascript:${marker}`,
            xlinkHref: `javascript:${marker}`,
            style: { background: `url(${marker})` },
            className: marker,
            children: `<b>${marker}</b>`,
            dangerouslySetInnerHTML: { __html: `<script>${marker}</script>` },
          },
          extra: { d: marker },
        },
        { path: { d: "M6 9a9 9 0 0 1 9 9", stroke: marker, transform: marker } },
      ],
    } as unknown as PresentationIcon;
    const clean: PresentationIcon = {
      shapes: [{ circle: { cx: 6, cy: 18, r: 1.5 } }, { path: { d: "M6 9a9 9 0 0 1 9 9" } }],
    };

    const drawn = markup(<DeclaredIcon icon={planted} />);
    expect(drawn).toBe(markup(<DeclaredIcon icon={clean} />));
    expect(drawn).not.toContain(marker);
  });

  test("a filled shape that states no stroke is drawn with none", () => {
    const filled = { fill: "currentColor", stroke: "none" } as const;
    const unstroked: PresentationIcon = {
      shapes: [
        { circle: { cx: 19.5, cy: 16, r: 1.2, ...filled } },
        { ellipse: { cx: 9, cy: 12, rx: 5, ry: 2, ...filled } },
        { rect: { x: 17.5, y: 3, width: 4, height: 5.5, rx: 1, ...filled } },
        { path: { d: "M6 9a9 9 0 0 1 9 9", ...filled } },
        { polyline: { points: "14 2 14 8 20 8", ...filled } },
        // A filled shape that states nothing keeps Studio's own stroke.
        { circle: { cx: 6, cy: 18, r: 1.5, fill: "currentColor" } },
      ],
    };
    expect(markup(<DeclaredIcon icon={unstroked} />)).toBe(
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ' +
        'stroke-linejoin="round">' +
        '<circle cx="19.5" cy="16" r="1.2" fill="currentColor" stroke="none"></circle>' +
        '<ellipse cx="9" cy="12" rx="5" ry="2" fill="currentColor" stroke="none"></ellipse>' +
        '<rect x="17.5" y="3" width="4" height="5.5" rx="1" fill="currentColor" stroke="none"></rect>' +
        '<path d="M6 9a9 9 0 0 1 9 9" fill="currentColor" stroke="none"></path>' +
        '<polyline points="14 2 14 8 20 8" fill="currentColor" stroke="none"></polyline>' +
        '<circle cx="6" cy="18" r="1.5" fill="currentColor"></circle></svg>',
    );

    // A stroke of any other text, planted past the validator, never reaches the markup: the attribute is Studio's own.
    const marker = randomUUID();
    for (const stroke of ["currentColor", "red", `url(#${marker})`, ""]) {
      const planted = {
        shapes: [{ circle: { cx: 6, cy: 18, r: 1.5, fill: "currentColor", stroke } }],
      } as unknown as PresentationIcon;
      expect([stroke, markup(<DeclaredIcon icon={planted} />)]).toEqual([
        stroke,
        markup(<DeclaredIcon icon={{ shapes: [{ circle: { cx: 6, cy: 18, r: 1.5, fill: "currentColor" } }] }} />),
      ]);
    }
  });
});
