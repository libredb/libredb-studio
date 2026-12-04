/**
 * The check of kubectl's recommendation card, the function the manifest names at
 * `/statementLanguageData/agent/card/check`: the resources card, one container's CPU and memory requests and limits as
 * they are and as the run proposes them, which recommend_change records in the usage reading's workflow.
 *
 * Studio reads the card's fields before the check (each stated leaf a text of its length, every required one written),
 * so the check is handed the card's values alone and reads each quantity written, `current` and `proposed`, `requests`
 * and `limits`, `cpu` and `memory`, with the parser that reads the cluster's own figures (`quantity.ts`): a value it
 * reads is one the API server would accept too. A value it cannot read is refused by the card's declared code at its
 * leaf's path; an unwritten one is a container that sets none. Pure, as the slot requires: called synchronously, with
 * `this` undefined, it reads nothing but its argument. Ported from the legacy kubectl agent leg's card schema.
 */
import type { AgentCardCheck, AgentCardCheckRefusal, AgentCardValues } from "@libredb/provider-sdk/calls";
import { parseQuantity } from "./quantity";

/** The code the card declares for a value that is not a Kubernetes quantity. */
const NOT_A_QUANTITY = "not-a-quantity";

const SIDES = ["current", "proposed"] as const;
const SETTINGS = ["requests", "limits"] as const;
const RESOURCES = ["cpu", "memory"] as const;

/** The group at `name` in `values`, which Studio's reading of the card's fields always writes. */
function group(values: AgentCardValues, name: string): AgentCardValues {
  const value = values[name];
  if (typeof value !== "object") throw new TypeError(`The card's group ${name} is not a group.`);
  return value;
}

/** The resources card's check: accepted where every quantity written is one, refused at each one that is not. */
export function kubectlResourcesCardCheck(values: AgentCardValues): AgentCardCheck {
  const refusals: AgentCardCheckRefusal[] = [];
  for (const side of SIDES) {
    for (const setting of SETTINGS) {
      const quantities = group(group(values, side), setting);
      for (const resource of RESOURCES) {
        const value = quantities[resource];
        if (typeof value === "string" && parseQuantity(value) === undefined) {
          refusals.push({ code: NOT_A_QUANTITY, field: `${side}.${setting}.${resource}` });
        }
      }
    }
  }
  return refusals.length === 0 ? { accepted: true } : { accepted: false, refusals };
}
