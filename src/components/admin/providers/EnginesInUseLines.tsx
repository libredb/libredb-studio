import type { EngineChoice } from "@/lib/provider-host/engine-choice";
import type { ProviderPackageState } from "@/lib/provider-host/package-states";

/** How a line about the engines in use reads: as information, as something to correct, or as a server nobody can use. */
type Tone = "neutral" | "warning" | "danger";

const TONES: Readonly<Record<Tone, string>> = {
  neutral: "text-fg-muted",
  warning: "text-warning",
  danger: "text-danger",
};

/**
 * What the page says of `choice` among the engines of `packages`: nothing unless the deployment's variable made it.
 * Where an engine it names can be opened, how many of the server's engines are in use, then the entries no package
 * names, then the named engines whose package was refused. Where none can be, the one line that says so.
 */
function linesOf(
  choice: EngineChoice | null | undefined,
  packages: readonly ProviderPackageState[],
): readonly (readonly [Tone, string])[] {
  if (choice?.source !== "variable") return [];
  const { types, unknown } = choice;
  const served = new Set(packages.filter(({ state }) => state === "admitted").flatMap(({ engines }) => engines));
  const inUse = types.filter((engine) => served.has(engine)).length;
  const refused = types.filter((engine) => !served.has(engine)).join(", ");
  const entries = unknown.join(", ");
  if (inUse === 0) {
    if (refused !== "") {
      const absent = entries === "" ? "" : ` Not on this server: ${entries}.`;
      return [
        [
          "danger",
          `LIBREDB_ENABLED_PROVIDERS names no engine that can be opened. Refused at start: ${refused}.${absent}`,
        ],
      ];
    }
    return [
      [
        "danger",
        entries === ""
          ? "LIBREDB_ENABLED_PROVIDERS is set and names no engine, so no connection can be opened. Correct it or unset it, and restart Studio."
          : `LIBREDB_ENABLED_PROVIDERS names no engine this server has (${entries}), so no connection can be opened. Correct it and restart Studio.`,
      ],
    ];
  }
  const total = new Set(packages.flatMap(({ engines }) => engines)).size;
  const lines: (readonly [Tone, string])[] = [
    [
      "neutral",
      `LIBREDB_ENABLED_PROVIDERS decides which engines are in use: ${inUse} of ${total}. Change it in the environment of the server and restart Studio.`,
    ],
  ];
  if (entries !== "") {
    const named = unknown.length === 1 ? "an engine" : "engines";
    const others = inUse === 1 ? "The other one is in use." : `The other ${inUse} are in use.`;
    lines.push([
      "warning",
      `LIBREDB_ENABLED_PROVIDERS names ${named} this server does not have: ${entries}. ${others}`,
    ]);
  }
  if (refused !== "") lines.push(["warning", `Refused at start: ${refused}.`]);
  return lines;
}

/**
 * The lines above the provider packages that say which engines are in use and why, where the deployment's list decides
 * it. `choice` is absent from the answer of a server of an earlier version, which says nothing of it.
 */
export function EnginesInUseLines({
  choice,
  packages,
}: {
  readonly choice: EngineChoice | null | undefined;
  readonly packages: readonly ProviderPackageState[];
}) {
  return linesOf(choice, packages).map(([tone, text]) => (
    <p key={text} data-testid="engines-in-use-line" data-tone={tone} className={`text-sm break-words ${TONES[tone]}`}>
      {text}
    </p>
  ));
}
