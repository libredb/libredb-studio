/**
 * The icon a provider package declares for its engine, drawn by Studio itself (docs/providers/CONTRACT.md, clause C-119).
 *
 * A declared icon is data, never markup: a list of shapes of the closed form the manifest schema defines
 * (`presentationIcon` in packages/provider-sdk/src/manifest/manifest.schema.json), each an object whose one key names a
 * circle, an ellipse, a rectangle, a path or a polyline. `DeclaredIcon` draws them inside Studio's own frame, the
 * 24-unit `viewBox` and the stroke attributes every bundled mark in ./db-icons.tsx carries, so a declared mark sits
 * beside a bundled one at the same weight. Each shape becomes the one element its key names, built here with only the
 * members the form names (a circle's `cx`, `cy`, `r` and `fill`, and so on): no member is spread from the data, no
 * element name is read from it, and no text a package wrote is rendered as raw markup or reaches any attribute the form
 * does not name. The SVG attributes besides the frame's come only from Studio's own call sites.
 *
 * tests/components/icons/DeclaredIcon.test.tsx holds the drawing equal to a bundled mark of the same shapes, and holds
 * that a key the form does not name never reaches the markup.
 */
import React from "react";
import type { IconShape, PresentationIcon } from "@libredb/provider-sdk/manifest";

/** The props of a declared icon: its shapes, and the SVG attributes a Studio surface draws every engine icon with. */
export interface DeclaredIconProps extends React.SVGAttributes<SVGSVGElement> {
  readonly icon: PresentationIcon;
  readonly className?: string;
}

/**
 * The element of one shape, from the members its form names only.
 *
 * @throws {Error} For a shape whose key is none of the five the form names: the manifest validator refuses it at
 *   admission, so one reaching here is a host defect.
 */
function shapeElement(shape: IconShape, key: number): React.ReactElement {
  if ("circle" in shape) {
    const { cx, cy, r, fill } = shape.circle;
    return <circle key={key} cx={cx} cy={cy} r={r} fill={fill} />;
  }
  if ("ellipse" in shape) {
    const { cx, cy, rx, ry, fill } = shape.ellipse;
    return <ellipse key={key} cx={cx} cy={cy} rx={rx} ry={ry} fill={fill} />;
  }
  if ("rect" in shape) {
    const { x, y, width, height, rx, fill } = shape.rect;
    return <rect key={key} x={x} y={y} width={width} height={height} rx={rx} fill={fill} />;
  }
  if ("path" in shape) {
    const { d, fill } = shape.path;
    return <path key={key} d={d} fill={fill} />;
  }
  if ("polyline" in shape) {
    const { points, fill } = shape.polyline;
    return <polyline key={key} points={points} fill={fill} />;
  }
  throw new Error(
    "DeclaredIcon was handed a shape of no form the manifest schema defines, which admission refuses: a host defect",
  );
}

/** A declared icon, drawn from its shapes in their order inside Studio's own frame and stroke. */
export function DeclaredIcon({ icon, className, ...props }: DeclaredIconProps): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...props}
    >
      {icon.shapes.map(shapeElement)}
    </svg>
  );
}

/** An engine icon component as every surface draws one: the SVG attributes and a class name. */
export type DeclaredIconComponent = React.FC<React.SVGAttributes<SVGSVGElement> & { className?: string }>;

/** Each declared icon's component, by the icon object it draws. */
const COMPONENTS = new WeakMap<PresentationIcon, DeclaredIconComponent>();

/**
 * The component drawing `icon`, one per icon object: a served catalog's engine keeps one component identity across
 * renders, so React never remounts its icon.
 */
export function declaredIconComponent(icon: PresentationIcon): DeclaredIconComponent {
  let component = COMPONENTS.get(icon);
  if (component === undefined) {
    const drawn: DeclaredIconComponent = (props) => <DeclaredIcon icon={icon} {...props} />;
    drawn.displayName = "DeclaredIcon";
    component = drawn;
    COMPONENTS.set(icon, component);
  }
  return component;
}
