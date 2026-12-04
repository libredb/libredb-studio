/**
 * etcd's icon, held to the cases every DB mark is held to in tests/unit/lib/db-icons.test.tsx, where it was a row of
 * the shared loop; its three titles print as the loop printed them, with their inputs and assertions kept. The rules
 * over every mark stay in that file, on the other rows. etcd's switch removes tests/unit/db/etcd/ whole and names each
 * title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EtcdIcon } from "@/components/icons/db-icons";

describe("db-icons", () => {
  const name = "EtcdIcon";

  test(`${name} renders an SVG element`, () => {
    const html = renderToStaticMarkup(React.createElement(EtcdIcon, { className: "w-4 h-4" }));
    expect(html).toContain("<svg");
    expect(html).toContain("w-4 h-4");
  });

  test(`${name} passes extra props`, () => {
    const html = renderToStaticMarkup(
      React.createElement(EtcdIcon, { "data-testid": `icon-${name}` } as React.SVGAttributes<SVGSVGElement>),
    );
    expect(html).toContain(`data-testid="icon-${name}"`);
  });

  test(`${name} follows the embedded-mode icon contract`, () => {
    // Embedded-mode icon contract: DB marks scale from the className alone at stroke
    // weight 1.5. An HTML width/height attribute would win over an embedding host's
    // size classes, so the icon would render at a fixed 24px inside that host only.
    const html = renderToStaticMarkup(React.createElement(EtcdIcon, { className: "w-3.5 h-3.5" }));
    expect(html).toContain('stroke-width="1.5"');
    // The rule is about the root svg element: a child rect's width and height are geometry, not size.
    const svgTag = html.match(/^<svg[^>]*>/)?.[0] ?? "";
    expect(svgTag).toStartWith("<svg ");
    expect(svgTag).not.toMatch(/\swidth="/);
    expect(svgTag).not.toMatch(/\sheight="/);
  });
});
