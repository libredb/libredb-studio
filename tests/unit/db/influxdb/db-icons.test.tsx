/**
 * InfluxDB's icon: InfluxDBIcon's row moved out of the shared test tests/unit/lib/db-icons.test.tsx, under its describe
 * path "db-icons", as a one-row loop with the three test bodies copied, so the three printed titles are exact and the
 * inputs and assertions are kept, and the title "InfluxDBIcon is a stroked mark on the house 24-unit grid (InfluxDB
 * spec A.4)" moved with its comment. The rule over every engine's icon stays in that file on its other rows. The pair's
 * switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InfluxDBIcon } from "@/components/icons/db-icons";

describe("db-icons", () => {
  const icons = [{ name: "InfluxDBIcon", Component: InfluxDBIcon }];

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

  test("InfluxDBIcon is a stroked mark on the house 24-unit grid (InfluxDB spec A.4)", () => {
    // One generic time-series mark drawn for Studio, shared by both InfluxDB types, never the vendor's logo (E19).
    const html = renderToStaticMarkup(React.createElement(InfluxDBIcon));
    expect(html).toContain('viewBox="0 0 24 24"');
    expect(html).toContain('fill="none"');
  });
});
