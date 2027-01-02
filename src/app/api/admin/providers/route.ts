import { NextResponse } from "next/server";
import { createErrorResponse } from "@/lib/api/errors";
import { auditRoleDenial, guardRoute, adminRequiredResponse } from "@/lib/api/require-session";
import { type EngineChoice, engineChoice } from "@/lib/provider-host/engine-choice";
import { type ProviderPackageState, providerPackageStates } from "@/lib/provider-host/package-states";
import { type InstallStatus, installStatus } from "@/lib/provider-install/screen";
import { SCREEN_DEPENDENCIES } from "@/lib/provider-install/screen-dependencies";

const GET_ROUTE = "GET /api/admin/providers";

/** The body of a 200 answer, which the part "Provider packages" of Admin, Engines (ProviderPackagesTab) imports. */
export type ProviderPackagesResponse = {
  packages: readonly ProviderPackageState[];
  choice: EngineChoice | null;
  install: InstallStatus;
};

/**
 * The provider packages the server's boot admitted, left out as not in use or refused, each with its directory, its lock entry's name, version
 * and engine ids, its digest, its state, the code and rule of its refusal, its grant source, the grant members its
 * grants loosen, the reserved engine ids it serves without its lock handing them over and whether it holds a native
 * addon (src/lib/provider-host/package-states.ts). It reads what boot recorded: it runs no package code and changes
 * nothing, and answers no value read from a package's files beyond its lock entry. `choice` is what decided the engines
 * in use at start (src/lib/provider-host/engine-choice.ts): the list with its entries no package names, a saved choice
 * with its version, the engines that came after it and the packages it names that are not here, or why every engine is
 * in use, a store that did not answer or a version that cannot be read among them.
 * `install` is the provider install screen's state (src/lib/provider-install/screen.ts): off mode with the
 * reason the screen is read-only, or store mode with the desired set version, whether it names no package, the set this
 * replica serves, its boot install's failure and each package of the desired set that Studio ships.
 */
export async function GET(request: Request) {
  const guard = await guardRoute({ route: GET_ROUTE, bucket: "query", request });
  if ("response" in guard) return guard.response;
  if (guard.session.role !== "admin") {
    auditRoleDenial({ route: GET_ROUTE, session: guard.session, request });
    return adminRequiredResponse();
  }
  try {
    const body: ProviderPackagesResponse = {
      packages: providerPackageStates(),
      choice: engineChoice(),
      install: await installStatus(SCREEN_DEPENDENCIES),
    };
    return NextResponse.json(body);
  } catch (error) {
    return createErrorResponse(error, { route: GET_ROUTE });
  }
}
