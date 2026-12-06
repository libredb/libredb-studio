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

/**
 * Planted shapes in their element order: paths, a circle, a circle filled in the mark's colour, and a rounded rectangle,
 * so every member but the ellipse's and the polyline's is drawn.
 */
const PLANTED_SHAPES: PresentationIcon = {
  shapes: [
    { path: { d: "M4 20 H20" } },
    { path: { d: "M8 20 V14" } },
    { circle: { cx: 8, cy: 10, r: 2 } },
    { circle: { cx: 16, cy: 10, r: 1.5, fill: "currentColor" } },
    { rect: { x: 13, y: 14, width: 6, height: 4, rx: 1 } },
  ],
};

/** `PLANTED_SHAPES` drawn inside Studio's frame and stroke with the class name `className`, written out. */
function plantedMarkup(className: string): string {
  return (
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ' +
    `stroke-linejoin="round" class="${className}"><path d="M4 20 H20"></path><path d="M8 20 V14"></path>` +
    '<circle cx="8" cy="10" r="2"></circle><circle cx="16" cy="10" r="1.5" fill="currentColor"></circle>' +
    '<rect x="13" y="14" width="6" height="4" rx="1"></rect></svg>'
  );
}

function markup(element: React.ReactElement): string {
  return ReactDOMServer.renderToStaticMarkup(element);
}

describe("DeclaredIcon", () => {
  test("a declared icon is drawn from its shapes inside Studio's own frame and stroke", () => {
    const className = `h-4 w-4 ${randomUUID()}`;
    expect(markup(<DeclaredIcon icon={PLANTED_SHAPES} className={className} />)).toBe(plantedMarkup(className));

    const ellipseAndPolyline: PresentationIcon = {
      shapes: [{ ellipse: { cx: 9, cy: 12, rx: 5, ry: 2 } }, { polyline: { points: "14 2 14 8 20 8", fill: "none" } }],
    };
    expect(markup(<DeclaredIcon icon={ellipseAndPolyline} />)).toBe(
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ' +
        'stroke-linejoin="round"><ellipse cx="9" cy="12" rx="5" ry="2"></ellipse>' +
        '<polyline points="14 2 14 8 20 8" fill="none"></polyline></svg>',
    );

    // One component per icon object, so a surface drawing the same served engine keeps one component identity.
    const component = declaredIconComponent(PLANTED_SHAPES);
    expect(declaredIconComponent(PLANTED_SHAPES)).toBe(component);
    expect(declaredIconComponent({ shapes: [...PLANTED_SHAPES.shapes] })).not.toBe(component);
    expect(markup(createElement(component, { className }))).toBe(plantedMarkup(className));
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
    // (The test of a fixed colour below holds the same for a shape filled in its own colour.)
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
  test("a shape's fixed colour is drawn as its fill, unstroked", () => {
    const coloured = { fill: "#0175F6", stroke: "none" } as const;
    const fixed: PresentationIcon = {
      shapes: [
        { circle: { cx: 19.5, cy: 16, r: 1.2, ...coloured } },
        { ellipse: { cx: 9, cy: 12, rx: 5, ry: 2, ...coloured } },
        { rect: { x: 17.5, y: 3, width: 4, height: 5.5, rx: 1, ...coloured } },
        { path: { d: "M6 9a9 9 0 0 1 9 9", ...coloured } },
        { polyline: { points: "14 2 14 8 20 8", fill: "#000000", stroke: "none" } },
      ],
    };
    // The class a surface passes sets the frame's colour, which the fixed fills do not read.
    const className = `h-4 w-4 text-hue-blue ${randomUUID()}`;
    expect(markup(<DeclaredIcon icon={fixed} className={className} />)).toBe(
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" ' +
        `stroke-linejoin="round" class="${className}">` +
        '<circle cx="19.5" cy="16" r="1.2" fill="#0175F6" stroke="none"></circle>' +
        '<ellipse cx="9" cy="12" rx="5" ry="2" fill="#0175F6" stroke="none"></ellipse>' +
        '<rect x="17.5" y="3" width="4" height="5.5" rx="1" fill="#0175F6" stroke="none"></rect>' +
        '<path d="M6 9a9 9 0 0 1 9 9" fill="#0175F6" stroke="none"></path>' +
        '<polyline points="14 2 14 8 20 8" fill="#000000" stroke="none"></polyline></svg>',
    );
  });
});
