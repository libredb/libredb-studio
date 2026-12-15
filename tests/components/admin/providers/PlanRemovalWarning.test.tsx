/**
 * The connections a removal leaves without an engine (src/components/admin/providers/PlanRemovalWarning.tsx): the
 * stored ones by owner, owners whose list could not be read, the seeded ones, or that none uses the engines; and when
 * the removal needs the package's name typed before it is applied.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import React from "react";
import { PlanRemovalWarning, removalNeedsTypedName } from "@/components/admin/providers/PlanRemovalWarning";
import type { PlanAnswer } from "@/components/admin/providers/screen-types";

type Removal = NonNullable<PlanAnswer["removal"]>;

const NONE: Removal = { enginesKnown: true, engines: ["redis"], stored: [], unreadable: [], seeded: [] };

afterEach(() => {
  cleanup();
});

describe("PlanRemovalWarning", () => {
  test("names the engines and says no connection uses them", () => {
    const { container } = render(<PlanRemovalWarning removal={NONE} />);
    expect(container.textContent).toBe("Engines removed: redis.No stored or seeded connection uses these engines.");
    expect(removalNeedsTypedName(NONE)).toBe(false);
  });

  test("names stored connections by owner, unreadable owners and seeded connections", () => {
    const removal: Removal = {
      ...NONE,
      stored: [
        {
          owner: "alice",
          connections: [
            { id: "c1", name: "Cache" },
            { id: null, name: null },
          ],
        },
      ],
      unreadable: [{ owner: "bob", reason: "not-json" }],
      seeded: [{ id: "seed-redis", name: "Shared cache" }],
    };
    const { getByRole, container } = render(<PlanRemovalWarning removal={removal} />);
    const list = getByRole("list", { name: "Stored connections that stop opening" });
    expect(list.textContent).toBe("alice: Cache, (no name)");
    expect(container.textContent).toContain("The connections of bob could not be read and may use these engines.");
    expect(getByRole("list", { name: "Seeded connections that stop opening" }).textContent).toBe("Shared cache");
    expect(container.textContent).not.toContain("No stored or seeded connection");
    expect(removalNeedsTypedName(removal)).toBe(true);
    expect(removalNeedsTypedName({ ...NONE, unreadable: removal.unreadable })).toBe(true);
    expect(removalNeedsTypedName({ ...NONE, seeded: removal.seeded })).toBe(true);
  });

  test("says when the package's engines are not known here", () => {
    const unknown: Removal = { ...NONE, enginesKnown: false, engines: [] };
    const { container } = render(<PlanRemovalWarning removal={unknown} />);
    expect(container.textContent).toBe(
      "The engines of this package are not known here, so Studio cannot name the connections that stop opening.",
    );
    expect(removalNeedsTypedName(unknown)).toBe(true);
  });
});
