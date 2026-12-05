import { describe, test, expect } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  PostgreSQLIcon,
  MySQLIcon,
  OracleIcon,
  LibreDBIcon,
  CassandraIcon,
  Db2Icon,
} from "@/components/icons/db-icons";

describe("db-icons", () => {
  const icons = [
    { name: "PostgreSQLIcon", Component: PostgreSQLIcon },
    { name: "MySQLIcon", Component: MySQLIcon },
    { name: "OracleIcon", Component: OracleIcon },
    { name: "LibreDBIcon", Component: LibreDBIcon },
    // This list is hand-written and NOT enforced by any type, so a new provider's
    // icon is only covered because its name was added here (#424 Phase 1).
    { name: "CassandraIcon", Component: CassandraIcon },
    { name: "Db2Icon", Component: Db2Icon },
  ];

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
});
