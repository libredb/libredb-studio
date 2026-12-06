/**
 * The icon a provider package declares for its engine, drawn by Studio itself (docs/providers/CONTRACT.md, clause C-119).
 *
 * A declared icon is data, never markup: a list of shapes of the closed form the manifest schema defines
 * (`presentationIcon` in packages/provider-sdk/src/manifest/manifest.schema.json), each an object whose one key names a
 * circle, an ellipse, a rectangle, a path or a polyline. `DeclaredIcon` draws them inside Studio's own frame, the
 * 24-unit `viewBox` and the stroke attributes Studio's bundled marks carried before every engine moved into a provider
 * package (#3182), so every declared mark sits at the same weight. Each shape becomes the one element its key names, built here with only the
 * members the form names (a circle's `cx`, `cy`, `r` and `fill`, and so on): no member is spread from the data, no
 * element name is read from it, and no text a package wrote is rendered as raw markup or reaches any attribute the form
 * does not name. A shape's fill is none, the mark's colour (`currentColor`, which the class a surface passes sets) or a
 * fixed colour (six upper-case hex digits after a hash, which the schema's pattern admits), drawn as stated: the class a
 * surface passes does not repaint a fixed colour. A filled shape may state that it is not stroked (`stroke: "none"`),
 * and is then drawn with Studio's own `stroke="none"`, never the data's text. The SVG attributes besides the frame's
 * come only from Studio's own call sites.
 *
 * tests/components/icons/DeclaredIcon.test.tsx holds the drawing of every member inside the frame and stroke written out,
 * holds that a key the form does not name never reaches the markup, holds an unstroked shape drawn with none, and holds
 * a fixed colour drawn as its fill.
 */
import React from "react";
import type { IconShape, PresentationIcon } from "@libredb/provider-sdk/manifest";

/** The props of a declared icon: its shapes, and the SVG attributes a Studio surface draws every engine icon with. */
export interface DeclaredIconProps extends React.SVGAttributes<SVGSVGElement> {
  readonly icon: PresentationIcon;
  readonly className?: string;
}

/** The stroke Studio writes for a shape that states it is not stroked. */
const NO_STROKE = "none";

/**
 * The stroke attribute of `shape`: Studio's own constant `NO_STROKE` where the shape states `stroke: "none"`, and none
 * otherwise, so the frame's stroke applies. The data's text is compared, never written: a value planted past the
 * validator never reaches the markup.
 */
function unstroked(shape: { readonly stroke?: string }): typeof NO_STROKE | undefined {
  return shape.stroke === NO_STROKE ? NO_STROKE : undefined;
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
    return <circle key={key} cx={cx} cy={cy} r={r} fill={fill} stroke={unstroked(shape.circle)} />;
  }
  if ("ellipse" in shape) {
    const { cx, cy, rx, ry, fill } = shape.ellipse;
    return <ellipse key={key} cx={cx} cy={cy} rx={rx} ry={ry} fill={fill} stroke={unstroked(shape.ellipse)} />;
  }
  if ("rect" in shape) {
    const { x, y, width, height, rx, fill } = shape.rect;
    return (
      <rect key={key} x={x} y={y} width={width} height={height} rx={rx} fill={fill} stroke={unstroked(shape.rect)} />
    );
  }
  if ("path" in shape) {
    const { d, fill } = shape.path;
    return <path key={key} d={d} fill={fill} stroke={unstroked(shape.path)} />;
  }
  if ("polyline" in shape) {
    const { points, fill } = shape.polyline;
    return <polyline key={key} points={points} fill={fill} stroke={unstroked(shape.polyline)} />;
  }
  throw new Error(
    "DeclaredIcon was handed a shape of no form the manifest schema defines, which admission refuses: a host defect",
  );
}

/**
 * A declared icon, drawn from its shapes in their order inside Studio's own frame and stroke, which a filled shape may
 * state it is drawn without.
 */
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
