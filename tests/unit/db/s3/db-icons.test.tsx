/**
 * S3's icon: S3's row moved out of the shared test tests/unit/lib/db-icons.test.tsx, under its describe path
 * "db-icons", as a one-row loop with the three test bodies copied, and its own title "S3Icon is a stroked mark on the
 * house 24-unit grid, drawn for Studio", so the printed titles are exact and the inputs and assertions are kept. The
 * rule over every engine's icon stays in that file on its other rows. S3's switch ports or removes tests/unit/db/s3/
 * and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { S3Icon } from "@/components/icons/db-icons";

describe("db-icons", () => {
  const icons = [{ name: "S3Icon", Component: S3Icon }];

  for (const { name, Component } of icons) {
    test(`${name} renders an SVG element`, () => {
      const html = renderToStaticMarkup(React.createElement(Component, { className: "w-4 h-4" }));
      expect(html).toContain("<svg");
      expect(html).toContain("w-4 h-4");
    });

    test(`${name} passes extra props`, () => {
      const html = renderToStaticMarkup(
        React.createElement(Component, { "data-testid": `icon-${name}` } as React.SVGAttributes<SVGSVGElement>),
      );
      expect(html).toContain(`data-testid="icon-${name}"`);
    });

    test(`${name} follows the embedded-mode icon contract`, () => {
      // Embedded-mode icon contract: DB marks scale from the className alone at stroke
      // weight 1.5. An HTML width/height attribute would win over an embedding host's
      // size classes, so the icon would render at a fixed 24px inside that host only.
      const html = renderToStaticMarkup(React.createElement(Component, { className: "w-3.5 h-3.5" }));
      expect(html).toContain('stroke-width="1.5"');
      // The rule is about the root svg element: a child rect's width and height are geometry, not size.
      const svgTag = html.match(/^<svg[^>]*>/)?.[0] ?? "";
      expect(svgTag).toStartWith("<svg ");
      expect(svgTag).not.toMatch(/\swidth="/);
      expect(svgTag).not.toMatch(/\sheight="/);
    });
  }

  test("S3Icon is a stroked mark on the house 24-unit grid, drawn for Studio", () => {
    // A generic bucket drawn for Studio, never a vendor's logo.
    const html = renderToStaticMarkup(React.createElement(S3Icon));
    expect(html).toContain('viewBox="0 0 24 24"');
    expect(html).toContain('fill="none"');
    expect(html).toContain('stroke="currentColor"');
  });
});
