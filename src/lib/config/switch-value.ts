/**
 * One reading of an on/off environment variable's spellings, shared by every switch that takes
 * them (`ALLOW_CUSTOM_CONNECTIONS`, `LIBREDB_AI_ON_USER_CONNECTIONS`), so the switches cannot drift
 * apart in what they accept. Each switch decides for itself what `unset` and `unrecognized` mean.
 */

export type SwitchValue = "unset" | "on" | "off" | "unrecognized";

const OFF_VALUES = new Set(["false", "0", "off", "no"]);
const ON_VALUES = new Set(["true", "1", "on", "yes"]);

/**
 * Trims, strips one pair of matching surrounding quotes, single or double, as an env file may keep
 * them, then lower-cases. Empty is `unset`; "true", "1", "on" and "yes" are `on`; "false", "0",
 * "off" and "no" are `off`; anything else is `unrecognized`.
 */
export function switchValue(raw: string | undefined): SwitchValue {
  const trimmed = (raw ?? "").trim();
  const quoted = /^(["'])([\s\S]*)\1$/.exec(trimmed);
  const normalized = (quoted ? quoted[2] : trimmed).trim().toLowerCase();
  if (normalized === "") return "unset";
  if (ON_VALUES.has(normalized)) return "on";
  return OFF_VALUES.has(normalized) ? "off" : "unrecognized";
}
